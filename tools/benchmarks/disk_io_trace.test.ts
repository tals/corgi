import { expect, test } from "bun:test";
import { fileCall } from "./disk_io_trace";

function call(line: string) {
  return fileCall(`1700000000.123456 ${line} <0.000021>`);
}

test("file calls retain epoch microseconds, durations and returned byte counts", () => {
  expect(call('write(5</project/file>, ""..., 8192) = 4096')).toEqual({
    ts: 1700000000123456,
    dur: 21,
    op: "write",
    kind: "write",
    path: "/project/file",
    result: 4096,
    lookup: false,
  });
  expect(call('openat(AT_FDCWD</project>, "file", O_WRONLY|O_TRUNC) = 5</project/file>')?.kind).toBe("change");
  expect(call("fsync(3</project/dir>) = 0")?.kind).toBe("sync");
});

test("relative destinations, empty-path stats and missing paths use the named directory or FD", () => {
  expect(call('renameat(5</one>, "temp", 6</two>, "final") = 0')?.path).toBe("/two/final");
  expect(call('statx(4</one/file>, "", AT_EMPTY_PATH, STATX_BASIC_STATS, {}) = 0')?.path).toBe("/one/file");
  expect(call('openat(AT_FDCWD</here>, "gone", O_RDONLY) = -1 ENOENT (No such file or directory)')).toMatchObject({
    path: "/here/gone",
    result: -1,
  });
});

test("terminal traffic, sockets, pipes and kernel files stay out of filesystem budgets", () => {
  for (const fd of ["/dev/pts/2<char 136:2>", "pipe:[123]", "UNIX-STREAM:[123->456]", "/proc/self/status"]) {
    expect(call(`read(4<${fd}>, ""..., 128) = 12`)).toBeNull();
  }
});
