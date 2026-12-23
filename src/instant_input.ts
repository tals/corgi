import type { View, Surface, InputReceipt } from "./pane/surface";
import type { Provider } from "./providers";
import * as composer from "./instant_composer";
import { Echo } from "./instant_echo";
import { Receipts } from "./instant_receipts";
import * as style from "./instant_style";
import * as telemetry from "./telemetry";

export type Target = Provider | "terminal";

export const timeout_ms = 750;
export const flight_timeout_ms = 30_000;
interface Pending {
  draft: composer.Draft;
  expires: number;
  sequence: number;
  uncertain: boolean;
  delivered: boolean;
}
interface LoggedInput {
  data: string;
  sequence: number;
  expires: number;
  delivered: boolean;
}
type Stop = "input" | "mismatch" | "timeout";
type Status = Stop | "ready" | "predicting" | "layout" | "hidden" | "completion" | "unseeded";

/** A bounded draft journal, projected into a private Ghostty surface. Hiding the
 * projection never discards the journal, and confirmation never replays input. */
export class Prediction {
  sequence = 0;
  private receipts = new Receipts();
  private dim = false;
  private context = "";
  private provider: Target | null = null;
  private view: View | null = null;
  private base: composer.Draft | null = null;
  private base_top = -1;
  private pending: Pending[] = [];
  private past: composer.Draft[] = [];
  private remembered: string[] = [];
  private log: LoggedInput[] = [];
  private confirmed_seq = 0;
  private reset_at = 0;
  private reset_size = "";
  private pre_reset: composer.Draft | null = null;
  private pre_reset_seq = 0;
  private pre_reset_top = -1;
  private probe: composer.Draft | null = null;
  private placeholder = false;
  private base_expires = 0;
  private lagging = false;
  private completion = false;
  private submitted: {
    sequence: number;
    expires: number;
    continued: boolean;
    queued: LoggedInput[];
    delivered: boolean;
  } | null = null;
  private cancelled: { sequence: number; expires: number; had_text: boolean; delivered: boolean } | null = null;
  private stopped: Stop | null = null;
  private ready = false;
  private status: Status = "unseeded";
  private shape: composer.Composer | null = null;
  private output: Surface | null = null;
  private composer_seen = false;
  private echo = new Echo(() => this.budget());

  constructor(private readonly budget: () => number = () => timeout_ms) {}

  configure(provider: Target | null, context = "", dim = false): void {
    if (dim !== this.dim) {
      this.dim = dim;
      this.echo.shade(dim);
      this.refresh(performance.now());
    }
    if (provider === this.provider && context === this.context) return;
    // Identity can arrive after an idle screen. Discard old speculation,
    // then inspect the last authoritative surface with the new provider.
    const view = this.view;
    this.clearHistory();
    this.reset();
    this.reset_at = 0;
    this.reset_size = "";
    this.pre_reset = null;
    this.pre_reset_seq = 0;
    this.pre_reset_top = -1;
    this.view = null;
    this.provider = provider;
    this.composer_seen = false;
    this.echo = new Echo(() => this.budget());
    this.echo.shade(dim);
    this.context = context;
    if (view) this.receive(view);
  }
  reset(): void {
    const latest = this.pending.at(-1)?.draft ?? this.base;
    if (latest) {
      this.remember(latest.text);
      for (const draft of this.past) this.remember(draft.text);
      this.pre_reset = latest;
      this.pre_reset_seq = this.sequence;
      this.pre_reset_top = this.base_top;
      this.log = [];
    }
    this.reset_at = this.sequence;
    this.reset_size = this.view ? `${this.view.surface.cols}x${this.view.surface.rows}` : "";
    this.probe = null;
    this.placeholder = false;
    this.echo.reset(this.sequence);
    this.base = null;
    this.base_top = -1;
    this.pending = [];
    this.past = [];
    this.base_expires = 0;
    this.lagging = false;
    this.completion = false;
    this.submitted = null;
    this.cancelled = null;
    this.stopped = null;
    this.output = null;
    this.ready = false;
  }
  delivered(through: number, receipt: InputReceipt, now = performance.now()): void {
    this.receipts.delivered(through, receipt);
    this.markDelivered(through, now);
    // Generic echo uses the daemon's settling heuristic. A recognized editor
    // can draw later than that timer, so only its pixels confirm draft progress.
    if (!this.composer_seen) {
      this.echo.delivered(through, now);
      if (this.view)
        this.echo.receive(this.view, now, this.receipts.through, this.receipts.delivered_through, this.receipts.active);
    }
  }
  receive(view: View, now = performance.now()): void {
    this.surface(now);
    const prevThrough = this.receipts.through;
    this.receipts.receive(view.input_ack);
    const ackProgress = this.receipts.through > prevThrough;
    const changed =
      !this.view ||
      view.stamp.revision !== this.view.stamp.revision ||
      view.stamp.identity !== this.view.stamp.identity;
    if (this.view && this.view.stamp.identity !== view.stamp.identity) {
      this.clearHistory();
      this.reset();
      this.reset_at = 0;
      this.reset_size = "";
      this.pre_reset = null;
      this.pre_reset_seq = 0;
      this.pre_reset_top = -1;
    }
    this.view = view;
    this.shape =
      this.provider && this.provider !== "terminal" && view.stamp.offset === null
        ? composer.inspect(view.surface, this.provider)
        : null;
    if (this.shape) {
      this.composer_seen = true;
      this.echo.reset(this.sequence);
    }
    if (this.provider && !this.composer_seen) {
      this.echo.receive(view, now, this.receipts.through, this.receipts.delivered_through, this.receipts.active);
      return;
    }
    if (view.stamp.offset !== null) {
      this.reset();
      return;
    }
    if (!this.shape) {
      this.output = null;
      this.report("hidden");
      return;
    }
    this.lagging = false;
    if (this.cancelled) {
      if (!composer.matches(this.shape, { text: "", cursor: 0 })) this.cancelled.had_text = true;
      const matches = [this.base, ...this.pending.map(p => p.draft)].some(
        draft => draft && composer.matches(this.shape!, draft),
      );
      const passedBarrier =
        this.receipts.through >= this.cancelled.sequence ||
        (this.cancelled.had_text && this.receipts.delivered_through >= this.cancelled.sequence);
      if (now < this.cancelled.expires && (!matches || !passedBarrier)) {
        this.output = null;
        this.report("input");
        return;
      }
      this.cancelled = null;
      if (!matches) {
        this.tryRecover(now, true);
        this.refresh(now);
        return;
      }
    }
    // A cleared box after a Return typed from an empty one looks like the
    // start; an acknowledged Return (or a non-empty confirmed box clearing after
    // delivery) says it's the end.
    const emptyBox = composer.matches(this.shape, { text: "", cursor: 0 });
    const submitCleared =
      this.submitted !== null &&
      emptyBox &&
      (this.receipts.through >= this.submitted.sequence ||
        (this.base !== null &&
          this.base.text !== "" &&
          (!this.receipts.active || this.receipts.delivered_through >= this.submitted.sequence) &&
          (this.pending.length === 0 || this.shape.top !== this.base_top)));
    if (submitCleared) {
      this.finishSubmit(now);
    } else if (this.base) {
      const candidates = [this.base, ...this.pending.map(p => p.draft)];
      const matches = candidates.flatMap((draft, i) => (composer.matches(this.shape!, draft) ? [i] : []));
      if (matches.length) {
        // Ambiguous pixels only confirm the common prefix. A delivery receipt
        // is not evidence that the app has processed or rendered those keys.
        let index = matches[0];
        if (this.expired(now) && matches.every(i => same(candidates[i], candidates[matches.at(-1)!])))
          index = matches.at(-1)!;
        // A settled uncertain no-op (e.g. boundary arrow) can advance once its
        // daemon settling receipt arrives and pixels still match identically.
        if (this.receipts.active) {
          for (const m of matches) {
            if (m <= index) continue;
            if (
              m === index + 1 &&
              same(candidates[m], candidates[index]) &&
              this.pending[m - 1].uncertain &&
              this.receipts.through >= this.pending[m - 1].sequence
            ) {
              index = m;
            } else break;
          }
        }
        if (index > 0) {
          this.past.push(this.base, ...this.pending.slice(0, index - 1).map(p => p.draft));
          this.past = this.past.slice(-128);
          this.remember(this.base.text);
          const confirmed = this.pending[index - 1];
          this.base = confirmed.draft;
          this.base_top = this.shape.top;
          this.base_expires = Math.min(confirmed.expires, now + this.budget());
          this.confirmed_seq = Math.max(this.confirmed_seq, confirmed.sequence);
          this.log = this.log.filter(e => e.sequence > this.confirmed_seq);
          this.pending.splice(0, index);
          // Confirmed forward progress proves the link is draining our queue;
          // refresh remaining deadlines so catch-up doesn't step-flicker after a spike.
          const fresh = now + this.budget();
          for (const entry of this.pending) if (entry.expires < fresh) entry.expires = fresh;
          for (const entry of this.log) if (entry.expires < fresh) entry.expires = fresh;
          this.completion = !composer.predictable(this.base);
          this.remember(this.base.text);
        } else {
          this.base_top = this.shape.top;
        }
        this.probe = null;
        this.ready = true;
        if (!this.pending.some(p => p.uncertain) && !this.expired(now)) this.stopped = null;
      } else if (
        !this.stopped &&
        this.past.some(draft => composer.matches(this.shape!, draft)) &&
        now < (this.pending[0]?.expires ?? this.base_expires)
      ) {
        // Keep a confirmed later state visible through an intermediate redraw.
        this.lagging = true;
      } else {
        const wasStopped = this.stopped !== null;
        if (
          changed &&
          !this.submitted &&
          this.pending.length > 0 &&
          this.pending[0].uncertain &&
          this.receipts.active &&
          this.receipts.delivered_through === this.pending[0].sequence &&
          !this.past.some(draft => composer.matches(this.shape!, draft))
        ) {
          const observed = this.identify(this.shape);
          if (observed) {
            const seq = this.pending[0].sequence;
            const suffix = this.log.filter(e => e.sequence > seq && now < e.expires);
            this.installBase(observed, suffix, seq, now);
            this.refresh(now);
            return;
          }
        }
        this.stopped = "mismatch";
        if (this.submitted || !this.pending.length) {
          this.tryRecover(now, true);
        } else if (wasStopped && (changed || ackProgress)) {
          this.tryRecover(now, changed);
        } else if (!wasStopped && changed) {
          const observed = this.identify(this.shape);
          if (observed) this.probe = observed;
        }
      }
    } else if (changed || ackProgress) {
      this.tryRecover(now, changed);
    }
    this.refresh(now);
  }
  input(bytes: string | Uint8Array | number[], now = performance.now()): void {
    const data = composer.input(typeof bytes === "string" ? bytes : Buffer.from(bytes).toString());
    if (/^[\x20-\x7e]{2,}$/.test(data)) {
      for (const character of data) this.input(character, now);
      return;
    }
    const sequence = ++this.sequence;
    if (!this.provider || !this.view) return;
    if (!this.composer_seen) {
      this.echo.input(data, now, sequence);
      return;
    }
    this.refresh(now);
    const expires = this.deadline(now, false);
    if (data === "\x03") {
      const hadText = Boolean(
        (this.pending.at(-1)?.draft ?? this.base)?.text ||
        (this.shape && !composer.matches(this.shape, { text: "", cursor: 0 })),
      );
      this.reset();
      // Keep post-cancel edits in a new journal. A delayed pre-cancel frame
      // cannot restore the document that the user just cleared.
      this.log = [];
      this.reset_at = 0;
      this.pre_reset = null;
      this.pre_reset_seq = 0;
      this.pre_reset_top = -1;
      this.cancelled = { sequence, expires, had_text: hadText, delivered: false };
      this.base = { text: "", cursor: 0 };
      this.base_top = this.shape?.top ?? -1;
      this.ready = true;
      this.stopped = "input";
      return;
    }
    this.unsubmit(now);
    if (this.submitted) {
      this.submitted.continued = true;
      if (this.submitted.queued.length < 128) this.submitted.queued.push({ data, sequence, expires, delivered: false });
      this.output = null;
      return;
    }
    if (this.log.length < 128) this.log.push({ data, sequence, expires, delivered: false });
    if (!this.ready || !this.base) return;
    this.applyEdit(data, sequence, expires, false);
    this.refresh(now);
  }
  surface(now = performance.now()): Surface | null {
    if (this.provider && !this.composer_seen) return this.echo.surface(now);
    if (this.expired(now)) {
      this.stopped = "timeout";
      this.output = null;
      this.report("timeout");
      this.unsubmit(now);
    }
    return this.output;
  }
  /** While keys are still in flight on a receipt-capable link, wait up to the
   * flight cap instead of retracting during a latency spike. Start the shorter
   * app-echo deadline once the daemon confirms delivery to the PTY. */
  private deadline(now: number, delivered: boolean): number {
    return now + (this.receipts.active && !delivered ? flight_timeout_ms : this.budget());
  }
  private markDelivered(through: number, now: number): void {
    const expires = now + this.budget();
    for (const entry of this.pending) {
      if (!entry.delivered && entry.sequence <= through) {
        entry.delivered = true;
        entry.expires = expires;
      }
    }
    for (const entry of this.log) {
      if (!entry.delivered && entry.sequence <= through) {
        entry.delivered = true;
        entry.expires = expires;
      }
    }
    if (this.submitted) {
      if (!this.submitted.delivered && this.submitted.sequence <= through) {
        this.submitted.delivered = true;
        this.submitted.expires = expires;
      }
      for (const entry of this.submitted.queued) {
        if (!entry.delivered && entry.sequence <= through) {
          entry.delivered = true;
          entry.expires = expires;
        }
      }
    }
    if (this.cancelled && !this.cancelled.delivered && this.cancelled.sequence <= through) {
      this.cancelled.delivered = true;
      this.cancelled.expires = expires;
    }
  }
  /** A Return the agent never acted on stops holding later typing. */
  private unsubmit(now: number): void {
    if (this.submitted && now >= this.submitted.expires) this.tryRecover(now, true);
  }
  private clearHistory(): void {
    this.remembered = [];
    this.log = [];
    this.confirmed_seq = 0;
    this.probe = null;
  }
  private remember(text: string): void {
    const at = this.remembered.indexOf(text);
    if (at >= 0) this.remembered.splice(at, 1);
    this.remembered.push(text);
    if (this.remembered.length > 32) this.remembered.shift();
  }
  private applyEdit(data: string, sequence: number, expires: number, delivered: boolean): void {
    if (!this.base) return;
    if (data === "\r") {
      this.submitted = { sequence, expires, continued: false, queued: [], delivered };
      return;
    }
    const previous = this.pending.at(-1)?.draft ?? this.base;
    const draft = composer.edit(previous, data, true, this.shape ?? undefined);
    if (this.pending.length >= 128) {
      this.reset();
      telemetry.count("prediction.capacity");
      return;
    }
    if (!draft) this.stopped = "input";
    if (draft && !composer.predictable(draft)) this.completion = true;
    // Known no-ops need no new confirmation. Unknown input is a barrier: later
    // typing is tentative until its own echo proves which document was edited.
    if (draft && same(draft, previous)) {
      // A boundary arrow can change the next vertical move without changing pixels.
      const last = this.pending.at(-1);
      if (last) last.draft = draft;
      else this.base = draft;
      return;
    }
    if (draft) this.remember(draft.text);
    this.pending.push({ draft: draft ?? previous, expires, sequence, uncertain: !draft, delivered });
  }
  private finishSubmit(now: number): void {
    if (!this.shape || !this.submitted) return;
    const queued = this.submitted.queued;
    this.confirmed_seq = Math.max(this.confirmed_seq, this.submitted.sequence);
    this.base = { text: "", cursor: 0 };
    this.base_top = this.shape.top;
    this.pending = [];
    this.past = [];
    this.submitted = null;
    this.cancelled = null;
    this.stopped = null;
    this.lagging = false;
    this.ready = true;
    this.completion = false;
    this.probe = null;
    this.log = queued.slice();
    if (!queued.length) return;
    // Post-Return typing may or may not have been accepted by the agent yet;
    // keep the preview hidden until the first post-Return character echoes.
    for (const entry of queued) this.applyEdit(entry.data, entry.sequence, entry.expires, entry.delivered);
    if (this.pending.length) {
      this.pending[0].uncertain = true;
      this.stopped = "input";
    }
    if (this.expired(now)) this.stopped = "timeout";
  }
  private identify(shape: composer.Composer): composer.Draft | null {
    // Prefer the current active journal before older remembered texts so an
    // earlier prefix (without trailing spaces) cannot shadow the active base.
    const groups: Iterable<string>[] = [
      this.base ? [this.base.text] : [],
      this.pending.map(p => p.draft.text),
      this.probe ? [this.probe.text] : [],
      [...this.past.map(d => d.text), ...this.remembered],
    ];
    for (const group of groups) {
      const drafts: composer.Draft[] = [];
      for (const text of new Set(group)) {
        const found = composer.locate(shape, text);
        if (found) drafts.push(found);
      }
      if (drafts.length && drafts.every(draft => same(draft, drafts[0]))) return drafts[0];
    }
    return composer.seed(shape);
  }
  private installBase(draft: composer.Draft, suffix: LoggedInput[], confirmedSeq: number, now: number): void {
    this.base = draft;
    this.base_top = this.shape!.top;
    this.pending = [];
    this.past = [];
    this.submitted = null;
    this.cancelled = null;
    this.stopped = null;
    this.lagging = false;
    this.ready = true;
    this.completion = !composer.predictable(draft);
    this.probe = null;
    this.placeholder = false;
    this.pre_reset = null;
    this.pre_reset_seq = 0;
    this.pre_reset_top = -1;
    this.reset_at = 0;
    this.confirmed_seq = Math.max(this.confirmed_seq, confirmedSeq);
    this.log = suffix.slice();
    this.remember(draft.text);
    this.replaySuffix(suffix);
    if (this.expired(now)) this.stopped = "timeout";
  }
  private replaySuffix(suffix: LoggedInput[]): void {
    for (const entry of suffix) {
      if (this.submitted) {
        this.submitted.continued = true;
        if (this.submitted.queued.length < 128) this.submitted.queued.push(entry);
      } else {
        this.applyEdit(entry.data, entry.sequence, entry.expires, entry.delivered);
      }
    }
  }
  private tryRecover(now: number, changed: boolean): void {
    if (!this.shape) return;
    const size = `${this.shape.surface.cols}x${this.shape.surface.rows}`;
    const sizeChanged = this.reset_size !== "" && size !== this.reset_size;
    // Block pre-reset frames from seeding while waiting for geometry/reset to pass.
    if (this.reset_at > 0 && this.receipts.active) {
      const postReset =
        this.receipts.delivered_through > this.reset_at ||
        (this.receipts.delivered_through >= this.reset_at && sizeChanged) ||
        (this.receipts.through >= this.reset_at && this.sequence === this.reset_at);
      if (!postReset) return;
    }
    const inFlight = this.log.filter(e => e.sequence > this.confirmed_seq && now < e.expires);
    // 1. Direct recovery on a resize frame that still shows the exact pre-reset draft.
    if (this.reset_at > 0 && this.pre_reset) {
      const matchedPre = composer.locate(this.shape, this.pre_reset.text);
      const topChanged = this.pre_reset_top >= 0 && this.shape.top !== this.pre_reset_top;
      const canDirect =
        matchedPre &&
        same(matchedPre, this.pre_reset) &&
        (!this.receipts.active || this.receipts.delivered_through <= this.reset_at || (sizeChanged && topChanged));
      if (canDirect) {
        const postLog = inFlight.filter(e => e.sequence > this.reset_at);
        const limit = this.receipts.active
          ? Math.max(this.receipts.delivered_through, this.reset_at)
          : Number.MAX_SAFE_INTEGER;
        let ambiguous = false;
        let walked: composer.Draft | null = matchedPre;
        for (const entry of postLog) {
          if (entry.sequence > limit && postLog.indexOf(entry) > 0) break;
          if (entry.data === "\r" || entry.data === "\x03") {
            ambiguous = entry.sequence <= limit;
            break;
          }
          walked = composer.edit(walked, entry.data, true, this.shape);
          if (!walked) {
            ambiguous = entry.sequence <= limit;
            break;
          }
          if (composer.matches(this.shape, walked)) {
            ambiguous = true;
            break;
          }
        }
        if (!ambiguous) {
          this.installBase(matchedPre, postLog, this.reset_at, now);
          return;
        }
      }
    }
    const current = this.identify(this.shape);
    // 2. If no inputs are in flight (or all logged inputs have settled via ack),
    //    the frame is authoritative for the latest state.
    const allSettled =
      inFlight.length === 0 || (this.receipts.active && this.receipts.through >= inFlight.at(-1)!.sequence);
    if (allSettled) {
      if (current) {
        this.installBase(current, [], inFlight.at(-1)?.sequence ?? this.confirmed_seq, now);
      } else {
        this.base = null;
        this.base_top = -1;
        this.pending = [];
        this.past = [];
        this.submitted = null;
        this.cancelled = null;
        this.stopped = null;
        this.lagging = false;
        this.ready = false;
        this.completion = false;
        this.probe = null;
        this.log = [];
      }
      return;
    }
    // 3. Inputs are still in flight: align the transition from a previous anchor
    //    (either the last unaligned frame, an empty placeholder, or pre_reset) to `this.shape`.
    const buildAnchors = (minFloor: number) => {
      const list: { draft: composer.Draft; minSeq: number }[] = [];
      if (this.probe) list.push({ draft: this.probe, minSeq: minFloor });
      if (this.placeholder) list.push({ draft: { text: "", cursor: 0 }, minSeq: minFloor });
      if (this.pre_reset && (!this.probe || !same(this.probe, this.pre_reset)))
        list.push({ draft: this.pre_reset, minSeq: this.pre_reset_seq });
      return list;
    };
    if (changed && (this.probe || this.placeholder || this.pre_reset)) {
      const postFloor = Math.max(this.confirmed_seq, this.reset_at);
      const minHitSeq = this.reset_at;
      const aligned =
        (this.reset_at > 0 ? this.alignTransition(buildAnchors(postFloor), inFlight, minHitSeq) : null) ??
        this.alignTransition(buildAnchors(this.confirmed_seq), inFlight, minHitSeq);
      if (aligned) {
        this.installBase(aligned.draft, inFlight.slice(aligned.index + 1), inFlight[aligned.index].sequence, now);
        return;
      }
    }
    // Not yet aligned: update the probe without predicting from a stale frame.
    if (changed) {
      if (current) {
        this.probe = current;
        this.placeholder = false;
      } else if (this.shape.height === 1 && this.shape.cursor.x === 0 && this.shape.cursor.y === 0) {
        this.placeholder = true;
      }
    }
  }
  /** Find a unique position `k` in `inFlight` whose edit(s) transform an anchor into `this.shape`. */
  private alignTransition(
    anchors: { draft: composer.Draft; minSeq: number }[],
    inFlight: LoggedInput[],
    minHitSeq = 0,
  ): { index: number; draft: composer.Draft } | null {
    const shape = this.shape!;
    const maxDelivered = this.receipts.active ? this.receipts.delivered_through : Number.MAX_SAFE_INTEGER;
    const find = (limit: number) => {
      const hits = new Map<number, composer.Draft>();
      for (const anchor of anchors) {
        for (let i = 0; i < inFlight.length; i++) {
          if (inFlight[i].sequence <= anchor.minSeq) continue;
          if (inFlight[i].sequence > limit) break;
          let draft: composer.Draft | null = anchor.draft;
          for (let k = i; k < inFlight.length; k++) {
            if (inFlight[k].sequence > limit) break;
            const data = inFlight[k].data;
            if (data === "\r" || data === "\x03") break;
            draft = composer.edit(draft, data, true, shape);
            if (!draft) break;
            if (composer.matches(shape, draft) && !same(draft, anchor.draft)) {
              const existing = hits.get(k);
              if (!existing) hits.set(k, draft);
              else if (!same(existing, draft)) return null;
            }
          }
        }
      }
      if (!hits.size) return null;
      if (hits.size === 1) {
        const [[index, draft]] = hits.entries();
        return inFlight[index].sequence > minHitSeq ? { index, draft } : null;
      }
      // Collapse contiguous trailing deterministic no-ops (e.g. ctrl+a then left at 0).
      const keys = [...hits.keys()].sort((a, b) => a - b);
      const minK = keys[0],
        maxK = keys.at(-1)!;
      if (keys.length !== maxK - minK + 1) return null;
      const firstDraft = hits.get(minK)!;
      for (let k = minK + 1; k <= maxK; k++) {
        if (!same(hits.get(k)!, firstDraft)) return null;
        const next = composer.edit(firstDraft, inFlight[k].data, true, shape);
        if (!next || !same(next, firstDraft)) return null;
      }
      return inFlight[minK].sequence > minHitSeq ? { index: minK, draft: firstDraft } : null;
    };
    return find(maxDelivered) ?? (this.receipts.active ? find(maxDelivered + 1) : null);
  }
  private refresh(now: number): void {
    if (this.expired(now)) this.stopped = "timeout";
    const draft = this.pending.at(-1)?.draft ?? (this.lagging ? this.base : null);
    let status: Status = this.stopped ?? (!this.ready ? "unseeded" : !this.shape ? "hidden" : "ready");
    this.output = null;
    if (!this.stopped && !this.submitted?.continued && this.shape && draft) {
      if (this.completion || !composer.predictable(draft)) status = "completion";
      else {
        this.output = composer.project(this.shape, draft);
        status = this.output ? "predicting" : "layout";
      }
    }
    this.report(status);
    if (this.dim && this.output && this.shape && this.base && draft) {
      // Only what this draft adds to the confirmed one, wherever the box moved.
      const { start, end } = style.changed(this.base.text, draft.text);
      const layout = composer.wrap(draft, this.shape.width, this.shape.provider);
      const top = this.output.cursor!.y - layout.cursor.y;
      this.output = style.dim(
        this.output,
        layout.starts.map((at, i) => ({
          y: top + i,
          start: this.shape!.left + Math.max(0, start - at),
          end: this.shape!.left + Math.min(layout.lines[i].length, end - at),
        })),
      );
    }
  }
  private report(status: Status): void {
    if (status === this.status) return;
    this.status = status;
    telemetry.event(`prediction.${status}`, {
      pane: this.view?.surface.pane ?? 0,
      provider: this.provider ?? "off",
      sequence: this.sequence,
      delivered: this.receipts.through,
      pending: this.pending.length,
      width: this.shape?.width ?? 0,
      height: this.shape?.height ?? 0,
      x: this.shape?.cursor.x ?? -1,
      y: this.shape?.cursor.y ?? -1,
    });
  }
  private expired(now: number): boolean {
    return (
      (this.pending.length > 0 && now >= this.pending[0].expires) ||
      (this.submitted !== null && now >= this.submitted.expires) ||
      (this.lagging && !this.pending.length && now >= this.base_expires)
    );
  }
}

function same(a: composer.Draft, b: composer.Draft): boolean {
  return a.text === b.text && a.cursor === b.cursor;
}
