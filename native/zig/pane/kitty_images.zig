//! Keep the source of a Kitty image alongside Ghostty's placement metadata.
//! Queries still go through Ghostty's complete load-and-discard path.
const std = @import("std");
const ghost = @import("ghostty-vt");
const kg = ghost.kitty.graphics;
const a = @import("../os.zig").allocator;

const Source = struct {
    id: u32,
    format: u8,
    bytes: []const u8,
};

pub const Handler = struct {
    inner: ghost.TerminalStream.Handler,
    // Transmission stamps are unique across both screens, even on ID reuse.
    sources: std.array_hash_map.Auto(u64, Source) = .empty,

    pub fn deinit(self: *Handler) void {
        for (self.sources.values()) |source| a.free(source.bytes);
        self.sources.deinit(a);
        self.inner.deinit();
    }

    pub fn vt(self: *Handler, comptime tag: ghost.StreamAction.Tag, value: ghost.StreamAction.Value(tag)) void {
        if (tag != .apc_end or !value.terminated or self.inner.apc_handler.state != .kitty)
            return self.inner.vt(tag, value);

        var packet = self.inner.apc_handler.end() orelse return;
        defer packet.deinit(a);
        const response = self.execute(&packet.kitty) orelse return;
        const write = self.inner.effects.write_pty orelse return;
        var buf: [1024]u8 = undefined;
        var writer: std.Io.Writer = .fixed(&buf);
        response.encode(&writer) catch return;
        if (writer.buffered().len > 0) write(&self.inner, writer.buffered());
    }

    fn execute(self: *Handler, cmd: *kg.Command) ?kg.Response {
        const term = self.inner.terminal;
        const storage = &term.screens.active.kitty_images;
        const t = switch (cmd.control) {
            .transmit => |*t| t,
            .transmit_and_display => |*t| &t.transmission,
            // Like Ghostty, a direct chunk continues the original upload
            // even when the sender repeats a different transmission action.
            .transmit_animation_frame => |*f| if (storage.loading != null and storage.loading.?.frame == null and f.transmission.medium == .direct)
                &f.transmission
            else
                return term.kittyGraphics(term.io(), a, cmd),
            else => return term.kittyGraphics(term.io(), a, cmd),
        };
        if (t.more_chunks or (t.image_id != 0 and t.image_number != 0))
            return term.kittyGraphics(term.io(), a, cmd);
        if (storage.loading) |load| {
            if (load.frame != null and t.medium == .direct) return term.kittyGraphics(term.io(), a, cmd);
        }

        // Ask Ghostty to assemble even the last chunk without completing it.
        // This keeps its file access checks, ID assignment and reply semantics.
        t.more_chunks = true;
        if (term.kittyGraphics(term.io(), a, cmd)) |err| return err;
        const load = storage.loading orelse return null;
        storage.loading = null;
        defer load.destroy(a);
        var response = load.response;
        self.store(load) catch |err| {
            if (load.quiet == .failures) return null;
            response.message = switch (err) {
                error.OutOfMemory => "ENOMEM: out of memory",
                else => "EINVAL: invalid image data",
            };
            return response;
        };

        response.id = load.image.id;
        if (load.display) |display| {
            var place: kg.Command = .{ .control = .{ .display = display }, .quiet = load.quiet };
            if (display.image_number == 0) place.control.display.image_id = response.id;
            const result = term.kittyGraphics(term.io(), a, &place);
            return if (load.image.metadata.implicit_id) null else result;
        }
        return if (load.image.metadata.implicit_id or load.quiet != .no) null else response;
    }

    fn store(self: *Handler, load: *kg.LoadingImage) !void {
        const term = self.inner.terminal;
        const screen = term.screens.active;
        const storage = &screen.kitty_images;
        var img = load.image;
        const bytes = load.data.items;
        if (bytes.len == 0 or bytes.len > storage.total_limit) return error.InvalidData;
        const zlib = img.compression == .zlib_deflate;
        const format: u8 = switch (img.format) {
            .rgb => 24,
            .rgba => 32,
            .png => 100,
            else => return error.InvalidData,
        };
        if (img.format == .png) {
            const size = try pngSize(bytes, zlib);
            img.width = size.width;
            img.height = size.height;
            img.format = .rgba;
        }
        if (img.width == 0 or img.height == 0 or img.width > 10000 or img.height > 10000) return error.InvalidData;
        const size: usize = img.width * img.height * @as(usize, if (img.format == .rgb) 3 else 4);
        if (!zlib and format != 100 and size != bytes.len) return error.InvalidData;

        // These reservations are never completed. Charge the larger of the
        // source and the decoded image so neither can bypass the screen limit.
        img.compression = .none;
        img.data = .{ .pending = @max(size, bytes.len) };
        try self.sources.ensureUnusedCapacity(a, 1);
        const owned = try load.data.toOwnedSlice(a);
        errdefer a.free(owned);
        const ticket = try storage.addPendingImage(term.io(), a, screen, img);
        // Old viewers only accept 24 and 32. Never label compressed data as
        // raw pixels, even when the lengths happen to match.
        self.sources.putAssumeCapacity(ticket.transmission, .{
            .id = ticket.id,
            .format = if (zlib) format | 0x80 else format,
            .bytes = owned,
        });
        self.prune();
    }

    /// Ghostty owns lifetime, including eviction and screen resets. A removal
    /// is the only way the number of sources can exceed the live image count.
    pub fn prune(self: *Handler) void {
        if (self.sources.count() == 0) return;
        const screens = &self.inner.terminal.screens;
        var count: usize = 0;
        var it = screens.all.iterator();
        while (it.next()) |entry| count += entry.value.*.kitty_images.images.count();
        if (count == self.sources.count()) return;

        var i = self.sources.count();
        while (i > 0) {
            i -= 1;
            const source = self.sources.values()[i];
            var live = screens.all.iterator();
            while (live.next()) |entry| {
                const image = entry.value.*.kitty_images.imageById(source.id) orelse continue;
                if (image.transmission == self.sources.keys()[i]) break;
            } else {
                a.free(source.bytes);
                self.sources.swapRemoveAt(i);
            }
        }
    }
};

const Size = struct { width: u32, height: u32 };

/// o=z can wrap a PNG. Only its IHDR is needed to place it.
fn pngSize(bytes: []const u8, zlib: bool) !Size {
    var header: [33]u8 = undefined;
    if (zlib) {
        var source: std.Io.Reader = .fixed(bytes);
        var inflate = std.compress.flate.Decompress.init(&source, .zlib, &.{});
        var out: std.Io.Writer = .fixed(&header);
        try inflate.reader.streamExact(&out, header.len);
    } else {
        if (bytes.len < header.len or !hasImageData(bytes[header.len..])) return error.InvalidData;
        header = bytes[0..header.len].*;
    }
    if (!std.mem.startsWith(u8, &header, "\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR") or
        std.hash.Crc32.hash(header[12..29]) != std.mem.readInt(u32, header[29..33], .big))
        return error.InvalidData;
    return .{ .width = std.mem.readInt(u32, header[16..20], .big), .height = std.mem.readInt(u32, header[20..24], .big) };
}

/// Reject incomplete chunks without expanding the compressed pixels.
fn hasImageData(chunks: []const u8) bool {
    var rest = chunks;
    var data = false;
    while (rest.len >= 12) {
        const n: usize = std.mem.readInt(u32, rest[0..4], .big);
        if (n > rest.len - 12) return false;
        const kind = rest[4..8];
        if (std.mem.eql(u8, kind, "IEND")) return data and n == 0 and rest.len == 12;
        if (std.mem.eql(u8, kind, "IDAT") and n > 0) data = true;
        rest = rest[n + 12 ..];
    }
    return false;
}

pub fn decodePng(alloc: std.mem.Allocator, data: []const u8) ghost.sys.DecodeError!ghost.sys.Image {
    const decoded = @import("wuffs").png.decode(alloc, data) catch |err| return switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        else => error.InvalidData,
    };
    return .{ .width = decoded.width, .height = decoded.height, .data = decoded.data };
}

/// Only the viewer needs pixels, for cuts between cell boundaries.
pub fn decode(bytes: []const u8, format: u8, zlib: bool, width: u32, height: u32, out: []u8) !void {
    const limit = 10_000_000;
    if (width == 0 or height == 0 or width > 10000 or height > 10000 or out.len > limit) return error.InvalidData;
    const inflated = if (zlib) try @import("wuffs").zlib.decode(a, bytes, limit, null) else null;
    defer if (inflated) |data| a.free(data);
    const source = inflated orelse bytes;
    if (format != 100) {
        if (source.len != out.len) return error.InvalidData;
        @memcpy(out, source);
        return;
    }
    const size = try pngSize(source, false);
    if (width != size.width or height != size.height or width * height * 4 != out.len) return error.InvalidData;
    const image = try decodePng(a, source);
    defer a.free(image.data);
    if (image.width != width or image.height != height or image.data.len != out.len) return error.InvalidData;
    @memcpy(out, image.data);
}
