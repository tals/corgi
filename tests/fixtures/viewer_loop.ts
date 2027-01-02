/** The real viewer, noting when it composes a frame, sleeps and takes in news.
 * Usage: viewer_loop.ts SOCKET LOG */
import { appendFileSync } from "node:fs";
import { attachLocal } from "../../src/client";
import { Controller } from "../../src/controller";
import { Stream } from "../../src/machine_stream";
import { Wake } from "../../src/wake";

const [, , socket, log] = process.argv;
const note = (what: string) => appendFileSync(log, `${what} ${performance.now()}\n`);
const { compose } = Controller.prototype,
  { wait } = Wake.prototype,
  { take } = Stream.prototype;
Controller.prototype.compose = function (...args) {
  note("compose");
  return compose.apply(this, args);
};
Wake.prototype.wait = function (ms) {
  note("wait");
  return wait.call(this, ms);
};
Stream.prototype.take = function () {
  const taken = take.call(this);
  if (taken?.news) note("news");
  return taken;
};
await attachLocal(socket);
