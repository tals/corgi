//! Own link metadata alongside completed render cells. Page pointers cannot be
//! consulted later: synchronized output may already have changed/freed them.
const std = @import("std");
const vt = @import("ghostty-vt");
const a = @import("../os.zig").allocator;
/// `joined` continues the segment ending the row above as one link: across a
/// soft wrap, or for plain text, an application's line break. `path` marks a
/// file path found in plain text: its `uri` is the path as written, relative
/// or not, then `:line` or `:line:column` when the text gave them. It also
/// marks a pane or conversation reference, whose `uri` is its text.
pub const Link = struct { row: usize, start: usize, end: usize, uri: []const u8, id: u64, joined: bool = false, path: bool = false };
pub const Snapshot = struct {
    arena: std.heap.ArenaAllocator = .init(a),
    links: []const Link = &.{},
    pub fn deinit(s: *Snapshot) void {
        s.arena.deinit();
    }
    pub fn capture(s: *Snapshot, state: *const vt.RenderState) !void {
        var next: std.heap.ArenaAllocator = .init(a);
        errdefer next.deinit();
        const allocator = next.allocator();
        var links: std.ArrayList(Link) = .empty;
        const rows = state.row_data.items(.raw);
        for (state.row_data.items(.pin), state.row_data.items(.cells), 0..) |pin, cells, row| {
            var last_id: ?u16 = null;
            for (cells.items(.raw), 0..) |cell, col| {
                if (!cell.hyperlink or (cell.style_id != 0 and cells.items(.style)[col].flags.invisible)) {
                    last_id = null;
                    continue;
                }
                const page = pin.node.page();
                const actual = page.getRowAndCell(@intCast(col), pin.y).cell;
                const id = page.lookupHyperlink(actual) orelse {
                    last_id = null;
                    continue;
                };
                if (last_id == id) {
                    links.items[links.items.len - 1].end = col + 1;
                    continue;
                }
                const entry = page.hyperlink_set.get(page.memory, id);
                const uri = entry.uri.slice(page.memory);
                if (!safeUri(uri)) {
                    last_id = null;
                    continue;
                }
                var hash = std.hash.Wyhash.init(0);
                hash.update(uri);
                switch (entry.id) {
                    .explicit => |value| hash.update(value.slice(page.memory)),
                    .implicit => |value| hash.update(std.mem.asBytes(&value)),
                }
                const link_id = hash.final();
                // A wide character's spacer may end a row one cell early.
                const joined = col == 0 and links.items.len > 0 and above: {
                    const prev = links.items[links.items.len - 1];
                    break :above prev.id == link_id and prev.row + 1 == row and rows[prev.row].wrap and prev.end + 1 >= state.cols;
                };
                try links.append(allocator, .{ .row = row, .start = col, .end = col + 1, .uri = try allocator.dupe(u8, uri), .id = link_id, .joined = joined });
                last_id = id;
            }
        }
        try detectPlain(allocator, state, &links);
        std.mem.sort(Link, links.items, {}, struct {
            fn less(_: void, lhs: Link, rhs: Link) bool {
                return lhs.row < rhs.row or (lhs.row == rhs.row and lhs.start < rhs.start);
            }
        }.less);
        const owned = try links.toOwnedSlice(allocator);
        s.arena.deinit();
        s.arena = next;
        s.links = owned;
    }
};
fn safeUri(uri: []const u8) bool {
    if (uri.len == 0 or !std.unicode.utf8ValidateSlice(uri)) return false;
    for (uri) |byte| if (byte < 0x20 or byte == 0x7f) return false;
    return true;
}

// Map UTF-8 bytes back to actual cells. Explicit OSC 8 cells and concealed
// text are barriers: their targets must win.
fn detectPlain(allocator: std.mem.Allocator, state: *const vt.RenderState, links: *std.ArrayList(Link)) !void {
    if (!hasPlainPrefix(state)) return;
    var scratch: std.heap.ArenaAllocator = .init(a);
    defer scratch.deinit();
    const temporary = scratch.allocator();
    var text: std.ArrayList(u8) = .empty;
    var positions: std.ArrayList(Position) = .empty;
    var rows: std.ArrayList(Row) = .empty;
    var plain: Cells = .{};
    for (state.row_data.items(.raw), state.row_data.items(.cells), 0..) |row, cells, y| {
        const start = text.items.len;
        var indent: usize = 0;
        var leading = true;
        for (cells.items(.raw), 0..) |cell, x| {
            const hidden = cell.style_id != 0 and cells.items(.style)[x].flags.invisible;
            if (cell.wide == .spacer_tail or cell.wide == .spacer_head) {
                try plain.add(temporary, 0x80, hidden, text.items.len);
                continue;
            }
            const cp = cell.codepoint();
            if (leading and !cell.hyperlink and !hidden and (cp == 0 or cp == ' ')) indent += 1 else leading = false;
            var bytes: [4]u8 = undefined;
            const n = try std.unicode.utf8Encode(if (cell.hyperlink or hidden or cp == 0) ' ' else cp, &bytes);
            try plain.add(temporary, cp, hidden, text.items.len);
            const pos: Position = .{ .row = y, .col = x, .end = x + @as(usize, if (cell.wide == .wide) 2 else 1) };
            try text.appendSlice(temporary, bytes[0..n]);
            try positions.appendNTimes(temporary, pos, n);
            if (!cell.hyperlink and !hidden and cell.content_tag == .codepoint_grapheme) for (cells.items(.grapheme)[x]) |extra| {
                const count = try std.unicode.utf8Encode(extra, &bytes);
                try text.appendSlice(temporary, bytes[0..count]);
                try positions.appendNTimes(temporary, pos, count);
            };
        }
        const hanging = marker(text.items[start..], positions.items[start..], indent);
        try rows.append(temporary, .{ .start = start, .end = text.items.len, .indent = indent, .hanging = hanging });
        if (!row.wrap) {
            try text.append(temporary, '\n');
            try positions.append(temporary, .{ .row = y, .col = cells.len, .end = cells.len });
        }
    }
    const bytes = text.items;
    var references = try plain.references(temporary, state, positions.items);
    var candidate: std.ArrayList(u8) = .empty;
    var mapped: std.ArrayList(Position) = .empty;
    var i: usize = 0;
    while (i < bytes.len) {
        const prefix = webPrefix(bytes[i..]);
        if (prefix == 0) {
            while (references.len > 0 and references[0].start < i) references = references[1..];
            const ahead: ?Span = if (references.len > 0) references[0] else null;
            if (ahead != null and ahead.?.start == i) {
                const name = try std.mem.replaceOwned(u8, temporary, bytes[i..ahead.?.end], "\n", "");
                const on = if (ahead.?.machine.len > 0) " on " else "";
                const uri = try std.mem.concat(allocator, u8, &.{ if (ahead.?.listed) "pane " else "", name, on, ahead.?.machine });
                try append(allocator, links, positions.items[i..ahead.?.end], uri, i, true);
                i = ahead.?.end;
            } else if (imagePath(bytes, i)) |end| {
                const uri = try std.mem.concat(allocator, u8, &.{ "file://", bytes[i..end] });
                try append(allocator, links, positions.items[i..end], uri, i, false);
                i = end;
            } else if (sourcePath(bytes, i)) |found| {
                // A path takes characters that may lead into a reference, as in "│codex:01a2…".
                if (ahead != null and ahead.?.start < found.end) {
                    i = ahead.?.start;
                    continue;
                }
                const uri = try found.uri(allocator, bytes[i..found.path_end]);
                try append(allocator, links, positions.items[i..found.end], uri, i, true);
                i = found.end;
            } else i += 1;
            continue;
        }
        candidate.clearRetainingCapacity();
        mapped.clearRetainingCapacity();
        const first = rows.items[positions.items[i].row];
        var end = i;
        while (end < bytes.len) {
            if (urlByte(bytes[end]) and !closingQuote(bytes, end)) {
                try candidate.append(temporary, bytes[end]);
                try mapped.append(temporary, positions.items[end]);
                end += 1;
                continue;
            }
            const suffix = candidate.items[trimmed(candidate.items).len..];
            if (mapped.items.len > prefix and std.mem.indexOfAny(u8, suffix, ")]}") == null) {
                if (continuation(bytes, rows.items, mapped.items[mapped.items.len - 1], end, state.cols, first)) |next| {
                    end = next;
                    continue;
                }
            }
            break;
        }
        const uri_text = trimmed(candidate.items);
        if (uri_text.len > prefix and uri_text[prefix] != '/' and safeUri(uri_text))
            try append(allocator, links, mapped.items[0..uri_text.len], try allocator.dupe(u8, uri_text), i, false);
        i = end;
    }
}

const Position = struct { row: usize, col: usize, end: usize };
/// `indent` counts leading blank cells; explicit links and concealed text are
/// not blank. `hanging` is the column after a list marker, or 0.
const Row = struct { start: usize, end: usize, indent: usize, hanging: usize };
/// Adds the link over the cells of its bytes, one span per row it covers.
fn append(allocator: std.mem.Allocator, links: *std.ArrayList(Link), positions: []const Position, uri: []const u8, start: usize, path: bool) !void {
    var hash = std.hash.Wyhash.init(0);
    hash.update(uri);
    hash.update(std.mem.asBytes(&start));
    const id = hash.final();
    var at: usize = 0;
    while (at < positions.len) {
        const first = positions[at];
        const joined = at > 0;
        var last = first;
        at += 1;
        while (at < positions.len and positions[at].row == first.row) : (at += 1) last = positions[at];
        try links.append(allocator, .{ .row = first.row, .start = first.col, .end = last.end, .uri = uri, .id = id, .joined = joined, .path = path });
    }
}
const image_extensions = [_][]const u8{ ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".avif" };
/// The end of an absolute path to an image file starting at `start`, or null.
/// Its bytes need no escaping in a file:// URI.
fn imagePath(bytes: []const u8, start: usize) ?usize {
    if (bytes[start] != '/' or start + 1 >= bytes.len or bytes[start + 1] == '/') return null;
    if (start > 0 and std.mem.indexOfScalar(u8, " \n(['\"`<", bytes[start - 1]) == null) return null;
    var end = start;
    while (end < bytes.len and (std.ascii.isAlphanumeric(bytes[end]) or std.mem.indexOfScalar(u8, "/._-+@~=,", bytes[end]) != null)) : (end += 1) {}
    while (end > start and std.mem.indexOfScalar(u8, ".,", bytes[end - 1]) != null) end -= 1;
    for (image_extensions) |extension| {
        if (end - start > extension.len and std.ascii.endsWithIgnoreCase(bytes[start..end], extension)) return end;
    }
    return null;
}

/// `machine` is the word that follows a pane, as in "pane 12 on server".
/// A `listed` one is a later number of a list, as the 15 in "panes 12/15".
const Span = struct { start: usize, end: usize, machine: []const u8 = "", listed: bool = false };
/// The screen's cells as a byte each, a wide character's second one too, for
/// references. A viewer's rows don't say which of them wrap, so rows follow
/// each other without a break.
const Cells = struct {
    chars: std.ArrayList(u8) = .empty,
    /// Where each cell's text starts in the scan's.
    starts: std.ArrayList(usize) = .empty,

    fn add(c: *Cells, allocator: std.mem.Allocator, cp: u21, concealed: bool, start: usize) !void {
        try c.chars.append(allocator, if (concealed or cp == 0) ' ' else if (cp < 0x80) @intCast(cp) else 0x80);
        try c.starts.append(allocator, start);
    }
    /// The references outside explicit links, in the scan's text.
    fn references(c: Cells, allocator: std.mem.Allocator, state: *const vt.RenderState, positions: []const Position) ![]const Span {
        const chars = c.chars.items;
        var found: std.ArrayList(Span) = .empty;
        var parts: std.ArrayList(Span) = .empty;
        var i: usize = 0;
        while (i < chars.len) {
            parts.clearRetainingCapacity();
            if (reference(chars, i)) |end|
                try parts.append(allocator, .{ .start = i, .end = end })
            else
                try list(allocator, chars, state.cols, i, &parts);
            if (parts.items.len == 0) {
                i += 1;
                continue;
            }
            const last = parts.items[parts.items.len - 1].end;
            const machine = machineAfter(chars, i, last);
            next: for (parts.items) |part| {
                for (c.starts.items[part.start..part.end]) |at| {
                    const pos = positions[at];
                    if (state.row_data.items(.cells)[pos.row].items(.raw)[pos.col].hyperlink) continue :next;
                }
                try found.append(allocator, .{
                    .start = c.starts.items[part.start],
                    .end = c.starts.items[part.end - 1] + 1,
                    .machine = machine,
                    .listed = part.listed,
                });
            }
            i = last;
        }
        return found.items;
    }
};
const min_session = 20;
/// The end of "pane 12", "session 12" or "codex:01a28e03-…" starting at `start`, or null.
/// Whether it names a pane or a conversation is the viewer's to check.
fn reference(bytes: []const u8, start: usize) ?usize {
    if (start > 0 and joins(bytes[start - 1], if (start > 1) bytes[start - 2] else 0)) return null;
    var end = start;
    const noun: usize = for ([_][]const u8{ "pane ", "Pane ", "session ", "Session " }) |name| {
        if (std.mem.startsWith(u8, bytes[start..], name)) break name.len;
    } else 0;
    if (noun > 0) {
        end += noun;
        if (end >= bytes.len or bytes[end] == '0') return null;
        _ = number(bytes, &end) orelse return null;
    } else {
        while (end < bytes.len and (std.ascii.isLower(bytes[end]) or std.ascii.isDigit(bytes[end]))) : (end += 1) {}
        if (end == start or end >= bytes.len or bytes[end] != ':') return null;
        end += 1;
        const session = end;
        while (end < bytes.len and (std.ascii.isAlphanumeric(bytes[end]) or bytes[end] == '_' or bytes[end] == '-')) : (end += 1) {}
        if (end - session < min_session) return null;
    }
    if (end < bytes.len and joins(bytes[end], if (end + 1 < bytes.len) bytes[end + 1] else 0)) return null;
    return end;
}
/// The references in "panes 12/15, 18 and 20" starting at `start`: the word with
/// its first number, then each number alone. A list ends before a number that
/// doesn't stand alone.
fn list(allocator: std.mem.Allocator, bytes: []const u8, cols: usize, start: usize, parts: *std.ArrayList(Span)) !void {
    if (start > 0 and joins(bytes[start - 1], if (start > 1) bytes[start - 2] else 0)) return;
    var end = for ([_][]const u8{ "panes ", "Panes ", "sessions ", "Sessions " }) |name| {
        if (std.mem.startsWith(u8, bytes[start..], name)) break start + name.len;
    } else return;
    var from = start;
    var last = false;
    while (end < bytes.len and bytes[end] != '0') {
        _ = number(bytes, &end) orelse break;
        try parts.append(allocator, .{ .start = from, .end = end, .listed = from > start });
        from = separated(bytes, cols, end, &last) orelse break;
        end = from;
    }
    while (parts.items.len > 0) {
        end = parts.items[parts.items.len - 1].end;
        if (end >= bytes.len or !joins(bytes[end], if (end + 1 < bytes.len) bytes[end + 1] else 0)) return;
        _ = parts.pop();
    }
}
/// Where a list goes on past "/", ",", "and" or ", and" at `end`, up to the next
/// row, or null. "and" brings the `last` number, past which only "/" goes on.
fn separated(bytes: []const u8, cols: usize, end: usize, last: *bool) ?usize {
    if (end < bytes.len and bytes[end] == '/') return end + 1;
    if (last.*) return null;
    const comma = end < bytes.len and bytes[end] == ',';
    const at = end + @intFromBool(comma);
    var next = std.mem.indexOfNonePos(u8, bytes, at, " ") orelse return null;
    if (std.mem.startsWith(u8, bytes[next..], "and") and (comma or next > at)) {
        // A row's edge parts words as a blank does.
        const after = next + 3;
        next = std.mem.indexOfNonePos(u8, bytes, after, " ") orelse return null;
        if (next == after and after % cols != 0) return null;
        last.* = true;
    } else if (!comma) return null;
    return if (next / cols > (end - 1) / cols + 1) null else next;
}
/// Longer than any machine's name, so that one cut here matches none.
const max_machine = 64;
/// The word after "on" behind a pane's number, on the next row too, or "".
/// "on this machine" and the like name none.
fn machineAfter(bytes: []const u8, start: usize, end: usize) []const u8 {
    if (std.mem.indexOfScalar(u8, bytes[start..end], ' ') == null) return "";
    const on = std.mem.indexOfNonePos(u8, bytes, end, " ") orelse return "";
    if (on == end or !std.mem.startsWith(u8, bytes[on..], "on ")) return "";
    const from = std.mem.indexOfNonePos(u8, bytes, on + 2, " ") orelse return "";
    var to = from;
    while (to < bytes.len and (std.ascii.isAlphanumeric(bytes[to]) or std.mem.indexOfScalar(u8, "._-", bytes[to]) != null)) : (to += 1) {}
    const called = std.mem.trimEnd(u8, bytes[from..to], "._-");
    for ([_][]const u8{ "a", "an", "the", "this", "that", "my", "our", "your" }) |other| if (std.mem.eql(u8, called, other)) return "";
    return called[0..@min(called.len, max_machine)];
}
/// Whether `next`, with `far` on its other side, makes a reference part of a longer word.
fn joins(next: u8, far: u8) bool {
    return switch (next) {
        '_', '-', '/' => true,
        '.', ':' => std.ascii.isAlphanumeric(far),
        else => std.ascii.isAlphanumeric(next),
    };
}

const max_path = 1024;
/// A file path in plain text: `end` closes what is underlined, `path_end`
/// the path itself. Its line, range and column follow the path as `:12`,
/// `:12-20`, `:12:3`, `(12)`, `(12-20)`, `(12,3)` or `#L12` / `#L12-L20`,
/// or a quoted path as in Python's `", line 12`.
const Found = struct {
    end: usize,
    path_end: usize,
    line: ?u32 = null,
    end_line: ?u32 = null,
    column: ?u32 = null,
    end_column: ?u32 = null,
    fn uri(f: Found, allocator: std.mem.Allocator, path: []const u8) ![]const u8 {
        const line = f.line orelse return allocator.dupe(u8, path);
        if (f.column) |column| {
            if (f.end_line) |end_line| {
                if (f.end_column) |end_column| return std.fmt.allocPrint(allocator, "{s}:{d}:{d}-{d}:{d}", .{ path, line, column, end_line, end_column });
                return std.fmt.allocPrint(allocator, "{s}:{d}:{d}-L{d}", .{ path, line, column, end_line });
            }
            return std.fmt.allocPrint(allocator, "{s}:{d}:{d}", .{ path, line, column });
        }
        if (f.end_line) |end_line| return std.fmt.allocPrint(allocator, "{s}:{d}-{d}", .{ path, line, end_line });
        return std.fmt.allocPrint(allocator, "{s}:{d}", .{ path, line });
    }
};
fn pathByte(byte: u8) bool {
    return std.ascii.isAlphanumeric(byte) or byte >= 0x80 or std.mem.indexOfScalar(u8, "/._-+@~", byte) != null;
}
/// A path that can name a file: with a directory, an extension or a line,
/// or a dotfile. Whether it does is the viewer's to check.
fn sourcePath(bytes: []const u8, start: usize) ?Found {
    if (!pathByte(bytes[start])) return null;
    if (start > 0 and std.mem.indexOfScalar(u8, " \t\n([{<'\"`=:,|", bytes[start - 1]) == null) return null;
    var end = start;
    while (end < bytes.len and pathByte(bytes[end])) : (end += 1) if (end - start >= max_path) return null;
    // A sentence's period isn't the path's.
    while (end > start and bytes[end - 1] == '.') end -= 1;
    const path = bytes[start..end];
    if (path.len < 2 or std.mem.startsWith(u8, path, "//")) return null;
    var letter = false;
    for (path) |byte| letter = letter or std.ascii.isAlphabetic(byte) or byte >= 0x80;
    if (!letter) return null;
    var found: Found = .{ .end = end, .path_end = end };
    lineSuffix(bytes, start, &found);
    const name = path[if (std.mem.lastIndexOfScalar(u8, path, '/')) |slash| slash + 1 else 0..];
    if (name.len == 0) return null;
    const directory = std.mem.indexOfScalar(u8, path, '/') != null;
    const dotfile = name[0] == '.' and name.len > 1 and std.mem.indexOfScalar(u8, name[1..], '.') == null;
    return if (directory or dotfile or found.line != null or hasExtension(name)) found else null;
}
/// Whether `name` ends in a dot and a short extension with a letter in it.
fn hasExtension(name: []const u8) bool {
    const dot = std.mem.lastIndexOfScalar(u8, name, '.') orelse return false;
    const ext = name[dot + 1 ..];
    if (dot == 0 or ext.len == 0 or ext.len > 16) return false;
    var letter = false;
    for (ext) |byte| {
        if (!std.ascii.isAlphanumeric(byte) and byte != '_') return false;
        letter = letter or std.ascii.isAlphabetic(byte);
    }
    return letter;
}
/// A positive number of at most 9 digits at `at.*`, which moves past it.
fn number(bytes: []const u8, at: *usize) ?u32 {
    const from = at.*;
    var value: u32 = 0;
    while (at.* < bytes.len and std.ascii.isDigit(bytes[at.*]) and at.* - from < 9) : (at.* += 1) value = value * 10 + (bytes[at.*] - '0');
    return if (at.* > from and value > 0) value else null;
}
fn lineSuffix(bytes: []const u8, start: usize, found: *Found) void {
    var at = found.path_end;
    if (at >= bytes.len) return;
    switch (bytes[at]) {
        ':' => {
            at += 1;
            const line = number(bytes, &at) orelse return;
            found.line = line;
            found.end = at;
            if (at < bytes.len and bytes[at] == ':') {
                var after = at + 1;
                if (number(bytes, &after)) |column| {
                    found.column = column;
                    found.end = after;
                    if (after < bytes.len and bytes[after] == '-') {
                        var range = after + 1;
                        if (number(bytes, &range)) |second| {
                            if (range < bytes.len and bytes[range] == ':') {
                                var end_col_at = range + 1;
                                if (number(bytes, &end_col_at)) |end_column| if (second > line or (second == line and end_column >= column)) {
                                    if (second > line) {
                                        found.end_line = second;
                                        found.end_column = end_column;
                                    }
                                    found.end = end_col_at;
                                };
                            } else if (second >= column) {
                                found.end = range;
                            }
                        }
                    }
                }
            } else if (at < bytes.len and bytes[at] == '-') {
                var after = at + 1;
                if (after < bytes.len and bytes[after] == 'L') after += 1;
                if (number(bytes, &after)) |end_line| if (end_line >= line) {
                    if (end_line > line) found.end_line = end_line;
                    found.end = after;
                };
            }
        },
        '(' => {
            at += 1;
            const line = number(bytes, &at) orelse return;
            var end_line: ?u32 = null;
            var column: ?u32 = null;
            var end_column: ?u32 = null;
            if (at < bytes.len and bytes[at] == ',') {
                at += 1;
                if (at < bytes.len and bytes[at] == ' ') at += 1;
                column = number(bytes, &at) orelse return;
                if (at < bytes.len and bytes[at] == '-') {
                    at += 1;
                    const second = number(bytes, &at) orelse return;
                    if (at < bytes.len and bytes[at] == ',') {
                        at += 1;
                        if (at < bytes.len and bytes[at] == ' ') at += 1;
                        const end_col = number(bytes, &at) orelse return;
                        if (second < line or (second == line and end_col < column.?)) return;
                        if (second > line) {
                            end_line = second;
                            end_column = end_col;
                        }
                    } else if (second < column.?) return;
                }
            } else if (at < bytes.len and bytes[at] == '-') {
                at += 1;
                const second = number(bytes, &at) orelse return;
                if (second < line) return;
                if (second > line) end_line = second;
            }
            if (at >= bytes.len or bytes[at] != ')') return;
            found.line = line;
            found.end_line = end_line;
            found.column = column;
            found.end_column = end_column;
            found.end = at + 1;
        },
        '#' => {
            if (at + 1 >= bytes.len or bytes[at + 1] != 'L') return;
            at += 2;
            const line = number(bytes, &at) orelse return;
            found.line = line;
            found.end = at;
            if (at < bytes.len and (bytes[at] == 'C' or bytes[at] == ':')) {
                var after = at + 1;
                if (number(bytes, &after)) |column| {
                    found.column = column;
                    found.end = after;
                    at = after;
                }
            }
            if (at < bytes.len and bytes[at] == '-') {
                var after = at + 1;
                if (after < bytes.len and bytes[after] == 'L') {
                    after += 1;
                    if (number(bytes, &after)) |end_line| if (end_line >= line) {
                        var end_col: ?u32 = null;
                        if (after < bytes.len and (bytes[after] == 'C' or bytes[after] == ':')) {
                            var col_at = after + 1;
                            if (number(bytes, &col_at)) |c| {
                                end_col = c;
                                after = col_at;
                            }
                        }
                        if (end_line > line) {
                            found.end_line = end_line;
                            found.end_column = end_col;
                        }
                        found.end = after;
                    };
                } else if (found.column) |column| {
                    const explicit_col = after < bytes.len and bytes[after] == 'C';
                    if (explicit_col) after += 1;
                    if (number(bytes, &after)) |second| {
                        if (!explicit_col and after < bytes.len and (bytes[after] == 'C' or bytes[after] == ':')) {
                            var col_at = after + 1;
                            if (number(bytes, &col_at)) |end_col| if (second > line or (second == line and end_col >= column)) {
                                if (second > line) {
                                    found.end_line = second;
                                    found.end_column = end_col;
                                }
                                found.end = col_at;
                            };
                        } else if (second >= column) {
                            found.end = after;
                        }
                    }
                } else if (number(bytes, &after)) |end_line| if (end_line >= line) {
                    if (end_line > line) found.end_line = end_line;
                    found.end = after;
                };
            }
        },
        '"' => {
            // The path alone stays underlined; its line comes after the quote.
            const python = "\", line ";
            if (start == 0 or bytes[start - 1] != '"' or !std.mem.startsWith(u8, bytes[at..], python)) return;
            at += python.len;
            found.line = number(bytes, &at) orelse return;
        },
        else => {},
    }
}

// Avoid the byte-to-cell map when there cannot be a URL, file path or reference.
// Graphemes take the full path; this only rules out single-codepoint screens.
fn hasPlainPrefix(state: *const vt.RenderState) bool {
    const python = "\", line ";
    var http: usize = 0;
    var quoted: usize = 0;
    var previous: u21 = 0;
    var before: u21 = 0;
    for (state.row_data.items(.raw), state.row_data.items(.cells)) |row, cells| {
        for (cells.items(.raw)) |cell| {
            if (cell.wide == .spacer_tail or cell.wide == .spacer_head) continue;
            if (cell.content_tag == .codepoint_grapheme) return true;
            const cp = cell.codepoint();
            if (cp == '/') return true;
            // A file name's extension or a dotfile, as in "package.json", "résumé.txt" or ".env".
            if (cp == '.') return true;
            // A line after a name, as in "Makefile:42", "Makefile(42)" or "Makefile#L42".
            if (cp < 0x80 and std.ascii.isDigit(@intCast(cp)) and
                (((previous == ':' or previous == '(') and pathCodepoint(before)) or (previous == 'L' and before == '#'))) return true;
            // A pane or a conversation, as in "pane 12", "sessions 12" or "codex:01a28e03-…".
            if ((before == 'e' or before == 'n' or before == 's') and (previous == ' ' or previous == 0) and cp < 0x80 and std.ascii.isDigit(@intCast(cp))) return true;
            if (previous == ':' and wordCodepoint(before) and wordCodepoint(cp)) return true;
            before = previous;
            previous = cp;
            http = if (cp == "http"[http]) http + 1 else if (cp == 'h') 1 else 0;
            if (http == 4) return true;
            quoted = if (cp == python[quoted]) quoted + 1 else if (cp == '"') 1 else 0;
            if (quoted == python.len) return true;
        }
        // A reference may go on in the next row either way.
        if (!row.wrap) {
            http = 0;
            quoted = 0;
        }
    }
    return false;
}
fn pathCodepoint(cp: u21) bool {
    return cp >= 0x80 or (cp > 0 and pathByte(@intCast(cp)));
}

fn wordCodepoint(cp: u21) bool {
    return cp < 0x80 and std.ascii.isAlphanumeric(@intCast(cp));
}

fn webPrefix(bytes: []const u8) usize {
    return if (std.mem.startsWith(u8, bytes, "https://")) 8 else if (std.mem.startsWith(u8, bytes, "http://")) 7 else 0;
}

fn urlByte(byte: u8) bool {
    return byte > 0x20 and byte != 0x7f and std.mem.indexOfScalar(u8, "<>\"`", byte) == null;
}

// An apostrophe stays inside a word ("it's") but a quote before punctuation
// ends the URL, as in "['https://a/x','https://b/y']". One that ends its row
// may be split from its word by a wrap; trimming drops it if nothing joins.
fn closingQuote(bytes: []const u8, at: usize) bool {
    if (bytes[at] != '\'') return false;
    var next = at + 1;
    while (next < bytes.len and bytes[next] == ' ') : (next += 1) {}
    return next < bytes.len and bytes[next] != '\n' and !std.ascii.isAlphanumeric(bytes[at + 1]);
}

// Applications also wrap with CRLF or cursor moves. Require a row filled to
// within a small right margin and a continuation indented like the first row
// or its list marker's text. The continuation is one token, or one that
// visibly ends the URL before more text, as in "…%20end) to review.". An
// image path or a capitalized word keeps its own line.
fn continuation(bytes: []const u8, rows: []const Row, last: Position, after: usize, cols: usize, first: Row) ?usize {
    if (last.end + right_margin < cols or last.row + 1 >= rows.len) return null;
    const rest = rows[last.row].end;
    for (bytes[@min(after, rest)..rest]) |byte| if (byte != ' ') return null;
    const row = rows[last.row + 1];
    if (row.indent == 0 or (row.indent != first.indent and row.indent != first.hanging)) return null;
    const start = row.start + row.indent;
    if (start == row.end or !urlByte(bytes[start]) or webPrefix(bytes[start..row.end]) != 0 or imagePath(bytes, start) != null) return null;
    var end = start;
    while (end < row.end and urlByte(bytes[end])) : (end += 1) {}
    for (bytes[end..row.end]) |byte| if (byte != ' ') return if (tail(bytes[start..end])) start else null;
    return if (word(trimmed(bytes[start..end]))) null else start;
}

// A capitalized word such as "Done" or "Thanks" reads as its own line.
fn word(piece: []const u8) bool {
    if (piece.len < 2 or !std.ascii.isUpper(piece[0])) return false;
    for (piece[1..]) |byte| if (!std.ascii.isLower(byte)) return false;
    return true;
}

const right_margin = 2;

fn tail(piece: []const u8) bool {
    const kept = trimmed(piece);
    if (kept.len == piece.len) return false;
    for (kept) |byte| if (!std.ascii.isAlphabetic(byte)) return true;
    return false;
}

// The column after a short marker that opens a row, as in "⏺ ", "- " or "1. ".
fn marker(text: []const u8, positions: []const Position, indent: usize) usize {
    var end = indent;
    while (end < text.len and text[end] != ' ') : (end += 1) if (std.ascii.isAlphabetic(text[end])) return 0;
    if (end == indent or end == text.len or positions[end].col - positions[indent].col > 3) return 0;
    while (end < text.len and text[end] == ' ') : (end += 1) {}
    return if (end < text.len) positions[end].col else 0;
}

fn trimmed(bytes: []const u8) []const u8 {
    const pairs = "()[]{}";
    var open: [3]usize = @splat(0);
    var close: [3]usize = @splat(0);
    for (bytes) |byte| if (std.mem.indexOfScalar(u8, pairs, byte)) |at| {
        if (at % 2 == 0) open[at / 2] += 1 else close[at / 2] += 1;
    };
    var end = bytes.len;
    while (end > 0) {
        const last = bytes[end - 1];
        if (std.mem.indexOfScalar(u8, ".,;:!?\'", last) != null) {
            end -= 1;
            continue;
        }
        // Only closers are trimmed, so the openers counted stay before `end`.
        if (std.mem.indexOfScalar(u8, pairs, last)) |at| if (at % 2 == 1 and close[at / 2] > open[at / 2]) {
            close[at / 2] -= 1;
            end -= 1;
            continue;
        };
        break;
    }
    return bytes[0..end];
}
