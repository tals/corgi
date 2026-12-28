import { Model } from "../providers/model";
import { add, max } from "./tokens";
export class View {
  used = 0n;
  window = 0n;
  compacts_at = 0n;
  at = 0;
  constructor(v: Partial<View> = {}) {
    Object.assign(this, v);
  }
  pressure() {
    if (!this.at || !this.window) return null;
    const limit = this.compacts_at > 0n && this.compacts_at < this.window ? this.compacts_at : this.window;
    return Number(this.used) / Number(limit);
  }
  band() {
    const p = this.pressure();
    return p === null ? null : p < 0.7 ? "calm" : p < 0.85 ? "near" : "high";
  }
  percent() {
    if (!this.window) return 0n;
    const mul = this.used * 100n;
    return add(mul > max ? max : mul, this.window / 2n) / this.window;
  }
}
export class Points {
  entries: Array<{ model: string; tokens: bigint; at: number }> = [];
  next = 0;
  learn(model: string, tokens: bigint, at: number) {
    if (!model || !tokens || !at) return;
    const old = this.entries.find(e => e.model === model);
    if (old) {
      // The usage worker can publish the same boundary on every poll.
      if (at <= old.at) return;
      old.tokens = tokens;
      old.at = at;
      return;
    }
    if (this.entries.length < 8) this.entries.push({ model, tokens, at });
    else {
      this.entries[this.next] = { model, tokens, at };
      this.next = (this.next + 1) % 8;
    }
  }
  get(model: string) {
    return this.entries.find(e => e.model === model)?.tokens ?? 0n;
  }
}
export class Reading {
  used = 0n;
  window = 0n;
  at = 0;
  model = new Model();
  auto_compaction = 0n;
  auto_compaction_at = 0;
  in_turn = false;
  view(points: Points) {
    return new View({
      used: this.used,
      window: this.window,
      at: this.at,
      compacts_at: this.auto_compaction || points.get(this.model.id.text()),
    });
  }
}
