const std = @import("std");
pub const vt = @import("ghostty-vt");
const os = @import("../os.zig");
const c = os.c;
const a = os.allocator;
const hyperlink = @import("hyperlinks.zig");
const graphics = @import("graphics.zig");
const kitty_images = @import("kitty_images.zig");
const surface_rows = @import("surface_rows.zig");
const detection = @import("../detection.zig");
const BoundedText = @import("../bounded_text.zig").BoundedText;
const cursor_style = @import("../cursor_style.zig");

/// The host's default colors and its configurable ANSI palette. Applications
/// still own their OSC overrides; changing the host only changes defaults.
const Theme = struct {
    foreground: ?vt.color.RGB = null,
    background: ?vt.color.RGB = null,
    palette: [16]?vt.color.RGB = @splat(null),
};

pub const Terminal = struct {
    vt: vt.Terminal,
    stream: vt.Stream(kitty_images.Handler),
    render: vt.RenderState = .empty,
    graphics: graphics.Snapshot = .{},
    // New terminal instances (including handoff imports) invalidate viewer receipts.
    surface_identity: u64,
    surface_revision: u64 = 0,
    viewer_rows: std.ArrayList(u64) = .empty,
    viewer_epoch: u64 = 0,
    viewer_installed_revision: ?u64 = null,
    links: hyperlink.Snapshot = .{},
    surface_rows: surface_rows.Cache = .init(a),
    /// The screen row at the top of the last completed render.
    render_top: usize = 0,
    /// The cursor shape of the last completed render.
    render_cursor_style: cursor_style.Style = .default,
    fd: c_int = -1,
    pid: c_int = -1,
    /// A handoff candidate holds duplicates of fds and pids the source daemon
    /// still owns. Only `Runtime.adopt` makes them ours to signal.
    owner: Owner = .runtime,
    title_pid: c_int = 0,
    title_prefix: ?SessionPrefix = null,
    title_revision: u64 = 0,
    exited: bool = false,
    exit_status: c_int = 0,
    pending: std.ArrayList(u8) = .empty,
    pending_start: usize = 0,
    /// The text the program last copied with OSC 52, until the daemon
    /// passes it to a viewer.
    copied: ?[]u8 = null,
    /// A viewer's clipboard behind the paste event last sent the program,
    /// until the program reads it with the event's password.
    held: ?[]vt.clipboard.Content = null,
    /// Answering a clipboard read, which may run past the input backlog.
    answering: bool = false,
    initial_input: ?[]const u8 = null,
    synchronized_since: ?i64 = null,
    restoring: bool = false,
    imported: bool = false,
    redraw_pending: bool = false,
    redraw_restore_at: ?i64 = null,
    compression_activity: u64 = 0,
    compression_changed_at: i64 = 0,
    compression_pending: bool = false,

    pub const Owner = enum { runtime, candidate };

    const default_max_scrollback_bytes: usize = 10_000_000;
    const snapshot_max_bytes = 50 * 1024;
    const compression_idle_ms = 250;

    var max_scrollback_bytes: ?usize = default_max_scrollback_bytes;

    pub fn setDefaultScrollback(bytes: ?usize) void {
        max_scrollback_bytes = bytes;
    }
    pub fn setScrollback(t: *Terminal, bytes: ?usize) void {
        t.vt.setScrollbackMaxBytes(bytes);
    }

    pub fn applyTheme(t: *Terminal, theme: Theme) void {
        if (theme.foreground) |color| t.vt.colors.foreground.default = color;
        if (theme.background) |color| t.vt.colors.background.default = color;
        var palette = t.vt.colors.palette.original.*;
        for (theme.palette, 0..) |entry, i| if (entry) |color| {
            palette[i] = color;
        };
        // Out of memory keeps the previous palette.
        t.vt.colors.palette.changeDefault(t.vt.gpa(), palette) catch {};
        t.vt.flags.dirty.palette = true;
        t.surface_revision +%= 1;
    }
    const synchronized_timeout_ms = 1000;

    pub fn hyperlinks(t: *Terminal) []const hyperlink.Link {
        return t.links.links;
    }
    pub fn clearSelection(t: *Terminal) !void {
        try t.vt.screens.active.select(null);
    }

    pub fn create(cols: u16, rows: u16) !*Terminal {
        vt.sys.decode_png = kitty_images.decodePng;
        const t = try a.create(Terminal);
        errdefer a.destroy(t);
        t.* = .{ .vt = try vt.Terminal.init(os.io(), a, .{ .cols = @max(1, cols), .rows = @max(1, rows), .max_scrollback_bytes = max_scrollback_bytes, .kitty_image_loading_limits = .{ .file = true, .temporary_file = .disabled, .shared_memory = false } }), .stream = undefined, .surface_identity = os.random.int(u64) };
        t.compression_activity = t.vt.compressionActivity();
        t.vt.width_px = @as(u32, t.vt.cols) * 8;
        t.vt.height_px = @as(u32, t.vt.rows) * 16;
        // Answer OSC 10/11 even before a client supplies its host theme. These
        // match RenderState's fallback colors for headless or non-querying hosts.
        t.vt.colors.foreground = .init(.{ .r = 255, .g = 255, .b = 255 });
        t.vt.colors.background = .init(.{ .r = 0, .g = 0, .b = 0 });
        var handler = t.vt.vtHandler();
        handler.effects.write_pty = reply;
        handler.effects.title_changed = titleChanged;
        handler.effects.device_attributes = attributes;
        handler.effects.clipboard_write = clipboardWrite;
        handler.effects.clipboard_read = clipboardRead;
        t.stream = .init(.{ .handler = .{ .inner = handler }, .allocator = a });
        return t;
    }
    /// Copies larger than this are dropped; each one rides in a viewer.sync reply.
    const max_copy = 1024 * 1024;
    fn clipboardWrite(handler: *vt.TerminalStream.Handler, write: vt.clipboard.Write) void {
        const t: *Terminal = @fieldParentPtr("vt", handler.terminal);
        write.reply(t.copy(write));
    }
    fn copy(t: *Terminal, write: vt.clipboard.Write) vt.clipboard.Write.Result {
        if (t.restoring or write.location != .standard) return .unsupported;
        for (write.contents) |content| if (std.mem.eql(u8, content.mime, "text/plain")) {
            if (content.data.len == 0 or content.data.len > max_copy) return .invalid_data;
            const owned = a.dupe(u8, content.data) catch return .io_error;
            if (t.copied) |old| a.free(old);
            t.copied = owned;
            return .{ .success = .{} };
        };
        return .unsupported;
    }
    /// Only a paste the user made reaches the program: its event's one-time
    /// password grants one read of what the viewer held for it. OSC 52 and
    /// any other read are refused.
    fn clipboardRead(handler: *vt.TerminalStream.Handler, request: vt.clipboard.Read) void {
        const t: *Terminal = @fieldParentPtr("vt", handler.terminal);
        const held = t.held orelse return request.reply(.denied);
        if (!request.granted) return request.reply(.denied);
        defer t.release();
        var available: [2][]const u8 = undefined;
        for (held, 0..) |content, i| available[i] = content.mime;
        t.answering = true;
        defer t.answering = false;
        request.reply(.{ .success = .{ .contents = held, .available = available[0..held.len] } });
    }
    /// Sends the program a paste event offering `contents`, at most two.
    /// Without paste events the text is pasted as text; false when there
    /// was none.
    pub fn pasteEvent(t: *Terminal, contents: []const vt.clipboard.Content) !bool {
        t.release();
        const held = try a.alloc(vt.clipboard.Content, contents.len);
        var used: usize = 0;
        errdefer {
            for (held[0..used]) |content| free(content);
            a.free(held);
        }
        for (contents, held) |content, *kept| {
            const mime = try a.dupe(u8, content.mime);
            errdefer a.free(mime);
            kept.* = .{ .mime = mime, .data = try a.dupe(u8, content.data) };
            used += 1;
        }
        t.held = held;
        const events = t.vt.modes.get(.kitty_paste_events);
        defer if (!events) t.release();
        return t.stream.handler.inner.paste(.{ .contents = .{ .memory = held } });
    }
    fn release(t: *Terminal) void {
        const held = t.held orelse return;
        for (held) |content| free(content);
        a.free(held);
        t.held = null;
    }
    fn free(content: vt.clipboard.Content) void {
        a.free(content.mime);
        a.free(content.data);
    }
    fn titleChanged(handler: *vt.TerminalStream.Handler) void {
        const t: *Terminal = @fieldParentPtr("vt", handler.terminal);
        const prefix = titleSession(t.vt.getTitle() orelse "");
        if (!std.meta.eql(t.title_prefix, prefix)) {
            t.title_revision +%= 1;
            t.title_prefix = prefix;
        }
        if (!t.restoring and t.fd >= 0) {
            t.title_pid = detection.foreground(t.fd) orelse 0;
        }
    }
    fn reply(handler: *vt.TerminalStream.Handler, bytes: []const u8) void {
        const t: *Terminal = @fieldParentPtr("vt", handler.terminal);
        if (t.restoring) return;
        // A clipboard answer, bounded by the paste it answers.
        if (t.answering) {
            t.queueInput(bytes) catch return;
            return t.flush();
        }
        t.send(bytes) catch {};
    }
    const AttrCallback = @typeInfo(@FieldType(vt.TerminalStream.Handler.Effects, "device_attributes")).optional.child;
    const Attributes = @typeInfo(@typeInfo(AttrCallback).pointer.child).@"fn".return_type.?;
    fn attributes(_: *vt.TerminalStream.Handler) Attributes {
        return .{};
    }
    pub fn select(t: *Terminal, start_x: u16, start_y: u16, end_x: u16, end_y: u16) !void {
        const screen = t.vt.screens.active;
        const start = screen.pages.pin(.{ .viewport = .{ .x = @min(start_x, t.vt.cols - 1), .y = @min(start_y, t.vt.rows - 1) } }) orelse return;
        const end = screen.pages.pin(.{ .viewport = .{ .x = @min(end_x, t.vt.cols - 1), .y = @min(end_y, t.vt.rows - 1) } }) orelse return;
        try screen.select(vt.Selection.init(start, end, false));
    }
    pub fn selectedText(t: *Terminal) ![]const u8 {
        const screen = t.vt.screens.active;
        if (screen.selection) |sel| return screen.selectionString(a, .{ .sel = sel });
        return t.text();
    }
    pub const SearchResult = struct {
        offset: ?usize = null,
        match: ?struct { x: u16, y: u16, end_x: u16, end_y: u16 } = null,
    };
    /// Locate a match for a viewer without changing the terminal's viewport or selection.
    pub fn search(t: *Terminal, needle: []const u8, skip: usize) !SearchResult {
        if (needle.len == 0) return .{};
        const screen = t.vt.screens.active;
        var finder = try vt.search.PageList.init(a, needle, &screen.pages, screen.pages.pages.last orelse return error.EmptyScreen);
        defer finder.deinit();
        var index: usize = 0;
        while (true) {
            while (finder.next()) |sel| {
                if (index == skip) {
                    const point = screen.pages.pointFromPin(.screen, sel.startPin()) orelse return .{};
                    const offset = @min(point.screen.y, screen.pages.total_rows -| t.vt.rows);
                    const end = screen.pages.pointFromPin(.screen, sel.endPin()) orelse point;
                    return .{
                        .offset = offset,
                        .match = .{ .x = point.screen.x, .y = @intCast(point.screen.y - offset), .end_x = end.screen.x, .end_y = @intCast(@min(end.screen.y - offset, t.vt.rows - 1)) },
                    };
                }
                index += 1;
            }
            if (!try finder.feed()) break;
        }
        return .{};
    }
    pub const PickUnit = enum { word, line };
    /// A cell in a viewer's view.
    pub const Cell = struct { x: u16, y: u16 };
    pub const Pick = struct {
        match: ?struct { x: u16, y: u16, end_x: u16, end_y: u16 } = null,
        /// The visible part of the match as the viewer reads it back: row
        /// joins and the whitespace beside them dropped.
        shown: []const u8 = "",
        copy: []const u8 = "",
    };
    /// The word, line or link at a viewer's cell, extended by words or lines
    /// to `to` for a drag. `offset` is the screen row at the top of the
    /// viewer's view. Like `search`, the viewport and selection are kept.
    pub fn pick(t: *Terminal, alloc: std.mem.Allocator, unit: PickUnit, x: u16, y: u16, to: ?Cell, offset: usize) !Pick {
        const screen = t.vt.screens.active;
        const top = @min(offset, screen.pages.total_rows -| t.vt.rows);
        const cell = t.clampCell(.{ .x = x, .y = y });
        const anchor = t.screenPin(top, cell) orelse return .{};
        const drag: ?vt.Pin = if (to) |end| drag: {
            const clamped = t.clampCell(end);
            if (std.meta.eql(clamped, cell)) break :drag null;
            break :drag t.screenPin(top, clamped);
        } else null;
        var line_breaks = false;
        const found = switch (unit) {
            .line => pickLine(screen, anchor, drag),
            .word => word: {
                const link = try t.linkAt(top, cell) orelse break :word pickWord(screen, anchor, drag);
                const start = t.screenPin(top, link.start) orelse return .{};
                const end = t.screenPin(top, link.end) orelse return .{};
                const span: vt.Selection = .init(start, end, false);
                const reach = drag orelse start;
                if (!reach.before(start) and !end.before(reach)) {
                    line_breaks = link.line_breaks;
                    break :word span;
                }
                // Dragging away from a link extends it by words.
                if (reach.before(start)) {
                    const near = screen.selectWordBetween(reach, start, &word_boundaries) orelse break :word span;
                    break :word trimWord(.init(near.start(), end, false));
                }
                const near = screen.selectWordBetween(reach, end, &word_boundaries) orelse break :word span;
                break :word trimWord(.init(start, near.end(), false));
            },
        } orelse return .{};
        // Copied as highlighted: a wrapped line or word stops at the view's
        // edges, and a link copies the text the pane shows, never an OSC 8
        // target the pane's program may have hidden behind it.
        const sel = t.inView(top, found);
        const clip = try screen.selectionString(alloc, .{ .sel = sel, .trim = true });
        if (std.mem.trim(u8, clip, " \t\r\n").len == 0) return .{};
        const start = t.viewCell(top, sel.topLeft(screen));
        const end = t.viewCell(top, sel.bottomRight(screen));
        const shown = try t.shownText(alloc, top, start, end);
        return .{
            .match = .{ .x = start.x, .y = start.y, .end_x = end.x, .end_y = end.y },
            .shown = shown,
            // A URL its program broke over indented lines copies without them.
            .copy = if (line_breaks) shown else clip,
        };
    }
    /// `sel` cut to the view at `top`.
    fn inView(t: *Terminal, top: usize, sel: vt.Selection) vt.Selection {
        const screen = t.vt.screens.active;
        var start = sel.topLeft(screen);
        var end = sel.bottomRight(screen);
        if (t.screenPin(top, .{ .x = 0, .y = 0 })) |first| {
            if (start.before(first)) start = first;
        }
        if (t.screenPin(top, .{ .x = t.vt.cols - 1, .y = t.vt.rows - 1 })) |last| {
            if (last.before(end)) end = last;
        }
        return .init(start, end, false);
    }
    fn clampCell(t: *const Terminal, cell: Cell) Cell {
        return .{ .x = @min(cell.x, t.vt.cols - 1), .y = @min(cell.y, t.vt.rows - 1) };
    }
    fn screenPin(t: *Terminal, top: usize, cell: Cell) ?vt.Pin {
        return t.vt.screens.active.pages.pin(.{ .screen = .{ .x = cell.x, .y = @intCast(top + cell.y) } });
    }
    /// A pin's cell in the view at `top`, clamped to the view's corners.
    fn viewCell(t: *Terminal, top: usize, p: vt.Pin) Cell {
        const point = t.vt.screens.active.pages.pointFromPin(.screen, p) orelse return .{ .x = 0, .y = 0 };
        const row: usize = point.screen.y;
        if (row < top) return .{ .x = 0, .y = 0 };
        if (row - top >= t.vt.rows) return .{ .x = t.vt.cols - 1, .y = t.vt.rows - 1 };
        return .{ .x = point.screen.x, .y = @intCast(row - top) };
    }
    /// The viewer's rows from `start` to `end`, each trimmed like the viewer
    /// trims its own, joined without the whitespace at each join.
    fn shownText(t: *Terminal, alloc: std.mem.Allocator, top: usize, start: Cell, end: Cell) ![]const u8 {
        const screen = t.vt.screens.active;
        var out: std.ArrayList(u8) = .empty;
        var y = start.y;
        while (y <= end.y) : (y += 1) {
            const from = t.screenPin(top, .{ .x = if (y == start.y) start.x else 0, .y = y }) orelse break;
            const to = t.screenPin(top, .{ .x = if (y == end.y) end.x else t.vt.cols - 1, .y = y }) orelse break;
            var row: []const u8 = try screen.selectionString(alloc, .{ .sel = .init(from, to, false), .trim = true });
            if (y > start.y) row = std.mem.trimStart(u8, row, " \t");
            if (y < end.y) row = std.mem.trimEnd(u8, row, " \t");
            for (row) |byte| if (byte != '\n') try out.append(alloc, byte);
        }
        return out.toOwnedSlice(alloc);
    }
    /// `line_breaks` when the link continues past a line break its program
    /// wrote, not only soft wraps.
    const Link = struct { start: Cell, end: Cell, line_breaks: bool };
    /// The link at a viewer's cell, found over the borrowed viewport as
    /// `surface.captureView` does: its segment and the segments the snapshot
    /// joined to it.
    fn linkAt(t: *Terminal, top: usize, cell: Cell) !?Link {
        // A pending synchronized redraw keeps its completed frame, whose links
        // are the viewer's only when it shows the same rows; else plain words.
        if (t.vt.modes.get(.synchronized_output)) {
            if (t.render_top != top) return null;
            return linkIn(t.links.links, t.render.row_data.items(.raw), cell);
        }
        const borrowed = t.borrowViewport();
        defer borrowed.restore();
        t.vt.scrollViewport(.{ .row = top });
        t.vt.flags.dirty.clear = true;
        try t.updateRender();
        return linkIn(t.links.links, t.render.row_data.items(.raw), cell);
    }
    /// The viewport and selection before a viewer borrowed the viewport to
    /// read its own rows; `restore` puts them back and renders them again.
    pub const BorrowedViewport = struct {
        t: *Terminal,
        viewport: @FieldType(vt.PageList, "viewport"),
        pin: vt.Pin,
        row_offset: @FieldType(vt.PageList, "viewport_pin_row_offset"),
        selection: @FieldType(vt.Screen, "selection"),
        pub fn restore(b: BorrowedViewport) void {
            const screen = b.t.vt.screens.active;
            const pages = &screen.pages;
            pages.viewport = b.viewport;
            pages.viewport_pin.* = b.pin;
            pages.viewport_pin_row_offset = b.row_offset;
            screen.selection = b.selection;
            b.t.vt.flags.dirty.clear = true;
            b.t.updateRender() catch {};
        }
    };
    pub fn borrowViewport(t: *Terminal) BorrowedViewport {
        const screen = t.vt.screens.active;
        const pages = &screen.pages;
        return .{ .t = t, .viewport = pages.viewport, .pin = pages.viewport_pin.*, .row_offset = pages.viewport_pin_row_offset, .selection = screen.selection };
    }
    fn linkIn(links: []const hyperlink.Link, wraps: anytype, cell: Cell) ?Link {
        const at = for (links, 0..) |link, i| {
            if (link.row == cell.y and link.start <= cell.x and cell.x < link.end) break i;
        } else return null;
        // Only links a click would open, as `openable` in
        // src/web_links.ts decides; a file:// name picks as a word.
        const uri = links[at].uri;
        const web = std.ascii.startsWithIgnoreCase(uri, "http://") or std.ascii.startsWithIgnoreCase(uri, "https://");
        if (!web or uri.len > 4096) return null;
        var first = at;
        while (first > 0 and continues(links, first)) first -= 1;
        var last = at;
        while (last + 1 < links.len and continues(links, last + 1)) last += 1;
        var line_breaks = false;
        for (links[first + 1 .. last + 1]) |link| line_breaks = line_breaks or !wraps[link.row - 1].wrap;
        return .{
            .start = .{ .x = @intCast(links[first].start), .y = @intCast(links[first].row) },
            .end = .{ .x = @intCast(links[last].end - 1), .y = @intCast(links[last].row) },
            .line_breaks = line_breaks,
        };
    }
    fn continues(links: []const hyperlink.Link, i: usize) bool {
        return links[i].joined and links[i - 1].id == links[i].id;
    }
    // Release the process/PTY while retaining the Ghostty screen and scrollback.
    pub fn stop(t: *Terminal) void {
        t.endSynchronizedOutput();
        if (t.fd >= 0) _ = c.close(t.fd);
        if (t.owner == .runtime and t.pid > 0 and !t.exited) {
            _ = c.kill(-t.pid, c.SIGHUP);
            _ = c.kill(t.pid, c.SIGHUP);
        }
        t.fd = -1;
        t.pid = -1;
        t.exited = true;
        t.clearPending();
        if (t.initial_input) |command| a.free(command);
        t.initial_input = null;
    }
    pub fn destroy(t: *Terminal) void {
        t.surface_rows.deinit();
        t.viewer_rows.deinit(a);
        t.graphics.deinit();
        t.stop();
        t.pending.deinit(a);
        if (t.copied) |bytes| a.free(bytes);
        t.release();
        t.stream.deinit();
        t.links.deinit();
        t.render.deinit(a);
        t.vt.deinit(a);
        a.destroy(t);
    }
    /// Format a PageList range without decompressing compressed cold pages or
    /// scanning from the list head through a Selection.
    fn formatPageListPreserving(
        list: *const vt.PageList,
        opts: vt.formatter.Options,
        top_left: ?vt.Pin,
        bottom_right: ?vt.Pin,
        writer: *std.Io.Writer,
    ) !void {
        const tl = top_left orelse list.getTopLeft(.screen);
        const br = bottom_right orelse (list.getBottomRight(.screen) orelse return);
        var page_state: ?vt.formatter.PageFormatter.TrailingState = null;
        var iter = tl.pageIterator(.right_down, br);
        while (iter.next()) |chunk| {
            var preserved = try chunk.node.pagePreservingState(a);
            defer preserved.deinit();
            var formatter: vt.formatter.PageFormatter = .init(preserved.page(), opts);
            formatter.start_y = chunk.start;
            formatter.end_y = chunk.end - 1;
            formatter.trailing_state = page_state;
            if (chunk.node == tl.node) formatter.start_x = tl.x;
            if (chunk.node == br.node) formatter.end_x = br.x;
            page_state = try formatter.formatWithState(writer);
        }
    }
    fn measureRange(pages: *const vt.PageList, opts: vt.formatter.Options, start: ?vt.Pin, end: ?vt.Pin) !usize {
        var discarding: std.Io.Writer.Discarding = .init(&.{});
        try formatPageListPreserving(pages, opts, start, end, &discarding.writer);
        return std.math.cast(usize, discarding.count) orelse std.math.maxInt(usize);
    }
    fn hasCompressedInRange(start: vt.Pin, end: vt.Pin) bool {
        var iter = start.pageIterator(.right_down, end);
        while (iter.next()) |chunk| {
            if (chunk.node.storage() == .compressed) return true;
        }
        return false;
    }
    /// Starting pin covering the active screen plus as much recent scrollback as
    /// fits within `budget` formatted bytes, without decompressing older pages.
    /// Returns null when the entire screen fits.
    fn tailPin(screen: *const vt.Screen, opts: vt.formatter.Options, budget: usize) !?vt.Pin {
        const pages = &screen.pages;
        if (pages.total_rows <= pages.rows) return null;
        const br = pages.getBottomRight(.screen) orelse return null;
        const active_top = pages.getTopLeft(.active);
        var used = try measureRange(pages, opts, active_top, br);
        if (used >= budget) return active_top;

        const chunk_rows: usize = 32;
        var top = active_top;
        var rows_above_active: usize = 0;
        var reached_screen_top = false;
        while (top.up(1)) |prev_row| {
            const chunk_end: vt.Pin = .{ .node = prev_row.node, .x = prev_row.node.cols() - 1, .y = prev_row.y };
            const chunk_start, const rows_in_chunk, const reached_top = switch (prev_row.upOverflow(chunk_rows - 1)) {
                .offset => |p| .{ p, chunk_rows, false },
                .overflow => |o| .{ o.end, chunk_rows - o.remaining, true },
            };
            // Each row can add at most `\r\n` when trailing blank rows join
            // onto content below (except wrapped blank-cell expansion under
            // unwrap, which is verified and tightened below).
            const chunk_cost = (try measureRange(pages, opts, chunk_start, chunk_end)) +| (rows_in_chunk *| 2);
            if (used +| chunk_cost <= budget) {
                used +|= chunk_cost;
                top = chunk_start;
                rows_above_active += rows_in_chunk;
                if (reached_top) {
                    reached_screen_top = true;
                    break;
                }
                continue;
            }
            var cursor = prev_row;
            var remaining = rows_in_chunk;
            while (remaining > 0) : (remaining -= 1) {
                const row_end: vt.Pin = .{ .node = cursor.node, .x = cursor.node.cols() - 1, .y = cursor.y };
                const row_cost = (try measureRange(pages, opts, cursor, row_end)) +| 2;
                if (used +| row_cost > budget) break;
                used +|= row_cost;
                top = cursor;
                rows_above_active += 1;
                if (cursor.up(1)) |next| {
                    cursor = next;
                } else {
                    reached_screen_top = true;
                    break;
                }
            }
            break;
        } else {
            reached_screen_top = true;
        }
        // Under unwrap, blank cells carried across soft-wrapped rows can expand
        // from CUF sequences into literal spaces when formatted together; tighten
        // with a binary search if the combined size exceeds budget.
        if (opts.unwrap and rows_above_active > 0 and (try measureRange(pages, opts, top, br)) > budget) {
            var lo: usize = 0;
            var hi: usize = rows_above_active - 1;
            while (lo < hi) {
                const mid = lo + (hi - lo + 1) / 2;
                const cand = active_top.up(mid).?;
                if ((try measureRange(pages, opts, cand, br)) <= budget) {
                    lo = mid;
                } else {
                    hi = mid - 1;
                }
            }
            top = if (lo == 0) active_top else active_top.up(lo).?;
            reached_screen_top = false;
        }
        if (reached_screen_top or top.up(1) == null) return null;
        return top;
    }
    /// Plain unwrapped screen and scrollback text without decompressing cold pages.
    /// When `max_bytes` is non-null, keeps the active screen plus the trailing
    /// scrollback that fits in `max_bytes`.
    pub fn history(t: *Terminal, max_bytes: ?usize) ![]u8 {
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        const opts: vt.formatter.Options = .{ .emit = .plain, .unwrap = true };
        const screen = t.vt.screens.active;
        const start = if (max_bytes) |budget| try tailPin(screen, opts, budget) else null;
        try formatPageListPreserving(&screen.pages, opts, start, null, &out.writer);
        return out.toOwnedSlice();
    }
    // Replay content into a fresh terminal, without restoring input modes or
    // parser state left behind by the old process (e.g. mouse/alternate screen).
    pub fn snapshot(t: *Terminal) ![]u8 {
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        const opts: vt.formatter.Options = .{ .emit = .vt, .unwrap = true };
        if (t.vt.screens.active_key == .alternate) {
            const alt_bytes = try measureRange(&t.vt.screens.active.pages, opts, null, null);
            const primary_screen = t.vt.screens.get(.primary).?;
            const start = try tailPin(primary_screen, opts, snapshot_max_bytes -| (alt_bytes +| "\x1b[0m\r\n".len));
            try formatPageListPreserving(&primary_screen.pages, opts, start, null, &out.writer);
            try out.writer.writeAll("\x1b[0m\r\n");
        }
        const active_screen = t.vt.screens.active;
        const start = if (t.vt.screens.active_key == .primary) try tailPin(active_screen, opts, snapshot_max_bytes) else null;
        try formatPageListPreserving(&active_screen.pages, opts, start, null, &out.writer);
        return out.toOwnedSlice();
    }
    /// `snapshot` drawn faint throughout, for a terminal of the same size:
    /// each style it sets keeps SGR 2, and the rows below the content and
    /// the cursor come back where they were.
    pub fn fadedSnapshot(t: *Terminal) ![]u8 {
        const content = try t.snapshot();
        defer a.free(content);
        const screen = try t.liveText();
        defer a.free(screen);
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        try out.writer.writeAll("\x1b[2m");
        var i: usize = 0;
        while (i < content.len) {
            if (content[i] != 0x1b or i + 1 == content.len or content[i + 1] != '[') {
                try out.writer.writeByte(content[i]);
                i += 1;
                continue;
            }
            var end = i + 2;
            while (end < content.len and (content[end] < 0x40 or content[end] > 0x7e)) end += 1;
            if (end == content.len) break;
            try out.writer.writeAll(content[i .. end + 1]);
            if (content[end] == 'm') try out.writer.writeAll("\x1b[2m");
            i = end + 1;
        }
        // The formatter ends at the last row with text; blank rows follow it.
        var rows = std.mem.splitScalar(u8, screen, '\n');
        var row: usize = 0;
        var blank: usize = t.vt.rows;
        while (rows.next()) |line| : (row += 1) {
            if (std.mem.trim(u8, line, " ").len > 0) blank = t.vt.rows - 1 - row;
        }
        try out.writer.writeAll("\x1b[0m");
        for (0..blank) |_| try out.writer.writeAll("\r\n");
        const cursor = t.vt.screens.active.cursor;
        try out.writer.print("\x1b[{d};{d}H", .{ cursor.y + 1, cursor.x + 1 });
        return out.toOwnedSlice();
    }
    /// Compact best-effort live state, independent of accumulated output volume.
    /// Preserve modes and both screens; parser fragments and some saved state
    /// cannot be reconstructed by VT formatting and require a fresh repaint.
    pub fn liveSnapshot(t: *Terminal) ![]u8 {
        var out: std.Io.Writer.Allocating = .init(a);
        defer out.deinit();
        // Keep trailing blank rows so replaying into a fresh screen preserves
        // row positions when scrollback is present.
        const opts: vt.formatter.Options = .{ .emit = .vt, .trim = false };
        var overhead: usize = "\x1b[?2026l".len;
        if (t.vt.getTitle()) |title| overhead +|= "\x1b]2;\x1b\\".len + title.len;
        {
            var discarding: std.Io.Writer.Discarding = .init(&.{});
            var meta: vt.formatter.TerminalFormatter = .init(&t.vt, opts);
            meta.content = .none;
            meta.extra = .all;
            try meta.format(&discarding.writer);
            var cursor_meta: vt.formatter.ScreenFormatter = .init(t.vt.screens.active, opts);
            cursor_meta.content = .none;
            cursor_meta.extra = .none;
            cursor_meta.extra.cursor = true;
            try cursor_meta.format(&discarding.writer);
            if (t.vt.screens.active_key == .alternate) {
                try formatPageListPreserving(&t.vt.screens.active.pages, opts, null, null, &discarding.writer);
                var primary_meta: vt.formatter.ScreenFormatter = .init(t.vt.screens.get(.primary).?, opts);
                primary_meta.content = .none;
                primary_meta.extra = .all;
                try primary_meta.format(&discarding.writer);
            }
            overhead +|= std.math.cast(usize, discarding.count) orelse std.math.maxInt(usize);
        }
        const primary_budget = snapshot_max_bytes -| overhead;
        const primary_screen = t.vt.screens.get(.primary).?;
        const primary_start = try tailPin(primary_screen, opts, primary_budget);
        const primary_sel: ?vt.Selection = if (primary_start) |start|
            if (primary_screen.pages.getBottomRight(.screen)) |br| .init(start, br, false) else null
        else
            null;
        if (primary_screen.pages.getBottomRight(.screen)) |br| {
            const range_start = primary_start orelse primary_screen.pages.getTopLeft(.screen);
            if (hasCompressedInRange(range_start, br)) {
                t.compression_pending = true;
                t.compression_changed_at = os.milliTimestamp();
            }
        }
        if (t.vt.screens.active_key == .alternate) {
            var primary: vt.formatter.ScreenFormatter = .init(primary_screen, opts);
            primary.content = .{ .selection = primary_sel };
            primary.extra = .all;
            try primary.format(&out.writer);
        }
        var formatter: vt.formatter.TerminalFormatter = .init(&t.vt, opts);
        if (t.vt.screens.active_key == .primary) {
            formatter.content = .{ .selection = primary_sel };
        }
        formatter.extra = .all;
        try formatter.format(&out.writer);
        // Tabstop and margin restoration can move the cursor after content.
        var cursor: vt.formatter.ScreenFormatter = .init(t.vt.screens.active, opts);
        cursor.content = .none;
        cursor.extra = .none;
        cursor.extra.cursor = true;
        try cursor.format(&out.writer);
        // Never leave the reconstructed display stuck awaiting an old sync end.
        try out.writer.writeAll("\x1b[?2026l");
        if (t.vt.getTitle()) |title| {
            try out.writer.writeAll("\x1b]2;");
            for (title) |ch| if (ch >= 32 and ch != 127) try out.writer.writeByte(ch);
            try out.writer.writeAll("\x1b\\");
        }
        return out.toOwnedSlice();
    }
    /// Called only by the owning runtime, after handoff commits. Give the app
    /// time to observe a changed size before restoring the real dimensions.
    pub fn refreshRedraw(t: *Terminal, now: i64) void {
        std.debug.assert(t.owner == .runtime);
        if (t.fd < 0 or t.exited) {
            t.redraw_pending = false;
            t.redraw_restore_at = null;
            return;
        }
        var ws = std.mem.zeroes(c.struct_winsize);
        ws.ws_col = t.vt.cols;
        ws.ws_row = t.vt.rows;
        ws.ws_xpixel = @intCast(@min(t.vt.width_px, std.math.maxInt(u16)));
        ws.ws_ypixel = @intCast(@min(t.vt.height_px, std.math.maxInt(u16)));
        if (t.redraw_pending) {
            ws.ws_col = if (ws.ws_col > 1) ws.ws_col - 1 else 2;
            if (c.ioctl(t.fd, c.TIOCSWINSZ, &ws) != 0) return;
            t.redraw_pending = false;
            t.redraw_restore_at = now + 250;
        } else if (t.redraw_restore_at) |deadline| {
            if (now < deadline) return;
            if (c.ioctl(t.fd, c.TIOCSWINSZ, &ws) == 0) t.redraw_restore_at = null;
        }
    }
    pub fn resize(t: *Terminal, cols: u16, rows: u16) !void {
        const w = @max(1, cols);
        const h = @max(1, rows);
        if (t.vt.cols == w and t.vt.rows == h) return;
        try t.vt.resize(a, .{ .cols = w, .rows = h, .cell_size_px = .{ .width = t.vt.width_px / t.vt.cols, .height = t.vt.height_px / t.vt.rows } });
        t.surface_revision +%= 1;
        var ws = std.mem.zeroes(c.struct_winsize);
        ws.ws_col = w;
        ws.ws_row = h;
        ws.ws_xpixel = @intCast(@min(t.vt.width_px, std.math.maxInt(u16)));
        ws.ws_ypixel = @intCast(@min(t.vt.height_px, std.math.maxInt(u16)));
        if (t.fd >= 0) _ = c.ioctl(t.fd, c.TIOCSWINSZ, &ws);
    }
    pub fn setCellSize(t: *Terminal, width: u16, height: u16) void {
        if (width == 0 or height == 0) return;
        const w = @as(u32, width) * t.vt.cols;
        const h = @as(u32, height) * t.vt.rows;
        if (t.vt.width_px == w and t.vt.height_px == h) return;
        t.vt.width_px = w;
        t.vt.height_px = h;
        t.surface_revision +%= 1;
        var ws = std.mem.zeroes(c.struct_winsize);
        ws.ws_col = t.vt.cols;
        ws.ws_row = t.vt.rows;
        ws.ws_xpixel = @intCast(@min(w, std.math.maxInt(u16)));
        ws.ws_ypixel = @intCast(@min(h, std.math.maxInt(u16)));
        if (t.fd >= 0) _ = c.ioctl(t.fd, c.TIOCSWINSZ, &ws);
    }
    pub fn feed(t: *Terminal, bytes: []const u8) void {
        t.stream.nextSlice(bytes);
        t.stream.handler.prune();
        if (bytes.len > 0) t.surface_revision +%= 1;
        if (t.vt.modes.get(.synchronized_output)) {
            if (t.synchronized_since == null) t.synchronized_since = os.milliTimestamp();
        } else {
            t.synchronized_since = null;
        }
    }
    /// Derived presentation receipts, independent of other render consumers.
    pub fn installedRows(t: *Terminal, dirty: ?[]const u16) !void {
        const resized = t.viewer_rows.items.len != t.vt.rows;
        try t.viewer_rows.resize(a, t.vt.rows);
        t.viewer_epoch +%= 1;
        if (dirty == null or resized) {
            @memset(t.viewer_rows.items, t.viewer_epoch);
        } else {
            for (dirty.?) |row| {
                if (row < t.viewer_rows.items.len) t.viewer_rows.items[row] = t.viewer_epoch;
            }
        }
        t.viewer_installed_revision = t.surface_revision;
    }
    pub fn presentationRows(t: *Terminal) ![]const u64 {
        if (t.viewer_installed_revision == null or t.viewer_installed_revision.? != t.surface_revision or t.viewer_rows.items.len != t.vt.rows)
            try t.installedRows(null);
        return t.viewer_rows.items;
    }
    fn endSynchronizedOutput(t: *Terminal) void {
        t.vt.modes.set(.synchronized_output, false);
        t.surface_revision +%= 1;
        t.synchronized_since = null;
    }
    fn expireSynchronizedOutput(t: *Terminal, now: i64) bool {
        const since = t.synchronized_since orelse return false;
        if (now - since < synchronized_timeout_ms and !t.exited) return false;
        t.endSynchronizedOutput();
        return true;
    }
    // Keep both cells and cursor from the last completed update, including when
    // another pane, UI event, or text capture requests a refresh mid-redraw.
    pub fn updateRender(t: *Terminal) !void {
        if (t.vt.modes.get(.synchronized_output)) return;
        errdefer {
            t.surface_rows.invalidate();
            t.vt.flags.dirty.clear = true;
        }
        const foreground = t.render.colors.foreground;
        const background = t.render.colors.background;
        try t.render.update(a, &t.vt);
        t.render_cursor_style = cursor_style.of(&t.vt);
        const pages = &t.vt.screens.active.pages;
        if (pages.pointFromPin(.screen, pages.getTopLeft(.viewport))) |point| t.render_top = point.screen.y;
        // Reverse-video mode updates these defaults without marking rows dirty.
        if (!std.meta.eql(foreground, t.render.colors.foreground) or !std.meta.eql(background, t.render.colors.background))
            t.surface_rows.invalidate();
        if (t.render.dirty != .false) {
            const had_links = t.links.links.len != 0;
            try t.links.capture(&t.render);
            // Plain link identities depend on the flattened screen's byte offsets.
            t.surface_rows.damage(t.render.row_data.items(.dirty), t.render.dirty == .full or had_links or t.links.links.len != 0);
        }
        try t.graphics.capture(&t.stream.handler, t.surface_identity);
        t.render.clean();
    }
    // Wait until the interactive shell has installed its line editor. No newline
    // is sent: this is editable input, and only the user can execute it.
    pub fn prefill(t: *Terminal, command: []const u8) !void {
        if (t.initial_input) |old| a.free(old);
        t.initial_input = null;
        if (command.len > 0) t.initial_input = try a.dupe(u8, command);
    }
    fn fillInput(t: *Terminal) void {
        const command = t.initial_input orelse return;
        var attrs: c.struct_termios = undefined;
        if (c.tcgetattr(t.fd, &attrs) != 0 or (attrs.c_lflag & c.ICANON) != 0) return;
        t.send(command) catch return;
        a.free(command);
        t.initial_input = null;
    }
    pub fn send(t: *Terminal, bytes: []const u8) !void {
        if (t.pendingInput().len + bytes.len > 1024 * 1024) return error.InputBackpressure;
        try t.queueInput(bytes);
        t.flush();
    }
    pub fn pendingInput(t: *const Terminal) []const u8 {
        return t.pending.items[t.pending_start..];
    }
    pub fn clearPending(t: *Terminal) void {
        t.pending.clearRetainingCapacity();
        t.pending_start = 0;
    }
    fn queueInput(t: *Terminal, bytes: []const u8) !void {
        // Reclaim a spent prefix only when an append needs the room and
        // at least half the buffer has drained.
        const rest = t.pendingInput();
        if (bytes.len > t.pending.unusedCapacitySlice().len and t.pending_start >= rest.len) {
            std.mem.copyForwards(u8, t.pending.items[0..rest.len], rest);
            t.pending.items.len = rest.len;
            t.pending_start = 0;
        }
        try t.pending.appendSlice(a, bytes);
    }
    pub fn flush(t: *Terminal) void {
        // A clipboard reply can take thousands of partial PTY writes.
        while (t.fd >= 0 and t.pendingInput().len != 0) {
            const rest = t.pendingInput();
            const n = c.write(t.fd, rest.ptr, rest.len);
            if (n <= 0) break;
            t.pending_start += @intCast(n);
            if (t.pendingInput().len == 0) t.clearPending();
        }
    }
    /// Work pending without new output: a launch command waiting for
    /// the shell's line editor, or synchronized output that may time out.
    pub fn expecting(t: *const Terminal) bool {
        return t.initial_input != null or t.synchronized_since != null;
    }
    pub fn maintain(t: *Terminal) bool {
        if (!t.exited) t.fillInput();
        return t.expireSynchronizedOutput(os.milliTimestamp());
    }
    /// Compress cold scrollback pages incrementally once scrollback activity
    /// has been quiet for `compression_idle_ms`.
    pub fn compressIdle(t: *Terminal) bool {
        const activity = t.vt.compressionActivity();
        if (activity == t.compression_activity and !t.compression_pending) return false;
        return t.compressIdleAt(os.milliTimestamp());
    }
    fn compressIdleAt(t: *Terminal, now: i64) bool {
        const activity = t.vt.compressionActivity();
        if (activity != t.compression_activity) {
            t.compression_activity = activity;
            t.compression_changed_at = now;
            t.compression_pending = true;
            return false;
        }
        if (!t.compression_pending) return false;
        if (now < t.compression_changed_at) t.compression_changed_at = now;
        if (now - t.compression_changed_at < compression_idle_ms) return false;
        switch (t.vt.compress(.incremental)) {
            .pending => return true,
            .complete, .unsupported => {
                t.compression_pending = false;
                return false;
            },
        }
    }
    /// True once, when the shell exits. Only this reaps our own shell; an
    /// imported shell belongs to another parent and is probed instead.
    pub fn reap(t: *Terminal) bool {
        if (t.exited or t.pid <= 0) return false;
        var status: c_int = 0;
        const gone = if (t.imported)
            c.kill(t.pid, 0) != 0 and std.posix.errno(-1) == .SRCH
        else
            c.waitpid(t.pid, &status, c.WNOHANG) == t.pid;
        if (!gone) return false;
        t.exited = true;
        t.exit_status = status;
        return true;
    }
    /// Detection reads the active screen independently of viewer scrollback.
    pub fn liveText(t: *Terminal) ![]u8 {
        var out: std.Io.Writer.Allocating = .init(a);
        errdefer out.deinit();
        try t.vt.screens.active.dumpString(&out.writer, .{ .tl = t.vt.screens.active.pages.getTopLeft(.active), .unwrap = false });
        return out.toOwnedSlice();
    }
    pub fn text(t: *Terminal) ![]u8 {
        try t.updateRender();
        var out: std.ArrayList(u8) = .empty;
        errdefer out.deinit(a);
        for (t.render.row_data.items(.cells)) |cells| {
            for (cells.items(.raw), 0..) |cell, i| {
                if (cell.wide == .spacer_tail or cell.wide == .spacer_head) continue;
                var buf: [4]u8 = undefined;
                const cp = cell.codepoint();
                const len = try std.unicode.utf8Encode(if (cp == 0) ' ' else cp, &buf);
                try out.appendSlice(a, buf[0..len]);
                if (cell.content_tag == .codepoint_grapheme) for (cells.items(.grapheme)[i]) |extra| {
                    const n = try std.unicode.utf8Encode(extra, &buf);
                    try out.appendSlice(a, buf[0..n]);
                };
            }
            try out.append(a, '\n');
        }
        return out.toOwnedSlice(a);
    }
};
/// Ghostty's default word boundaries without `:`, so `path:line` and
/// `host:port` stay whole.
const word_boundaries = [_]u21{ 0, ' ', '\t', '\'', '"', '│', '`', '|', ';', ',', '(', ')', '[', ']', '{', '}', '<', '>', '$' };
const whitespace = [_]u21{ 0, ' ', '\t' };
/// Trimmed from a word's end, so a sentence's `foo.` gives `foo`.
const word_end = whitespace ++ [_]u21{ '.', ':', '!', '?' };

fn pickWord(screen: *vt.Screen, anchor: vt.Pin, drag: ?vt.Pin) ?vt.Selection {
    // A space between words picks nothing, not the punctuation beside it.
    if (std.mem.indexOfScalar(u21, &whitespace, codepoint(anchor)) != null) return null;
    const to = drag orelse return trimWord(screen.selectWord(anchor, &word_boundaries) orelse return null);
    // As Ghostty's SelectionGesture extends a double-click.
    const first = screen.selectWordBetween(anchor, to, &word_boundaries) orelse return null;
    const last = screen.selectWordBetween(to, anchor, &word_boundaries) orelse return null;
    if (to.before(anchor)) return trimWord(.init(last.start(), first.end(), false));
    return trimWord(.init(first.start(), last.end(), false));
}
/// Drops whitespace from both ends and trailing punctuation; null when
/// nothing else remains.
fn trimWord(sel: vt.Selection) ?vt.Selection {
    var start = sel.start();
    var end = sel.end();
    while (std.mem.indexOfScalar(u21, &whitespace, codepoint(start)) != null) {
        if (start.eql(end)) return null;
        start = start.rightWrap(1) orelse return null;
    }
    while (std.mem.indexOfScalar(u21, &word_end, codepoint(end)) != null) {
        if (end.eql(start)) return null;
        end = end.leftWrap(1) orelse return null;
    }
    return .init(start, end, false);
}
/// A cell's codepoint, a wide character's for its spacer tail.
fn codepoint(p: vt.Pin) u21 {
    const cell = p.rowAndCell().cell;
    if (cell.wide == .spacer_tail and p.x > 0) return p.left(1).rowAndCell().cell.codepoint();
    return cell.codepoint();
}
fn pickLine(screen: *vt.Screen, anchor: vt.Pin, drag: ?vt.Pin) ?vt.Selection {
    const to = drag orelse return screen.selectLine(.{ .pin = anchor });
    // As Ghostty extends a triple-click, taking a blank line whole.
    var sel = lineOrBlank(screen, anchor) orelse return null;
    const line = lineOrBlank(screen, to) orelse return sel;
    if (to.before(anchor)) sel.startPtr().* = line.start() else sel.endPtr().* = line.end();
    return sel;
}
fn lineOrBlank(screen: *vt.Screen, p: vt.Pin) ?vt.Selection {
    return screen.selectLine(.{ .pin = p }) orelse screen.selectLine(.{ .pin = p, .whitespace = null });
}
/// A Codex session id, or its truncated start, in a terminal title.
const SessionPrefix = BoundedText(36);
/// The one session id a Codex title names, or null for none or several.
fn titleSession(title: []const u8) ?SessionPrefix {
    var words = std.mem.tokenizeAny(u8, title, " |\t");
    var found: ?SessionPrefix = null;
    while (words.next()) |word| {
        const n: usize = if (word.len == 36) 36 else if (word.len == 32 and std.mem.endsWith(u8, word, "...")) 29 else continue;
        var valid = true;
        for (word[0..n], 0..) |ch, i| {
            if (i == 8 or i == 13 or i == 18 or i == 23) {
                if (ch != '-') valid = false;
            } else if (!std.ascii.isHex(ch)) valid = false;
        }
        if (!valid) continue;
        if (found != null) return null;
        found = .initTruncated(word[0..n]);
    }
    return found;
}

test "Ghostty keeps fragmented escapes, unicode, alternate screen and resize" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    t.feed("hello\x1b[");
    t.feed("2;1Hworld");
    const before = try t.text();
    defer a.free(before);
    try std.testing.expect(std.mem.indexOf(u8, before, "hello") != null);
    try std.testing.expect(std.mem.indexOf(u8, before, "world") != null);
    t.feed("\x1b[?1049halt\x1b[?1049l");
    try t.resize(30, 5);
    const after = try t.text();
    defer a.free(after);
    try std.testing.expect(std.mem.indexOf(u8, after, "hello") != null);
}

test "only Kitty load queries decode PNGs in a pane" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    const Decoder = struct {
        var calls: usize = 0;
        fn decode(alloc: std.mem.Allocator, bytes: []const u8) vt.sys.DecodeError!vt.sys.Image {
            calls += 1;
            return kitty_images.decodePng(alloc, bytes);
        }
    };
    vt.sys.decode_png = Decoder.decode;
    defer vt.sys.decode_png = kitty_images.decodePng;
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACXBIWXMAAAsTAAALEwEAmpwYAAAACklEQVQIHWP4DwABAQEANl9ngAAAAABJRU5ErkJggg==";
    t.feed("\x1b_Ga=T,f=100,i=1,C=1,q=2;" ++ png ++ "\x1b\\");
    try t.updateRender();
    try std.testing.expectEqual(0, Decoder.calls);
    const images = &t.vt.screens.active.kitty_images;
    const image = images.imageById(1).?;
    try std.testing.expect(image.data.isPending());
    try std.testing.expectEqual(1, t.graphics.placements.items.len);
    // Pixel edits on a pending image must fail before decoding the frame.
    t.feed("\x1b_Ga=f,i=1,f=100,m=1;" ++ png[0..32] ++ "\x1b\\");
    t.feed("\x1b_Gm=0;" ++ png[32..] ++ "\x1b\\");
    try std.testing.expect(std.mem.indexOf(u8, t.pending.items, "EINVAL") != null);
    try std.testing.expectEqual(0, Decoder.calls);
    t.clearPending();
    t.feed("\x1b_Ga=q,f=100,i=1;" ++ png ++ "\x1b\\");
    try std.testing.expectEqual(1, Decoder.calls);
    try std.testing.expectEqualStrings("\x1b_Gi=1;OK\x1b\\", t.pending.items);
    try std.testing.expectEqual(image.transmission, images.imageById(1).?.transmission);
}

test "source bytes follow Kitty eviction, replacement and reset without a viewer" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    t.vt.setKittyGraphicsSizeLimit(a, 4);
    const sources = &t.stream.handler.sources;
    t.feed("\x1b_Ga=t,i=1,f=24,s=1,v=1;/wAA\x1b\\");
    try std.testing.expectEqual(1, sources.count());
    const original = sources.keys()[0];
    t.feed("\x1b_Ga=t,i=2,f=24,s=1,v=1;AP8A\x1b\\");
    try std.testing.expect(!sources.contains(original));
    try std.testing.expectEqual(1, sources.count());
    t.feed("\x1b_Ga=t,i=2,f=24,s=1,v=1;AAD/\x1b\\");
    try std.testing.expectEqual(1, sources.count());
    try std.testing.expectEqualSlices(u8, &.{ 0, 0, 255 }, sources.values()[0].bytes);
    t.feed("\x1bc");
    try std.testing.expectEqual(0, sources.count());
}

test "a program's clipboard copy is kept until passed on, and reads are refused" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    t.feed("\x1b]52;c;Zmlyc3Q=\x07\x1b]52;c;c2Vjb25k\x1b\\");
    try std.testing.expectEqualStrings("second", t.copied.?);
    a.free(t.copied.?);
    t.copied = null;
    // Reads, X11 selections and clears never reach a viewer.
    t.feed("\x1b]52;c;?\x07\x1b]52;s;dGV4dA==\x07\x1b]52;c;\x07");
    try std.testing.expectEqual(null, t.copied);
}

test "partial PTY writes leave only unsent input for appends and handoff" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    try t.send("already written:tail");
    t.pending_start = "already written:".len;
    try std.testing.expectEqualStrings("tail", t.pendingInput());
    const extra = "an append large enough to reclaim the written prefix";
    try t.send(extra);
    try std.testing.expectEqualStrings("tail" ++ extra, t.pendingInput());
    t.pending_start = 2;
    t.clearPending();
    try t.send("next");
    try std.testing.expectEqualStrings("next", t.pendingInput());
}

test "a paste event's password grants the program one read of the held clipboard" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    t.feed("\x1b[?5522h");
    try std.testing.expect(try t.pasteEvent(&.{ .{ .mime = "text/plain", .data = "hi" }, .{ .mime = "image/png", .data = "PNG" } }));
    const event = t.pending.items;
    try std.testing.expect(std.mem.startsWith(u8, event, "\x1b]5522;type=read:status=OK:pw="));
    const start = std.mem.indexOf(u8, event, "pw=").? + 3;
    var pw_buf: [64]u8 = undefined;
    const pw = pw_buf[0 .. std.mem.indexOfPos(u8, event, start, "\x1b\\").? - start];
    @memcpy(pw, event[start..][0..pw.len]);
    t.clearPending();
    // Without the password the read is refused.
    t.feed("\x1b]5522;type=read;aW1hZ2UvcG5n\x1b\\");
    try std.testing.expect(std.mem.indexOf(u8, t.pending.items, "status=EPERM") != null);
    t.clearPending();
    var read_buf: [128]u8 = undefined;
    const read = try std.fmt.bufPrint(&read_buf, "\x1b]5522;type=read:pw={s}:name=YXBw;aW1hZ2UvcG5n\x1b\\", .{pw});
    t.feed(read);
    try std.testing.expect(std.mem.indexOf(u8, t.pending.items, "status=DATA") != null);
    try std.testing.expect(std.mem.indexOf(u8, t.pending.items, ";UE5H") != null);
    try std.testing.expect(t.held == null);
    t.clearPending();
    // Once.
    t.feed(read);
    try std.testing.expect(std.mem.indexOf(u8, t.pending.items, "status=EPERM") != null);
    t.clearPending();
    // A program that doesn't take paste events gets the text as a paste.
    t.feed("\x1b[?5522l\x1b[?2004h");
    try std.testing.expect(try t.pasteEvent(&.{.{ .mime = "text/plain", .data = "hi" }}));
    try std.testing.expectEqualStrings("\x1b[200~hi\x1b[201~", t.pending.items);
    try std.testing.expect(t.held == null);
}

test "synchronized redraw retains completed cells and cursor even during text capture" {
    const t = try Terminal.create(40, 8);
    defer t.destroy();
    t.feed("\x1b[5;5HREADY\x1b[5;5H\x1b[?25h");
    const before = try t.text();
    defer a.free(before);
    const cursor = t.render.cursor.viewport;
    t.feed("\x1b[?2026");
    t.feed("h\x1b[2;20HMID_SYNC\x1b[2;20H\x1b[?25l");
    const during = try t.text();
    defer a.free(during);
    try std.testing.expectEqualStrings(before, during);
    try std.testing.expectEqualDeep(cursor, t.render.cursor.viewport);
    try std.testing.expect(t.render.cursor.visible);
    t.feed("\x1b[5;5HDONE_SYNC\x1b[5;5H\x1b[?25h\x1b[?2026");
    try t.updateRender();
    try std.testing.expectEqualDeep(cursor, t.render.cursor.viewport);
    try std.testing.expect(t.render.cursor.visible);
    t.feed("l");
    const after = try t.text();
    defer a.free(after);
    try std.testing.expect(std.mem.indexOf(u8, after, "DONE_SYNC") != null);
    try std.testing.expectEqualDeep(cursor, t.render.cursor.viewport);
    try std.testing.expect(t.render.cursor.visible);
}

test "unfinished synchronized output expires or releases on process exit" {
    const t = try Terminal.create(40, 8);
    defer t.destroy();
    t.feed("\x1b[?2026hTIMEOUT");
    const since = t.synchronized_since.?;
    try std.testing.expect(!t.expireSynchronizedOutput(since + 999));
    try std.testing.expect(t.expireSynchronizedOutput(since + 1000));
    const text = try t.text();
    defer a.free(text);
    try std.testing.expect(std.mem.indexOf(u8, text, "TIMEOUT") != null);
    t.feed("\x1b[?2026hEXIT");
    t.exited = true;
    try std.testing.expect(t.expireSynchronizedOutput(t.synchronized_since.?));
    try std.testing.expect(!t.vt.modes.get(.synchronized_output));
}

test "maintenance leaves PTY output unread while advancing prefill and sync deadlines" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    var master: c_int = -1;
    var slave: c_int = -1;
    try std.testing.expectEqual(@as(c_int, 0), c.openpty(&master, &slave, null, null, null));
    t.fd = master;
    defer _ = c.close(slave);
    _ = c.fcntl(master, c.F_SETFL, @as(c_int, c.O_NONBLOCK));
    _ = c.fcntl(slave, c.F_SETFL, @as(c_int, c.O_NONBLOCK));
    var attrs: c.struct_termios = undefined;
    try std.testing.expectEqual(@as(c_int, 0), c.tcgetattr(slave, &attrs));
    attrs.c_lflag |= c.ICANON;
    try std.testing.expectEqual(@as(c_int, 0), c.tcsetattr(slave, c.TCSANOW, &attrs));
    try t.prefill("make");
    try std.testing.expect(c.write(slave, "OUTPUT", 6) == 6);
    var ready: c.struct_pollfd = .{ .fd = master, .events = c.POLLIN, .revents = 0 };
    try std.testing.expect(c.poll(&ready, 1, 2000) > 0);
    try std.testing.expect(!t.maintain());
    try std.testing.expect(t.expecting());
    var bytes: [32]u8 = undefined;
    try std.testing.expect(c.read(master, &bytes, bytes.len) == 6);
    try std.testing.expectEqualStrings("OUTPUT", bytes[0..6]);
    c.cfmakeraw(&attrs);
    try std.testing.expectEqual(@as(c_int, 0), c.tcsetattr(slave, c.TCSANOW, &attrs));
    try std.testing.expect(!t.maintain());
    try std.testing.expect(!t.expecting());
    ready = .{ .fd = slave, .events = c.POLLIN, .revents = 0 };
    try std.testing.expect(c.poll(&ready, 1, 2000) > 0);
    try std.testing.expect(c.read(slave, &bytes, bytes.len) == 4);
    try std.testing.expectEqualStrings("make", bytes[0..4]);
    t.feed("\x1b[?2026hTIMEOUT");
    t.synchronized_since = os.milliTimestamp() - Terminal.synchronized_timeout_ms;
    try std.testing.expect(t.maintain());
    try std.testing.expect(!t.expecting());
    t.feed("\x1b[?2026hEXIT");
    t.exited = true;
    try std.testing.expect(t.maintain());
    try std.testing.expect(!t.vt.modes.get(.synchronized_output));
}

test "snapshot restores primary history and alternate output without input modes" {
    const old = try Terminal.create(30, 4);
    defer old.destroy();
    old.feed("EARLY_HISTORY\r\n1\r\n2\r\n3\r\n4\r\n5\r\n");
    old.feed("\x1b[?1049h\x1b[?1000h\x1b[?2004h\x1b[31mALT_OUTPUT\x1b[");
    old.stop();
    const saved = try old.snapshot();
    defer a.free(saved);
    const fresh = try Terminal.create(30, 4);
    defer fresh.destroy();
    fresh.feed(saved);
    fresh.feed("\x1b[0m\r\nNEW_SHELL");
    try std.testing.expectEqual(.primary, fresh.vt.screens.active_key);
    try std.testing.expectEqual(.none, fresh.vt.flags.mouse_event);
    try std.testing.expect(!fresh.vt.modes.get(.bracketed_paste));
    const viewport = fresh.vt.screens.active.pages.viewport;
    const selection = fresh.vt.screens.active.selection;
    try std.testing.expect((try fresh.search("EARLY_HISTORY", 0)).offset != null);
    try std.testing.expect((try fresh.search("ALT_OUTPUT", 0)).offset != null);
    try std.testing.expect((try fresh.search("NEW_SHELL", 0)).offset != null);
    try std.testing.expectEqualDeep(viewport, fresh.vt.screens.active.pages.viewport);
    try std.testing.expectEqualDeep(selection, fresh.vt.screens.active.selection);
}

test "scrollback retains multi-page history while snapshots cap to the tail 50 KB" {
    const old = try Terminal.create(80, 24);
    defer old.destroy();
    var line: [128]u8 = undefined;
    const pad: [60]u8 = @splat('x');
    for (0..2000) |i| {
        const text = try std.fmt.bufPrint(&line, "LINE_{d:0>4} {s}\r\n", .{ i, &pad });
        old.feed(text);
    }
    // Earlier history beyond two standard pages is still retained in scrollback.
    try std.testing.expect((try old.search("LINE_0000", 0)).offset != null);

    // Primary screen: both recovery and live snapshots stay within 50 KB and keep the tail.
    const saved = try old.snapshot();
    defer a.free(saved);
    try std.testing.expect(saved.len <= Terminal.snapshot_max_bytes);
    const replayed = try Terminal.create(80, 24);
    defer replayed.destroy();
    replayed.feed(saved);
    try std.testing.expect((try replayed.search("LINE_1999", 0)).offset != null);
    try std.testing.expect((try replayed.search("LINE_0000", 0)).offset == null);

    const live = try old.liveSnapshot();
    defer a.free(live);
    try std.testing.expect(live.len <= Terminal.snapshot_max_bytes);
    const live_replayed = try Terminal.create(80, 24);
    defer live_replayed.destroy();
    live_replayed.feed(live);
    try std.testing.expect((try live_replayed.search("LINE_1999", 0)).offset != null);
    try std.testing.expect((try live_replayed.search("LINE_0000", 0)).offset == null);
    try std.testing.expectEqual(old.vt.screens.active.cursor.x, live_replayed.vt.screens.active.cursor.x);
    try std.testing.expectEqual(old.vt.screens.active.cursor.y, live_replayed.vt.screens.active.cursor.y);

    // Alternate screen: snapshots still fit in 50 KB and keep alternate output plus recent primary history.
    old.feed("\x1b[?1049hALT_ACTIVE");
    const alt_saved = try old.snapshot();
    defer a.free(alt_saved);
    try std.testing.expect(alt_saved.len <= Terminal.snapshot_max_bytes);
    const alt_replayed = try Terminal.create(80, 24);
    defer alt_replayed.destroy();
    alt_replayed.feed(alt_saved);
    try std.testing.expect((try alt_replayed.search("ALT_ACTIVE", 0)).offset != null);
    try std.testing.expect((try alt_replayed.search("LINE_1999", 0)).offset != null);
    try std.testing.expect((try alt_replayed.search("LINE_0000", 0)).offset == null);

    const alt_live = try old.liveSnapshot();
    defer a.free(alt_live);
    try std.testing.expect(alt_live.len <= Terminal.snapshot_max_bytes);
}

test "idle compression compresses cold scrollback pages and snapshots leave them compressed" {
    const t = try Terminal.create(80, 24);
    defer t.destroy();
    var line: [128]u8 = undefined;
    const pad: [60]u8 = @splat('y');
    for (0..2500) |i| {
        const text = try std.fmt.bufPrint(&line, "HIST_{d:0>4} {s}\r\n", .{ i, &pad });
        t.feed(text);
    }
    const primary = t.vt.screens.get(.primary).?;
    const first = primary.pages.pages.first.?;
    try std.testing.expectEqual(.resident, first.storage());

    // First call observes the new activity and arms the idle delay; before 250 ms nothing compresses.
    try std.testing.expect(!t.compressIdleAt(1000));
    try std.testing.expect(!t.compressIdleAt(1249));
    try std.testing.expectEqual(.resident, first.storage());

    var steps: usize = 0;
    while (t.compressIdleAt(1250)) : (steps += 1) {
        try std.testing.expect(steps < 256);
    }
    try std.testing.expectEqual(.compressed, first.storage());
    // Already idle and complete: another step does no work.
    try std.testing.expect(!t.compressIdleAt(2000));

    // Tail-capped snapshots never decompress older cold pages.
    const saved = try t.snapshot();
    defer a.free(saved);
    try std.testing.expectEqual(.compressed, first.storage());
    const live = try t.liveSnapshot();
    defer a.free(live);
    try std.testing.expectEqual(.compressed, first.storage());

    // Old compressed history remains searchable.
    try std.testing.expect((try t.search("HIST_0000", 0)).offset != null);
}

test "snapshot stays within 50 KB even when unwrapped wrapped rows expand blank cells" {
    const t = try Terminal.create(80, 24);
    defer t.destroy();
    for (0..1000) |_| t.feed("\r\x1b[2X\x1b[2Ga\x1b[80G中");
    const saved = try t.snapshot();
    defer a.free(saved);
    try std.testing.expect(saved.len <= Terminal.snapshot_max_bytes);
}

test "snapshot and history leave compressed tail pages compressed, and liveSnapshot re-arms compression" {
    const t = try Terminal.create(80, 24);
    defer t.destroy();
    for (0..2500) |_| t.feed("a\r\n");
    try std.testing.expect(!t.compressIdleAt(1000));
    // Backward clock jump re-anchors rather than stalling compression.
    try std.testing.expect(!t.compressIdleAt(500));
    try std.testing.expect(!t.compressIdleAt(749));
    var steps: usize = 0;
    while (t.compressIdleAt(750)) : (steps += 1) try std.testing.expect(steps < 256);

    const primary = t.vt.screens.get(.primary).?;
    const active_node = primary.pages.getTopLeft(.active).node;
    var node = primary.pages.pages.first;
    var cold_count: usize = 0;
    while (node) |n| : (node = n.next) {
        if (n == active_node) break;
        cold_count += 1;
        try std.testing.expectEqual(.compressed, n.storage());
    }
    try std.testing.expect(cold_count >= 2);

    // Neither snapshot nor history (full or bounded) decompresses any cold page.
    const saved = try t.snapshot();
    defer a.free(saved);
    const full_hist = try t.history(null);
    defer a.free(full_hist);
    const tail_hist = try t.history(64 * 1024);
    defer a.free(tail_hist);
    node = primary.pages.pages.first;
    while (node) |n| : (node = n.next) {
        if (n == active_node) break;
        try std.testing.expectEqual(.compressed, n.storage());
    }

    // liveSnapshot may restore pages in the 50 KB tail, and re-arms idle compression.
    const live = try t.liveSnapshot();
    defer a.free(live);
    try std.testing.expect(t.compression_pending);
    const after_live = t.compression_changed_at + Terminal.compression_idle_ms;
    steps = 0;
    while (t.compressIdleAt(after_live)) : (steps += 1) try std.testing.expect(steps < 256);
    node = primary.pages.pages.first;
    while (node) |n| : (node = n.next) {
        if (n == active_node) break;
        try std.testing.expectEqual(.compressed, n.storage());
    }
}

test "liveSnapshot preserves active row positions when trailing rows are blank" {
    const old = try Terminal.create(80, 24);
    defer old.destroy();
    for (0..2000) |i| {
        var line: [96]u8 = undefined;
        old.feed(try std.fmt.bufPrint(&line, "HIST_{d:0>4}\r\n", .{i}));
    }
    old.feed("\x1b[H\x1b[JTOP_ONLY");
    const live = try old.liveSnapshot();
    defer a.free(live);
    try std.testing.expect(live.len <= Terminal.snapshot_max_bytes);
    const fresh = try Terminal.create(80, 24);
    defer fresh.destroy();
    fresh.feed(live);
    const before = try old.liveText();
    defer a.free(before);
    const after = try fresh.liveText();
    defer a.free(after);
    try std.testing.expectEqualStrings(before, after);
    try std.testing.expectEqual(old.vt.screens.active.cursor.x, fresh.vt.screens.active.cursor.x);
    try std.testing.expectEqual(old.vt.screens.active.cursor.y, fresh.vt.screens.active.cursor.y);
}

test "setDefaultScrollback and setScrollback update scrollback limits" {
    defer Terminal.setDefaultScrollback(Terminal.default_max_scrollback_bytes);
    Terminal.setDefaultScrollback(0);
    const disabled = try Terminal.create(30, 4);
    defer disabled.destroy();
    disabled.feed("DROPPED\r\n1\r\n2\r\n3\r\n4\r\n5\r\n");
    try std.testing.expect((try disabled.search("DROPPED", 0)).offset == null);

    disabled.setScrollback(null);
    disabled.feed("UNLIMITED\r\n1\r\n2\r\n3\r\n4\r\n5\r\n");
    try std.testing.expect((try disabled.search("UNLIMITED", 0)).offset != null);
    disabled.setScrollback(0);
    try std.testing.expect((try disabled.search("UNLIMITED", 0)).offset == null);
}

test "a faded snapshot keeps each style and draws all of it faint" {
    const old = try Terminal.create(30, 4);
    defer old.destroy();
    old.feed("\x1b[1;31mRED\x1b[0m PLAIN \x1b[2;22mNORMAL");
    const faded = try old.fadedSnapshot();
    defer a.free(faded);
    const fresh = try Terminal.create(30, 4);
    defer fresh.destroy();
    fresh.feed(faded);
    try fresh.updateRender();
    const row = fresh.render.row_data.items(.cells)[0];
    for ([_]usize{ 0, 4, 10 }) |col| {
        try std.testing.expect(row.items(.raw)[col].style_id != 0);
        try std.testing.expect(row.items(.style)[col].flags.faint);
    }
    try std.testing.expect(row.items(.style)[0].flags.bold);
    try std.testing.expect(row.items(.style)[0].fg_color != .none);
    try std.testing.expect(row.items(.style)[4].fg_color == .none);
}

test "a faded snapshot puts back the blank rows and the cursor" {
    inline for (.{ "A\r\nB\r\n", "A\r\nB", "\x1b[2J\x1b[HTOP\x1b[5;1HBOX\r\n", "\x1b[3;4H", "1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n8\r\n9\x1b[2;3H" }) |input| {
        const old = try Terminal.create(20, 6);
        defer old.destroy();
        old.feed(input);
        const faded = try old.fadedSnapshot();
        defer a.free(faded);
        const fresh = try Terminal.create(20, 6);
        defer fresh.destroy();
        fresh.feed(faded);
        const before = try old.liveText();
        defer a.free(before);
        const after = try fresh.liveText();
        defer a.free(after);
        try std.testing.expectEqualStrings(before, after);
        try std.testing.expectEqual(old.vt.screens.active.cursor.x, fresh.vt.screens.active.cursor.x);
        try std.testing.expectEqual(old.vt.screens.active.cursor.y, fresh.vt.screens.active.cursor.y);
    }
}

test "terminal reports host colors and keeps application overrides" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    t.feed("\x1b]10;?\x1b\\\x1b]11;?\x1b\\");
    try std.testing.expectEqualStrings("\x1b]10;rgb:ffff/ffff/ffff\x1b\\\x1b]11;rgb:0000/0000/0000\x1b\\", t.pending.items);
    t.clearPending();
    var theme: Theme = .{
        .foreground = .{ .r = 220, .g = 220, .b = 220 },
        .background = .{ .r = 30, .g = 30, .b = 30 },
    };
    theme.palette[2] = .{ .r = 12, .g = 200, .b = 30 };
    t.applyTheme(theme);
    t.feed("\x1b]10;?\x1b\\\x1b]11;?\x07\x1b]4;2;?\x1b\\");
    try std.testing.expectEqualStrings("\x1b]10;rgb:dcdc/dcdc/dcdc\x1b\\\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b]4;2;rgb:0c0c/c8c8/1e1e\x1b\\", t.pending.items);
    try t.render.update(a, &t.vt);
    try std.testing.expectEqual(theme.background.?, t.render.colors.background);
    try std.testing.expectEqual(theme.palette[2].?, t.render.colors.palette[2]);
    // An app can override and reset colors locally without changing the host.
    t.feed("\x1b]11;rgb:01/02/03\x1b\\\x1b]4;2;rgb:04/05/06\x1b\\");
    theme.background = .{ .r = 50, .g = 50, .b = 50 };
    t.applyTheme(theme);
    try std.testing.expectEqual(vt.color.RGB{ .r = 1, .g = 2, .b = 3 }, t.vt.colors.background.get().?);
    try std.testing.expectEqual(vt.color.RGB{ .r = 4, .g = 5, .b = 6 }, t.vt.colors.palette.current[2]);
    t.feed("\x1b]111\x1b\\\x1b]104;2\x1b\\");
    try std.testing.expectEqual(theme.background.?, t.vt.colors.background.get().?);
    try std.testing.expectEqual(theme.palette[2].?, t.vt.colors.palette.current[2]);
}

test "reap collects the terminal's own shell once and nothing for a stopped one" {
    const t = try Terminal.create(20, 4);
    defer t.destroy();
    // A stopped terminal's pid is -1, which waitpid would take as any child.
    try std.testing.expect(!t.reap());
    const pid = c.fork();
    if (pid < 0) return error.ForkFailed;
    if (pid == 0) c._exit(3);
    t.pid = pid;
    var info: c.siginfo_t = undefined;
    // Wait for the exit without collecting it.
    try std.testing.expectEqual(@as(c_int, 0), c.waitid(c.P_PID, @intCast(pid), &info, c.WEXITED | c.WNOWAIT));
    try std.testing.expect(t.reap());
    try std.testing.expect(t.exited);
    try std.testing.expectEqual(@as(c_int, 3 << 8), t.exit_status);
    try std.testing.expect(!t.reap());
}

test {
    _ = @import("../keyboard.zig");
}
