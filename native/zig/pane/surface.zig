const std = @import("std");
const terminal = @import("terminal.zig");
const vt = terminal.vt;
const hyperlink = @import("hyperlinks.zig");
const graphics = @import("graphics.zig");
const cursor_style = @import("../cursor_style.zig");

/// The daemon's id for a pane, which link ids carry.
pub const PaneId = enum(u32) { _ };

pub const Surface = struct {
    pane: PaneId,
    cols: u16,
    rows: u16,
    lines: []const []const u8,
    cursor: ?struct { x: u16, y: u16 },
    /// The shape the program asked for, kept while the cursor is hidden.
    cursor_style: cursor_style.Style = .default,
    images: []const graphics.Placement = &.{},
};

/// Each line starts with its own style and ends with SGR reset. Coordinates,
/// cursor visibility, and all surrounding UI belong to the consuming viewer.
pub fn capture(allocator: std.mem.Allocator, id: PaneId, t: *terminal.Terminal) !Surface {
    try t.updateRender();
    const state = &t.render;
    try t.surface_rows.prepare(@intFromEnum(id), state.cols, state.rows);
    const lines = try allocator.alloc([]const u8, state.rows);
    var used: usize = 0;
    errdefer {
        for (lines[0..used]) |line| allocator.free(line);
        allocator.free(lines);
    }
    for (lines, 0..) |*line, row| {
        const cached = &t.surface_rows.rows[row];
        if (!cached.valid) {
            cached.out.clearRetainingCapacity();
            try writeRow(&cached.out.writer, state, t.hyperlinks(), id, row, state.cols, false);
            cached.valid = true;
            t.surface_rows.formatted +%= 1;
        } else t.surface_rows.reused +%= 1;
        line.* = try allocator.dupe(u8, cached.out.written());
        used += 1;
    }
    return .{
        .pane = id,
        .cols = state.cols,
        .rows = state.rows,
        .lines = lines,
        .images = try allocator.dupe(graphics.Placement, t.graphics.placements.items),
        .cursor = if (state.cursor.visible) if (state.cursor.viewport) |pos| .{ .x = pos.x, .y = pos.y } else null else null,
        .cursor_style = t.render_cursor_style,
    };
}

pub fn writeRow(w: *std.Io.Writer, state: *const vt.RenderState, links: []const hyperlink.Link, pane: PaneId, row: usize, cols: u16, dimmed: bool) !void {
    return writeRowHovered(w, state, links, pane, row, cols, dimmed, null, &.{});
}

pub fn writeRowHovered(w: *std.Io.Writer, state: *const vt.RenderState, links: []const hyperlink.Link, pane: PaneId, row: usize, cols: u16, dimmed: bool, hovered: ?u64, marked: []const u64) !void {
    const cells = state.row_data.items(.cells)[row];
    var active_link: ?u64 = null;
    var link_index: usize = 0;
    while (link_index < links.len and links[link_index].row < row) link_index += 1;
    var last_style: ?vt.Style = null;
    var last_fg: ?vt.color.RGB = null;
    var last_bg: ?vt.color.RGB = null;
    for (cells.items(.raw), 0..) |cell, col| {
        if (col >= cols) break;
        if (cell.wide == .spacer_tail or cell.wide == .spacer_head) continue;
        var style: terminal.vt.Style = if (cell.style_id == 0) .{} else cells.items(.style)[col];
        while (link_index < links.len and links[link_index].row == row and links[link_index].end <= col) link_index += 1;
        const at_link = link_index < links.len and links[link_index].row == row and
            links[link_index].start <= col and col < links[link_index].end;
        const link: ?hyperlink.Link = if (!style.flags.invisible and at_link) links[link_index] else null;
        const link_id: ?u64 = if (link) |value| value.id else null;
        const dotted = link_id != null and link_id != hovered and style.flags.underline == .none and
            std.mem.indexOfScalar(u64, marked, link_id.?) != null;
        if (dotted) style.flags.underline = .dotted;
        if (hovered != null and link_id == hovered) style.flags.underline = .single;
        // A path found in plain text stays Corgi's: the host can't open a relative one.
        const target: ?hyperlink.Link = if (link != null and !link.?.path) link else null;
        const target_id: ?u64 = if (target) |value| value.id else null;
        if (active_link != target_id) {
            if (active_link != null) try w.writeAll("\x1b]8;;\x1b\\");
            if (target) |value| try w.print("\x1b]8;id=corgi-{d}-{x};{s}\x1b\\", .{ @intFromEnum(pane), value.id, value.uri });
            active_link = target_id;
        }
        var fg = style.fg(.{ .default = state.colors.foreground, .palette = &state.colors.palette });
        var bg = style.bg(&cell, &state.colors.palette) orelse state.colors.background;
        if (dimmed) {
            // A cell on a light background fades toward white, so light themes recede too.
            const light = isLight(bg);
            fg = dim(fg, light);
            bg = dim(bg, light);
        }
        const selected = if (state.row_data.items(.selection)[row]) |range| col >= range[0] and col <= range[1] else false;
        if (style.flags.inverse != selected) std.mem.swap(terminal.vt.color.RGB, &fg, &bg);
        if (last_style == null or !last_style.?.eql(style) or !std.meta.eql(last_fg.?, fg) or !std.meta.eql(last_bg.?, bg)) {
            try w.print("\x1b[0;38;2;{d};{d};{d};48;2;{d};{d};{d}m", .{ fg.r, fg.g, fg.b, bg.r, bg.g, bg.b });
            if (style.flags.bold) try w.writeAll("\x1b[1m");
            if (style.flags.faint) try w.writeAll("\x1b[2m");
            if (style.flags.italic) try w.writeAll("\x1b[3m");
            if (style.flags.underline != .none) try w.writeAll(if (dotted) "\x1b[4:4m" else "\x1b[4m");
            if (style.flags.strikethrough) try w.writeAll("\x1b[9m");
            last_style = style;
            last_fg = fg;
            last_bg = bg;
        }
        const cp = cell.codepoint();
        const blank = cp == 0 or cp == vt.kitty.graphics.unicode.placeholder or style.flags.invisible;
        var bytes: [4]u8 = undefined;
        const len = try std.unicode.utf8Encode(if (blank) ' ' else cp, &bytes);
        try w.writeAll(bytes[0..len]);
        if (cell.content_tag == .codepoint_grapheme and !blank) for (cells.items(.grapheme)[col]) |extra| {
            const n = try std.unicode.utf8Encode(extra, &bytes);
            try w.writeAll(bytes[0..n]);
        };
    }
    if (active_link != null) try w.writeAll("\x1b]8;;\x1b\\");
    try w.writeAll("\x1b[0m");
}

/// Fades a color halfway toward black, or toward white for a cell on a
/// light background.
fn dim(color: vt.color.RGB, light: bool) vt.color.RGB {
    const toward: u16 = if (light) 255 else 0;
    return .{
        .r = @intCast((@as(u16, color.r) + toward) / 2),
        .g = @intCast((@as(u16, color.g) + toward) / 2),
        .b = @intCast((@as(u16, color.b) + toward) / 2),
    };
}

fn isLight(color: vt.color.RGB) bool {
    return @as(u32, color.r) * 299 + @as(u32, color.g) * 587 + @as(u32, color.b) * 114 > 127_500;
}

pub const Modes = struct {
    bracketed_paste: bool,
    cursor_keys: bool,
    keypad_keys: bool,
    backarrow: bool,
    numlock: bool,
    alt_escape: bool,
    modify_other: bool,
    kitty: u5,
    mouse_event: @FieldType(vt.input.MouseEncodeOptions, "event"),
    mouse_format: @FieldType(vt.input.MouseEncodeOptions, "format"),
    /// The program takes pastes as Kitty paste events (mode 5522).
    paste_events: bool = false,
};
/// A receipt for a particular terminal and requested viewport. It is independent
/// of Ghostty's dirty flags, which other render consumers are allowed to clear.
pub const Stamp = struct {
    identity: u64,
    revision: u64,
    offset: ?usize,

    // Native JSON keeps receipts exact without a JavaScript reviver per field.
    pub fn jsonStringify(value: Stamp, writer: *std.json.Stringify) !void {
        try writer.beginObject();
        try writer.objectField("identity");
        try writer.print("\"{d}\"", .{value.identity});
        try writer.objectField("revision");
        try writer.print("\"{d}\"", .{value.revision});
        try writer.objectField("offset");
        try writer.write(value.offset);
        try writer.endObject();
    }
};
pub fn stamp(t: *const terminal.Terminal, offset: ?usize) Stamp {
    return .{ .identity = t.surface_identity, .revision = t.surface_revision, .offset = offset };
}
pub const View = struct { surface: Surface, bottom: usize, offset: usize, modes: Modes, stamp: Stamp };

test "native surface receipts serialize exactly as decimal strings" {
    const allocator = std.testing.allocator;
    for ([_]u64{ 0, (1 << 53) - 1, 1 << 53, std.math.maxInt(u64) }) |number| {
        for ([_]?usize{ null, (1 << 53) - 1 }) |offset| {
            const bytes = try std.json.Stringify.valueAlloc(allocator, Stamp{
                .identity = number,
                .revision = number,
                .offset = offset,
            }, .{});
            defer allocator.free(bytes);
            const parsed = try std.json.parseFromSlice(struct {
                identity: []const u8,
                revision: []const u8,
                offset: ?usize,
            }, allocator, bytes, .{});
            defer parsed.deinit();
            try std.testing.expectEqual(number, try std.fmt.parseInt(u64, parsed.value.identity, 10));
            try std.testing.expectEqual(number, try std.fmt.parseInt(u64, parsed.value.revision, 10));
            try std.testing.expectEqual(offset, parsed.value.offset);
        }
    }
}

/// Borrow a viewport for a synchronous capture; never change another viewer's
/// scroll or selection. A pending synchronized redraw keeps its completed frame.
pub fn captureView(allocator: std.mem.Allocator, id: PaneId, t: *terminal.Terminal, offset: ?usize) !View {
    const screen = t.vt.screens.active;
    const pages = &screen.pages;
    const bottom = pages.total_rows -| t.vt.rows;
    const saved = t.borrowViewport();
    const synchronized = t.vt.modes.get(.synchronized_output);
    const borrowed = !synchronized and (offset != null or pages.viewport != .active or saved.selection != null);
    defer if (borrowed) saved.restore();
    if (borrowed) {
        screen.selection = null;
        if (offset) |row| t.vt.scrollViewport(.{ .row = row }) else t.vt.scrollViewport(.bottom);
        t.vt.flags.dirty.clear = true;
    }
    return .{
        .surface = try capture(allocator, id, t),
        .stamp = stamp(t, offset),
        .bottom = bottom,
        .offset = @min(offset orelse bottom, bottom),
        .modes = modes(t),
    };
}
/// How a viewer encodes input for the program in `t`.
pub fn modes(t: *const terminal.Terminal) Modes {
    return .{
        .bracketed_paste = t.vt.modes.get(.bracketed_paste),
        .cursor_keys = t.vt.modes.get(.cursor_keys),
        .keypad_keys = t.vt.modes.get(.keypad_keys),
        .backarrow = t.vt.modes.get(.backarrow_key_mode),
        .numlock = t.vt.modes.get(.ignore_keypad_with_numlock),
        .alt_escape = t.vt.modes.get(.alt_esc_prefix),
        .modify_other = t.vt.flags.modify_other_keys_2,
        .kitty = t.vt.screens.active.kitty_keyboard.current().int(),
        .mouse_event = t.vt.flags.mouse_event,
        .mouse_format = t.vt.flags.mouse_format,
        .paste_events = t.vt.modes.get(.kitty_paste_events),
    };
}

test "capture carries the cursor shape the program selected" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(10, 2);
    defer t.destroy();
    try std.testing.expectEqual(cursor_style.Style.default, (try capture(arena.allocator(), @enumFromInt(1), t)).cursor_style);
    for ([_]struct { []const u8, cursor_style.Style }{
        .{ "\x1b[6 q", .steady_bar },
        .{ "\x1b[?12h", .blinking_bar },
        .{ "\x1b[?25l", .blinking_bar },
        .{ "\x1b[3 q", .blinking_underline },
        .{ "\x1b[2 q", .steady_block },
        .{ "\x1b[0 q", .default },
        .{ "\x1b[?12h", .default },
    }) |case| {
        t.feed(case[0]);
        try std.testing.expectEqual(case[1], (try capture(arena.allocator(), @enumFromInt(1), t)).cursor_style);
    }
    // A synchronized redraw's shape waits for its cells.
    t.feed("\x1b[?2026h\x1b[6 q");
    try std.testing.expectEqual(cursor_style.Style.default, (try capture(arena.allocator(), @enumFromInt(1), t)).cursor_style);
    t.feed("\x1b[?2026l");
    try std.testing.expectEqual(cursor_style.Style.steady_bar, (try capture(arena.allocator(), @enumFromInt(1), t)).cursor_style);
    const json = try std.json.Stringify.valueAlloc(arena.allocator(), Surface{ .pane = @enumFromInt(1), .cols = 1, .rows = 0, .lines = &.{}, .cursor = null, .cursor_style = .steady_bar }, .{});
    try std.testing.expect(std.mem.indexOf(u8, json, "\"cursor_style\":\"steady_bar\"") != null);
}

test "named hyperlinks survive capture and a second terminal render without leaking" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(32, 3);
    defer t.destroy();
    t.feed("\x1b]8;id=docs;https://example.com/docs\x1b\\\x1b[4mDocs 界\x1b]8;;\x1b\\\x1b[0m plain");
    const captured = try capture(arena.allocator(), @enumFromInt(7), t);
    try std.testing.expect(std.mem.indexOf(u8, captured.lines[0], ";https://example.com/docs\x1b\\") != null);
    const mirror = try terminal.Terminal.create(32, 3);
    defer mirror.destroy();
    mirror.feed(captured.lines[0]);
    const again = try capture(arena.allocator(), @enumFromInt(7), mirror);
    const host = try terminal.Terminal.create(32, 3);
    defer host.destroy();
    host.feed(again.lines[0]);
    try host.updateRender();
    try std.testing.expectEqual(@as(usize, 1), host.hyperlinks().len);
    const link = host.hyperlinks()[0];
    try std.testing.expectEqualStrings("https://example.com/docs", link.uri);
    try std.testing.expectEqual(@as(usize, 0), link.start);
    try std.testing.expectEqual(@as(usize, 7), link.end);
    // A redraw of the same source retains the same emitted identity.
    const repeated = try capture(arena.allocator(), @enumFromInt(7), t);
    try std.testing.expectEqualStrings(captured.lines[0], repeated.lines[0]);
}

test "hyperlinks retain completed frame during synchronized output and disappear on overwrite" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(20, 2);
    defer t.destroy();
    t.feed("\x1b]8;;https://example.com/old\x1b\\OLD\x1b]8;;\x1b\\");
    const before = try capture(arena.allocator(), @enumFromInt(1), t);
    t.feed("\x1b[?2026h\x1b[2J\x1b[HNEW");
    const during = try capture(arena.allocator(), @enumFromInt(1), t);
    try std.testing.expectEqualStrings(before.lines[0], during.lines[0]);
    t.feed("\x1b[?2026l");
    const after = try capture(arena.allocator(), @enumFromInt(1), t);
    try std.testing.expect(std.mem.indexOf(u8, after.lines[0], "\x1b]8;") == null);
}

test "plain web links map Unicode cells, trim punctuation and preserve explicit targets" {
    const t = try terminal.Terminal.create(100, 4);
    defer t.destroy();
    t.feed("界e\xcc\x81 (https://example.com/a_(b)). plain\r\n" ++
        "\x1b]8;;https://explicit.example/\x1b\\https://printed.example/\x1b]8;;\x1b\\" ++
        " \x1b[8mhttps://hidden.example/\x1b[0m");
    try t.updateRender();
    try std.testing.expectEqual(@as(usize, 2), t.hyperlinks().len);
    try std.testing.expectEqualStrings("https://example.com/a_(b)", t.hyperlinks()[0].uri);
    try std.testing.expectEqual(@as(usize, 5), t.hyperlinks()[0].start);
    try std.testing.expectEqual(@as(usize, 30), t.hyperlinks()[0].end);
    try std.testing.expectEqualStrings("https://explicit.example/", t.hyperlinks()[1].uri);
}

test "plain image paths survive link prefiltering without web links" {
    const t = try terminal.Terminal.create(40, 2);
    defer t.destroy();
    t.feed("Image: /tmp/photo.PNG plain.txt");
    try t.updateRender();
    try std.testing.expectEqual(@as(usize, 2), t.hyperlinks().len);
    try std.testing.expectEqualStrings("file:///tmp/photo.PNG", t.hyperlinks()[0].uri);
    try std.testing.expect(!t.hyperlinks()[0].path);
    try std.testing.expectEqualStrings("plain.txt", t.hyperlinks()[1].uri);
    try std.testing.expect(t.hyperlinks()[1].path);
}

test "plain file paths carry the line and column their text gives" {
    const t = try terminal.Terminal.create(80, 8);
    defer t.destroy();
    t.feed("Read(package.json) and src/review/syntax.ts:378, then\r\n" ++
        "    at lexLine (src/review/syntax.ts:301:17)\r\n" ++
        "Foo.cs(42,7): error; see app.py#L12 or ~/notes/.env.\r\n" ++
        "  File \"/srv/app.py\", line 42, in main\r\n" ++
        "1.84 GB at 12:30 // v1.2.3 http and/ or ./");
    try t.updateRender();
    const expected = [_]struct { []const u8, usize, usize, usize }{
        .{ "package.json", 0, 5, 17 },
        .{ "src/review/syntax.ts:378", 0, 23, 47 },
        .{ "src/review/syntax.ts:301:17", 1, 16, 43 },
        .{ "Foo.cs:42:7", 2, 0, 12 },
        .{ "app.py:12", 2, 25, 35 },
        .{ "~/notes/.env", 2, 39, 51 },
        .{ "/srv/app.py:42", 3, 8, 19 },
    };
    const links = t.hyperlinks();
    try std.testing.expectEqual(expected.len, links.len);
    for (expected, links) |want, link| {
        try std.testing.expectEqualStrings(want[0], link.uri);
        try std.testing.expect(link.path);
        try std.testing.expectEqual(want[1], link.row);
        try std.testing.expectEqual(want[2], link.start);
        try std.testing.expectEqual(want[3], link.end);
    }
}

test "plain file paths carry line ranges and underline them whole" {
    const t = try terminal.Terminal.create(100, 8);
    defer t.destroy();
    t.feed("see src/providers/antigravity/account.ts:313-316 and a.ts:10:4-12:8\r\n" ++
        "same a.ts:10:4-18 or b.ts#L5-L9 or c.ts#L5-9 or d.ts#L5C2-L9C6\r\n" ++
        "paren Foo.cs(42-45) and Bar.cs(42,7-45,9), reversed x.ts:20-10 and eq y.ts:8-8");
    try t.updateRender();
    const expected = [_]struct { []const u8, usize, usize, usize }{
        .{ "src/providers/antigravity/account.ts:313-316", 0, 4, 48 },
        .{ "a.ts:10:4-12:8", 0, 53, 67 },
        .{ "a.ts:10:4", 1, 5, 17 },
        .{ "b.ts:5-9", 1, 21, 31 },
        .{ "c.ts:5-9", 1, 35, 44 },
        .{ "d.ts:5:2-9:6", 1, 48, 62 },
        .{ "Foo.cs:42-45", 2, 6, 19 },
        .{ "Bar.cs:42:7-45:9", 2, 24, 41 },
        .{ "x.ts:20", 2, 52, 59 },
        .{ "y.ts:8", 2, 70, 78 },
    };
    const links = t.hyperlinks();
    try std.testing.expectEqual(expected.len, links.len);
    for (expected, links) |want, link| {
        try std.testing.expectEqualStrings(want[0], link.uri);
        try std.testing.expect(link.path);
        try std.testing.expectEqual(want[1], link.row);
        try std.testing.expectEqual(want[2], link.start);
        try std.testing.expectEqual(want[3], link.end);
    }
}

test "plain file paths underline on hover without a host link" {
    var out: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer out.deinit();
    const t = try terminal.Terminal.create(30, 2);
    defer t.destroy();
    t.feed("see src/a.ts:3 now");
    try t.updateRender();
    const link = t.hyperlinks()[0];
    try writeRowHovered(&out.writer, &t.render, t.hyperlinks(), @enumFromInt(1), 0, 30, false, link.id, &.{});
    try std.testing.expect(std.mem.indexOf(u8, out.written(), "\x1b[4m") != null);
    try std.testing.expect(std.mem.indexOf(u8, out.written(), "\x1b]8;") == null);
}

const conversation = "codex:01a28e03-8ece-7821-9675-1c303a722314";
/// Expects a screen showing only `text` to have just the reference `want`, or none.
fn expectReference(text: []const u8, want: ?[]const u8) !void {
    const t = try terminal.Terminal.create(100, 2);
    defer t.destroy();
    t.feed(text);
    try t.updateRender();
    const links = t.hyperlinks();
    errdefer std.debug.print("in \"{s}\"\n", .{text});
    try std.testing.expectEqual(@as(usize, if (want == null) 0 else 1), links.len);
    if (want) |uri| {
        try std.testing.expectEqualStrings(uri, links[0].uri);
        try std.testing.expect(links[0].path);
        try std.testing.expectEqual(uri.len, links[0].end - links[0].start);
    }
}

test "plain pane and conversation references stand alone" {
    for ([_][]const u8{
        "pane 945",                 "(pane 945)",       "pane 945.",                  "pane 945:",
        "in pane 945, run",         "\u{2192}pane 945", "\u{2502}pane 945\u{2502}",   "\u{8bf7}\u{770b}pane 945\u{3002}",
        "\u{201c}pane 945\u{201d}", "pane 945\u{2026}", "src/app.ts\u{ff0c}pane 945", "\u{2502} pane 945 \u{2502} done \u{2502}",
        // A viewer gets concealed cells as blanks.
        "pane\x1b[8m \x1b[0m945",
    }) |text| try expectReference(text, "pane 945");
    for ([_][]const u8{ "Pane 945", "session 945", "Session 945" }) |text| try expectReference(text, text);
    for ([_][]const u8{
        conversation,
        "see " ++ conversation ++ ".",
        "@" ++ conversation,
        "\u{2502}" ++ conversation ++ "\u{2502}",
        "\u{2192}" ++ conversation,
    }) |text| try expectReference(text, conversation);
    for ([_][]const u8{
        "PANE 945",        "pane  945", "pane #945", "pane945",         "pane 0",
        "pane 007",        "subpane 3", "my-pane 3", "pane 3rd",        "pane 2.5",
        "pane 3-5",        "pane 3/4",  "pane 3:1",  "pane 1234567890", "pane three",
        "claude:0f315d2b", "obsession 3", "session 3rd", "sessions 3rd",
    }) |text| try expectReference(text, null);
    // Files keep their lines.
    try expectReference("Makefile:42", "Makefile:42");
    try expectReference("claude:12", "claude:12");
}

test "a plain pane reference carries the machine named after it" {
    for ([_][2][]const u8{
        .{ "pane 10 on trurl, close", "pane 10 on trurl" },
        .{ "pane 10 on my-server.lan.", "pane 10 on my-server.lan" },
        .{ "paste it into the pane 10 on\r\n  trurl", "pane 10 on trurl" },
        .{ "pane 10 \x1b[8m\u{65e5}\x1b[0m on trurl", "pane 10 on trurl" },
        .{ "pane 10 on this Mac", "pane 10" },
        .{ "pane 10 only", "pane 10" },
        .{ "pane 10, on trurl", "pane 10" },
    }) |case| {
        const t = try terminal.Terminal.create(40, 3);
        defer t.destroy();
        t.feed(case[0]);
        try t.updateRender();
        errdefer std.debug.print("in \"{s}\"\n", .{case[0]});
        try std.testing.expectEqualStrings(case[1], t.hyperlinks()[0].uri);
        try std.testing.expectEqual(7, t.hyperlinks()[0].end - t.hyperlinks()[0].start);
    }
}

test "each number in a plain list of panes is a reference of its own" {
    for ([_]struct { []const u8, []const []const u8, []const []const u8 }{
        .{ "panes 12345/53535", &.{ "panes 12345", "pane 53535" }, &.{ "panes 12345", "53535" } },
        .{ "Sessions 12/15.", &.{ "Sessions 12", "pane 15" }, &.{ "Sessions 12", "15" } },
        .{ "(panes 945, 933 and 12)", &.{ "panes 945", "pane 933", "pane 12" }, &.{ "panes 945", "933", "12" } },
        .{ "panes 9,8, and 7: go", &.{ "panes 9", "pane 8", "pane 7" }, &.{ "panes 9", "8", "7" } },
        .{ "panes 1 and\r\n  2 wait", &.{ "panes 1", "pane 2" }, &.{ "panes 1", "2" } },
        .{ "panes 1\r\nand 2", &.{ "panes 1", "pane 2" }, &.{ "panes 1", "2" } },
        .{ "panes 1 and 2/3", &.{ "panes 1", "pane 2", "pane 3" }, &.{ "panes 1", "2", "3" } },
        // "and" brings the last number, and a list goes on no further than the next row.
        .{ "panes 1 and 2, 20 minutes ago", &.{ "panes 1", "pane 2" }, &.{ "panes 1", "2" } },
        .{ "panes 1,\r\n\r\n2 files", &.{"panes 1"}, &.{"panes 1"} },
        .{ "\u{2705} \u{65e5}\u{672c}\r\npanes 1,\r\n\r\n2 files", &.{"panes 1"}, &.{"panes 1"} },
        .{ "panes 12/15 on trurl", &.{ "panes 12 on trurl", "pane 15 on trurl" }, &.{ "panes 12", "15" } },
        .{ "panes 12", &.{"panes 12"}, &.{"panes 12"} },
        // What follows the last number that stands alone is text.
        .{ "panes 12 and 15.5", &.{"panes 12"}, &.{"panes 12"} },
        .{ "panes 12, 3rd", &.{"panes 12"}, &.{"panes 12"} },
        .{ "panes 12 android 7", &.{"panes 12"}, &.{"panes 12"} },
        .{ "pane 12, 15", &.{"pane 12"}, &.{"pane 12"} },
        .{ "pane 12 and 15", &.{"pane 12"}, &.{"pane 12"} },
        .{ "pane 3/4", &.{}, &.{} },
        .{ "panes 3-5", &.{}, &.{} },
        // Such a path is the viewer's to check, as any file's name.
        .{ "panes 12/15rd", &.{"12/15rd"}, &.{"12/15rd"} },
        .{ "panes 0/4", &.{}, &.{} },
        .{ "subpanes 3/4", &.{}, &.{} },
    }) |case| {
        const t = try terminal.Terminal.create(60, 5);
        defer t.destroy();
        t.feed(case[0]);
        try t.updateRender();
        const viewer = try received(t);
        defer viewer.destroy();
        errdefer std.debug.print("in \"{s}\"\n", .{case[0]});
        for ([_]*terminal.Terminal{ t, viewer }) |shown| {
            const links = shown.hyperlinks();
            try std.testing.expectEqual(case[1].len, links.len);
            for (links, case[1], case[2], 0..) |link, uri, text, n| {
                try std.testing.expectEqualStrings(uri, link.uri);
                try std.testing.expect(link.path);
                try std.testing.expectEqual(text.len, link.end - link.start);
                for (links[0..n]) |other| try std.testing.expect(other.id != link.id);
            }
        }
    }
}

test "a list of panes wraps at the pane's edge and leaves explicit links alone" {
    const link = "\x1b]8;;https://a.example/\x1b\\";
    const end = "\x1b]8;;\x1b\\";
    for ([_]struct { []const u8, []const []const u8 }{
        .{ "panes 1/" ++ link ++ "2" ++ end ++ "/3", &.{ "panes 1", "https://a.example/", "pane 3" } },
        .{ link ++ "panes 1" ++ end ++ ", 2 and 3", &.{ "https://a.example/", "pane 2", "pane 3" } },
        // The edge falls inside the first reference, a later number, and around "and".
        .{ "0123456789012345 panes 1/2", &.{ "panes 1", "panes 1", "pane 2" } },
        .{ "01234567 panes 1/23456", &.{ "panes 1", "pane 23456", "pane 23456" } },
        .{ "01234567890 panes 1,and 2", &.{ "panes 1", "pane 2" } },
        .{ "0123456 panes 1 and 2", &.{ "panes 1", "pane 2" } },
        .{ "01234567 panes 1 and2", &.{ "panes 1", "pane 2" } },
        .{ "\u{2705}\r\n01234567 panes 1 and2", &.{ "panes 1", "pane 2" } },
    }) |case| {
        const t = try terminal.Terminal.create(20, 4);
        defer t.destroy();
        t.feed(case[0]);
        try t.updateRender();
        errdefer std.debug.print("in \"{s}\"\n", .{case[0]});
        const links = t.hyperlinks();
        try std.testing.expectEqual(case[1].len, links.len);
        for (links, case[1], 0..) |found, uri, n| {
            try std.testing.expectEqualStrings(uri, found.uri);
            const again = n > 0 and std.mem.eql(u8, uri, case[1][n - 1]);
            try std.testing.expectEqual(again, found.joined);
            if (n > 0) try std.testing.expectEqual(again, found.id == links[n - 1].id);
        }
    }
}

test "a machine's name after a list stays short, however long the word is" {
    const t = try terminal.Terminal.create(200, 20);
    defer t.destroy();
    t.feed("panes ");
    for (0..900) |_| t.feed("1/");
    t.feed("1 on ");
    for (0..1500) |_| t.feed("x");
    try t.updateRender();
    const links = t.hyperlinks();
    try std.testing.expect(links.len > 900);
    for (links) |link| {
        try std.testing.expect(link.uri.len < 90);
        // Cut to none, it would name a pane of the machine shown.
        try std.testing.expect(std.mem.indexOf(u8, link.uri, " on x") != null);
    }
}

test "plain references leave explicit links alone and write no host link" {
    const t = try terminal.Terminal.create(60, 4);
    defer t.destroy();
    t.feed("\x1b]8;;https://a.example/\x1b\\pane 12\x1b]8;;\x1b\\\r\n" ++
        "pane\x1b]8;;https://b.example/\x1b\\ \x1b]8;;\x1b\\12\r\npane 12\r\n" ++
        "pane 9\x1b]8;;https://c.example/\x1b\\45\x1b]8;;\x1b\\");
    try t.updateRender();
    const links = t.hyperlinks();
    try std.testing.expectEqual(@as(usize, 4), links.len);
    for ([_][]const u8{ "https://a.example/", "https://b.example/", "pane 12", "https://c.example/" }, links) |uri, link|
        try std.testing.expectEqualStrings(uri, link.uri);
    var out: std.Io.Writer.Allocating = .init(std.testing.allocator);
    defer out.deinit();
    try writeRowHovered(&out.writer, &t.render, links, @enumFromInt(1), 2, 60, false, null, &.{links[2].id});
    try std.testing.expect(std.mem.indexOf(u8, out.written(), "\x1b[4:4mpane 12\x1b[0;") != null);
    out.clearRetainingCapacity();
    try writeRowHovered(&out.writer, &t.render, links, @enumFromInt(1), 2, 60, false, links[2].id, &.{links[2].id});
    try std.testing.expect(std.mem.indexOf(u8, out.written(), "\x1b[4mpane 12") != null);
    try std.testing.expect(std.mem.indexOf(u8, out.written(), "\x1b]8;") == null);
}

/// Shows `t` as a viewer does, which places each row by itself.
fn received(t: *terminal.Terminal) !*terminal.Terminal {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const sent = try capture(arena.allocator(), @enumFromInt(1), t);
    const shown = try terminal.Terminal.create(sent.cols, sent.rows);
    errdefer shown.destroy();
    for (sent.lines, 1..) |line, row| {
        shown.feed(try std.fmt.allocPrint(arena.allocator(), "\x1b[{d};1H", .{row}));
        shown.feed(line);
    }
    try shown.updateRender();
    return shown;
}

test "plain references span the rows a pane's edge wraps them over, in a viewer too" {
    for ([_]struct { []const u8, ?[]const u8, usize }{
        .{ "0123456789012 pane 945 now", "pane 945", 2 },
        .{ "tests ran, see pane 945 now", "pane 945", 2 },
        .{ "see how it goes pane 945", "pane 945", 2 },
        .{ conversation, conversation, 3 },
        .{ "0123456789 " ++ conversation ++ ".", conversation, 3 },
        .{ "01234567890123456subpane 3 x", null, 0 },
        .{ "01234567890123 pane 3rd", null, 0 },
        // A program's own line break ends it.
        .{ "see pane\r\n945 and pane \r\n945", null, 0 },
        .{ "see codex:\r\n01a28e03-8ece-7821-9675-1c303a722314", null, 0 },
    }) |case| {
        const t = try terminal.Terminal.create(20, 6);
        defer t.destroy();
        t.feed(case[0]);
        try t.updateRender();
        const viewer = try received(t);
        defer viewer.destroy();
        errdefer std.debug.print("in \"{s}\"\n", .{case[0]});
        for ([_]*terminal.Terminal{ t, viewer }) |shown| {
            const links = shown.hyperlinks();
            try std.testing.expectEqual(case[2], links.len);
            for (links, 0..) |link, n| {
                try std.testing.expectEqualStrings(case[1].?, link.uri);
                try std.testing.expectEqual(links[0].id, link.id);
                try std.testing.expectEqual(n > 0, link.joined);
            }
        }
    }
}

test "plain links span soft wraps but not hard newlines and remain snapshot owned" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(20, 5);
    defer t.destroy();
    const url = "https://example.com/a-long-path";
    t.feed(url ++ " ");
    const before = try capture(arena.allocator(), @enumFromInt(9), t);
    try std.testing.expectEqual(@as(usize, 2), t.hyperlinks().len);
    for (t.hyperlinks()) |link| try std.testing.expectEqualStrings(url, link.uri);
    for (before.lines[0..2]) |line| try std.testing.expect(std.mem.indexOf(u8, line, ";" ++ url ++ "\x1b\\") != null);
    t.feed("\x1b[?2026h\x1b[2J\x1b[Hhttps://new.example/");
    const during = try capture(arena.allocator(), @enumFromInt(9), t);
    try std.testing.expectEqualStrings(before.lines[0], during.lines[0]);
    t.feed("\x1b[?2026l\x1b[2J\x1b[Hhttp://\r\nexample.com");
    _ = try capture(arena.allocator(), @enumFromInt(9), t);
    // The name alone may still be a file's, which the viewer checks.
    try std.testing.expectEqual(@as(usize, 1), t.hyperlinks().len);
    try std.testing.expect(t.hyperlinks()[0].path);
    try std.testing.expectEqualStrings("example.com", t.hyperlinks()[0].uri);
}

fn expectCanonical(id: PaneId, t: *terminal.Terminal, captured: Surface) !void {
    try t.updateRender();
    try std.testing.expectEqual(t.render.cols, captured.cols);
    try std.testing.expectEqual(t.render.rows, captured.rows);
    for (captured.lines, 0..) |line, row| {
        var fresh: std.Io.Writer.Allocating = .init(std.testing.allocator);
        defer fresh.deinit();
        try writeRow(&fresh.writer, &t.render, t.hyperlinks(), id, row, t.render.cols, false);
        try std.testing.expectEqualStrings(fresh.written(), line);
    }
}

test "canonical cache is lazy and retains row damage across other render consumers" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(20, 6);
    defer t.destroy();
    t.feed("\x1b[?7lFIRST\x1b[3;1HTHIRD\x1b[5;1HFIFTH\x1b[H");
    try t.updateRender();
    try std.testing.expectEqual(@as(usize, 0), t.surface_rows.rows.len);
    const before = try capture(arena.allocator(), @enumFromInt(1), t);
    try expectCanonical(@enumFromInt(1), t, before);
    t.feed("\x1b[3;1HX");
    try t.updateRender();
    t.feed("\x1b[5;1HY");
    const text = try t.text();
    defer @import("../os.zig").allocator.free(text);
    try t.updateRender();
    for (t.surface_rows.rows, 0..) |row, i| try std.testing.expectEqual(i % 2 == 1, row.valid);
    const after = try capture(arena.allocator(), @enumFromInt(1), t);
    try expectCanonical(@enumFromInt(1), t, after);
    try std.testing.expect(!std.mem.eql(u8, before.lines[2], after.lines[2]));
    try std.testing.expect(!std.mem.eql(u8, before.lines[4], after.lines[4]));
    for ([_]usize{ 0, 1, 3, 5 }) |row| try std.testing.expectEqualStrings(before.lines[row], after.lines[row]);
    t.feed("\x1b[?2026h\x1b[2J\x1b[HMID_REDRAW");
    const during = try capture(arena.allocator(), @enumFromInt(1), t);
    for (after.lines, during.lines) |old, current| try std.testing.expectEqualStrings(old, current);
    t.feed("\x1b[?2026l");
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
}

test "canonical cache refreshes cross-row link identities and owns old snapshots" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(40, 5);
    defer t.destroy();
    t.feed("ascii\r\nhttps://example.com/path\x1b[H");
    const before = try capture(arena.allocator(), @enumFromInt(3), t);
    t.feed("界");
    try t.updateRender();
    for (t.surface_rows.rows) |row| try std.testing.expect(!row.valid);
    const after = try capture(arena.allocator(), @enumFromInt(3), t);
    try expectCanonical(@enumFromInt(3), t, after);
    // A preceding UTF-8 byte offset changes an automatic link's identity.
    try std.testing.expect(!std.mem.eql(u8, before.lines[1], after.lines[1]));
    for ([_][]const u8{
        "\x1b[2J\x1b[Hhttps://example.com/a-very-long-path-that-wraps-around ",
        "\x1b[2;3HX",
        "\x1b[2J\x1b[H\x1b]8;id=docs;https://explicit.example/\x1b\\界e\xcc\x81\x1b]8;;\x1b\\",
        "\x1b[H\x1b[8mhttps://hidden.example/\x1b[0m",
        "\x1b[2J\x1b[HNO_LINKS",
    }) |update| {
        t.feed(update);
        try expectCanonical(@enumFromInt(3), t, try capture(arena.allocator(), @enumFromInt(3), t));
    }
    t.feed("\x1b[2J\x1b[Hhttps://example.com/");
    const one = try capture(arena.allocator(), @enumFromInt(3), t);
    const two = try capture(arena.allocator(), @enumFromInt(4), t);
    try std.testing.expect(!std.mem.eql(u8, one.lines[0], two.lines[0]));
    try expectCanonical(@enumFromInt(4), t, two);
}

test "canonical cache follows selection colors geometry and alternate screens" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(20, 4);
    defer t.destroy();
    t.feed("\x1b[31mCOLORED\x1b[0m plain");
    _ = try capture(arena.allocator(), @enumFromInt(1), t);
    try t.select(1, 0, 4, 0);
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
    try t.clearSelection();
    t.applyTheme(.{ .foreground = .{ .r = 120, .g = 130, .b = 140 }, .background = .{ .r = 1, .g = 2, .b = 3 } });
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
    for ([_][]const u8{
        "\x1b]4;1;rgb:44/55/66\x1b\\",
        "\x1b[?5h",
        "\x1b[?1049hALTERNATE",
        "\x1b[?1049l\x1b[?5l",
    }) |update| {
        t.feed(update);
        try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
    }
    try t.resize(27, 7);
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
}

test "canonical cache keeps borrowed viewports independent and snapshots owned" {
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    const t = try terminal.Terminal.create(20, 4);
    defer t.destroy();
    const reference = try terminal.Terminal.create(20, 4);
    defer reference.destroy();
    const input = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight";
    t.feed(input);
    reference.feed(input);
    _ = try capture(arena.allocator(), @enumFromInt(1), t);
    t.vt.scrollViewport(.{ .row = 1 });
    try t.select(0, 0, 2, 1);
    const viewport = t.vt.screens.active.pages.viewport;
    const selection = t.vt.screens.active.selection;
    for ([_]?usize{ 0, null, 2, 0 }) |offset| {
        const view = try captureView(arena.allocator(), @enumFromInt(1), t, offset);
        if (offset) |row| reference.vt.scrollViewport(.{ .row = row }) else reference.vt.scrollViewport(.bottom);
        try expectCanonical(@enumFromInt(1), reference, view.surface);
        try std.testing.expectEqualDeep(viewport, t.vt.screens.active.pages.viewport);
        try std.testing.expect(t.vt.screens.active.selection.?.eql(selection.?));
    }
}

test "canonical cache retries failed formatting and snapshot allocation" {
    var failing: std.testing.FailingAllocator = .init(std.testing.allocator, .{});
    const t = try terminal.Terminal.create(20, 4);
    defer t.destroy();
    t.surface_rows = .init(failing.allocator());
    try t.surface_rows.prepare(1, 20, 4);
    failing.fail_index = failing.alloc_index;
    t.feed("RETRY");
    var arena: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectError(error.WriteFailed, capture(arena.allocator(), @enumFromInt(1), t));
    try std.testing.expect(!t.surface_rows.rows[0].valid);
    failing.fail_index = std.math.maxInt(usize);
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
    var snapshot_failure: std.testing.FailingAllocator = .init(std.testing.allocator, .{ .fail_index = 1 });
    try std.testing.expectError(error.OutOfMemory, capture(snapshot_failure.allocator(), @enumFromInt(1), t));
    try expectCanonical(@enumFromInt(1), t, try capture(arena.allocator(), @enumFromInt(1), t));
}
