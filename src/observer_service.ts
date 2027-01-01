import * as agentEvents from "./agent_events";
import * as startup from "./startup_service";
import * as telemetry from "./telemetry";
import { Worker as TranscriptWorker } from "./transcript";
import { Worker as UsageWorker } from "./usage/worker";
import { Worker as SummaryWorker } from "./activity/worker";
import { Text as SummaryText } from "./activity/summary";
import { clip } from "./activity/tools";
import { Provider, adapter } from "./providers";
import { Path, type Agent } from "./agents";
import { ResumeHint } from "./resume_hint";
import { Counts } from "./usage/tokens";
import * as setup from "./inference/setup";
import * as detection from "./detection";
import * as clock from "./clock";
import { stringify } from "./json";
import type { Server } from "./server";
import { Launch, type Runtime, type Pane } from "./runtime";
import type { Text } from "./providers";
import type { Known, Observer, Watcher } from "./providers/adapter";
import type { Snapshot, Lost, Request as ObserverRequest } from "./providers/snapshot";
import type { Request } from "./protocol";
import { Model } from "./providers/model";
import * as accounts from "./accounts";
import * as inventory from "./account_inventory";
import * as integration from "./integration";
import * as os from "./os";
import * as agentRetry from "./agent_retry";
import type { Title } from "./pane/terminal";
import type { Actor } from "./conversations";
import { HeldHooks, type Held } from "./held_hooks";

type LiveCommentary = {
  turn_epoch: number;
  screen: SummaryText;
};
type Workers = {
  transcripts: TranscriptWorker;
  /** Each account's observer, by provider and account. */
  observers: Map<string, { provider: Provider; account: string; observer: Observer }>;
  /** Each provider's watcher, by provider and account. */
  watchers: Map<string, Watcher>;
  usage: UsageWorker;
  summaries: SummaryWorker;
  /** Latest transcript vs live screen commentary per active actor. */
  commentary: WeakMap<Actor, LiveCommentary>;
  /** Hooks about conversations no pane shows yet. */
  held: HeldHooks;
  detected: number;
  settling: number;
};
const services = new WeakMap<Server, Workers>();
export function start(server: Server) {
  if (services.has(server)) return services.get(server)!;
  const workers = {
    transcripts: TranscriptWorker.start(),
    observers: new Map(
      Provider.all.flatMap(p => {
        const observer = adapter(p).observer?.("");
        return observer ? [[`${p}\0`, { provider: p, account: "", observer }] as const] : [];
      }),
    ),
    watchers: new Map<string, Watcher>(),
    usage: server.usage ?? UsageWorker.start(),
    summaries:
      server.summaries ??
      SummaryWorker.start(
        setup.initial(setup.load(setup.path(server.socket))),
        setup.loadUses(setup.path(server.socket)),
      ),
    commentary: new WeakMap<Actor, LiveCommentary>(),
    held: new HeldHooks(),
    detected: 0,
    settling: 0,
  };
  if (!server.summaries) workers.summaries.selected = setup.loadSelection(setup.path(server.socket));
  workers.summaries.catalog.onInventoryChanged = () => server.inventoryChanged();
  server.summaries = workers.summaries;
  server.usage = workers.usage;
  services.set(server, workers);
  publishInference(server, workers);
  return workers;
}
/** The watcher for `provider`'s `account`, "" for the default one. */
function watcher(workers: Workers, provider: Provider, account = "") {
  const key = `${provider}\0${account}`;
  let found = workers.watchers.get(key);
  if (!found) workers.watchers.set(key, (found = adapter(provider).watch(account)));
  return found;
}
/** Starts an observer for each other account a live pane runs its agent in,
 * and stops those no pane needs. */
function observeAccounts(workers: Workers, runtime: Runtime) {
  const wanted = new Set<string>();
  for (const pane of runtime.panes) {
    const provider = pane.agent().provider;
    if (pane.terminal.exited || !provider) continue;
    const account = pane.account(),
      key = `${provider}\0${account}`;
    wanted.add(key);
    if (!account || workers.observers.has(key)) continue;
    const observer = adapter(provider).observer?.(account);
    if (observer) workers.observers.set(key, { provider, account, observer });
  }
  for (const [key, { account, observer }] of workers.observers)
    if (account && !wanted.has(key)) {
      observer.stop();
      workers.observers.delete(key);
    }
}
function publishInference(server: Server, workers: Workers) {
  const status = workers.summaries.status();
  if (stringify(status) !== stringify(server.runtime.inference)) {
    server.runtime.inference = status;
    server.runtime.system_model = Model.resolve(status.model);
    changed(server);
  }
}
function paneWatched(server: Server, pane: number) {
  return server.clients.some(
    client =>
      !client.dead &&
      client.viewer &&
      client.watched &&
      client.view_focus === pane &&
      Date.now() - client.touched < 1000,
  );
}
function actorWatched(server: Server, id: number) {
  return server.runtime.panes.some(
    pane => !pane.terminal.exited && pane.attachment.actor?.id === id && paneWatched(server, pane.id),
  );
}
function workspaceWatched(server: Server, id: number) {
  return server.clients.some(
    client =>
      !client.dead &&
      client.viewer &&
      client.watched &&
      client.view_workspace === id &&
      Date.now() - client.touched < 1000,
  );
}
function changed(server: Server) {
  server.dirty = true;
  server.runtime.changed();
}
/** Starting a staged archive command restores ordinary hibernation and cold recovery. */
function running(server: Server, pane: Pane) {
  if (!pane.manual_resume || pane.dormant || pane.terminal.initial_input !== null) return;
  pane.manual_resume = false;
  pane.manual_command = null;
  pane.recovery_command = null;
  changed(server);
}
/** Rings for what was just seen of `agent`, which holds whether it already rang for input. */
function attention(server: Server, ding: boolean, agent: Agent, watched = false) {
  server.attention(agent.ring(ding, watched), agent.state);
}

/** Keep delayed results on the pane and attachment the observer actually read. */
function observedPane(runtime: Runtime, provider: Provider, request: ObserverRequest) {
  const pane = runtime.pane(request.pane);
  if (
    !pane ||
    pane.terminal.exited ||
    pane.detection.claim ||
    pane.detection.missing ||
    pane.detection.pid !== request.pid ||
    pane.agent().provider !== provider ||
    pane.attachment.generation !== request.generation ||
    request.current?.(pane) === false
  )
    return null;
  return pane;
}
/** The conversation an observer found, either followed directly or selected in a pane. */
export function snapshotActor(server: Server, provider: Provider, snapshot: Snapshot) {
  const runtime = server.runtime;
  if (snapshot.request.actor) return runtime.conversations.byId(snapshot.request.actor);
  const pane = observedPane(runtime, provider, snapshot.request);
  if (!pane) return null;
  // A side conversation leaves the pane on the conversation it forked.
  if (snapshot.ephemeral) {
    if (pane.attachment.actor) pane.attachment.side = true;
    return null;
  }
  const actor = runtime.conversations.get(provider, snapshot.session);
  if (snapshot.request.pid > 0) actor.pid = snapshot.request.pid;
  // The snapshot, applied next, speaks for the hooks sent before it was read.
  show(server, pane, actor, snapshot.lifecycle ? BigInt(snapshot.observed_at) : 0n);
  pane.resume_hint.observe(actor.state);
  if (!actor.workspace || !runtime.workspaces.get(actor.workspace))
    actor.workspace = runtime.workspaces.owner(pane.id)?.id ?? actor.workspace;
  return actor;
}
/** Detach only the specific selection the observer saw the pane leave. */
export function missed(server: Server, provider: Provider, loss: Lost) {
  const pane = observedPane(server.runtime, provider, loss);
  if (!pane || pane.attachment.side || pane.attachment.actor?.state.sessionId() !== loss.session) return;
  pane.attachment.deselect();
  pane.attachment.provisional.provider = provider;
  pane.resume_hint = new ResumeHint();
  changed(server);
}
/** The one known conversation whose session the title names. */
function titleActor(runtime: Runtime, provider: Provider, prefix: Text) {
  const matches = runtime.conversations.items.filter(
    actor => actor.provider() === provider && actor.state.sessionId().startsWith(prefix.text()),
  );
  return matches.length === 1 ? matches[0] : null;
}
/** The title named the session `prefix`. Another session than the one
 * shown may be a side conversation of it, which the observer tells, so the
 * pane keeps its conversation unless the title names a known one. */
export function retitled(runtime: Runtime, pane: Pane, provider: Provider, prefix: Text | null) {
  const hash = prefix ? Bun.hash.wyhash(prefix.text(), 0n) : 0n,
    binding = pane.attachment,
    actor = binding.actor;
  if (hash === binding.selection_hash) return;
  if (
    actor &&
    (!prefix || (!actor.state.sessionId().startsWith(prefix.text()) && titleActor(runtime, provider, prefix)))
  )
    binding.deselect();
  binding.side = false;
  binding.generation++;
  binding.selection_hash = hash;
}
export function reattachFromTitle(server: Server, pane: Pane, provider: Provider, pid: number, observed?: Title) {
  if (pane.detection.claim || pane.attachment.actor || pane.terminal.exited || pid <= 0) return;
  const title = observed ?? pane.terminal.titleInfo();
  if (title.pid !== pid) return;
  const prefix = adapter(provider).titleSession?.(title.text);
  const actor = prefix && titleActor(server.runtime, provider, prefix);
  if (!actor) return;
  show(server, pane, actor);
  if (!actor.workspace || !server.runtime.workspaces.get(actor.workspace))
    actor.workspace = server.runtime.workspaces.owner(pane.id)?.id ?? actor.workspace;
}
/** Claims are provisional screen identity, never a local conversation or resume command. */
export function claimPane(server: Server, query: Request<"pane.agent">) {
  const pane = server.runtime.pane(query.pane);
  if (!pane) throw Error("NoPane");
  if (pane.terminal.exited) throw Error("PaneExited");
  if (query.owner <= 1) throw Error("InvalidOwner");
  const previous = pane.detection.claim;
  if (previous && detection.claimAlive(previous) && previous.owner !== query.owner) throw Error("AgentClaimed");
  if (query.provider === null && !previous) return;
  const claim = query.provider === null ? null : detection.claim(query.provider, query.owner);
  if (claim && previous && detection.claimAlive(previous) && claim.provider === previous.provider) return;
  pane.releaseDetection();
  pane.detection.claim = claim;
  pane.resume_hint = new ResumeHint();
  if (pane.launch?.agent || pane.recovery_command !== null) pane.launch = null;
  pane.recovery_command = null;
  detectPane(server, pane);
  changed(server);
}
export function detectPane(server: Server, pane: Pane, observedJob?: detection.Job | null) {
  const telemetry_started = telemetry.begin();
  try {
    detect(server, pane, observedJob);
  } finally {
    telemetry.end("agent.detect", telemetry_started);
  }
}
function detect(server: Server, pane: Pane, observedJob?: detection.Job | null) {
  const runtime = server.runtime,
    workers = start(server),
    worker = workers.summaries;
  const before = pane.agent().comparison();
  const generation = pane.attachment.generation;
  if (pane.detection.claim && (pane.terminal.exited || !detection.claimAlive(pane.detection.claim))) {
    pane.releaseDetection();
  }
  const claim = pane.detection.claim;
  const job = claim
    ? null
    : observedJob === undefined
      ? (detection
          .foregrounds([{ fd: pane.terminal.fd, pid: pane.terminal.pid, agent: pane.detection.pid }])
          .get(pane.terminal.fd)?.job ?? null)
      : observedJob;
  const previous = pane.detection.pid,
    title = claim || job ? pane.terminal.titleInfo() : null;
  if (!claim) pane.resume_hint.observe(pane.agent());
  if (job) {
    running(server, pane);
    found(server, job.provider, job.pid);
    if ((previous && previous !== job.pid) || (pane.attachment.actor && pane.agent().provider !== job.provider))
      pane.releaseDetection();
    // An agent someone typed into the pane's shell comes back as they typed it.
    if (job.pid !== previous && (!pane.launch || pane.launch.agent?.observed))
      pane.launch = Launch.observed(job.provider, job.pid, pane.cwd);
    // A saved command's own variables may be spelled past reading; its agent's say.
    if (job.pid !== previous && pane.launch?.command)
      pane.running_account = Launch.observed(job.provider, job.pid, pane.cwd).account() || null;
    // An agent in an account Corgi hadn't seen, or that wasn't there when
    // Corgi started, gets its hooks and setup from the next start on.
    if (job.pid !== previous) {
      const account = pane.account();
      if (account && !accounts.forgotten(account)) void accounts.remember(job.provider, account);
      if (!account || !accounts.forgotten(account))
        void integration.prepare(job.provider, account, false, os.processCwd(job.pid) ?? process.cwd());
    }
    const shown = adapter(job.provider);
    if (shown.titleSession) {
      retitled(runtime, pane, job.provider, shown.titleSession(title!.text));
      reattachFromTitle(server, pane, job.provider, job.pid, title!);
    }
  }
  const now = clock.microTimestamp(),
    actor = pane.attachment.actor,
    watched = paneWatched(server, pane.id);
  if (actor && job && actor.provider() === job.provider && !actor.pid) actor.pid = job.pid;
  const authoritative = actor?.authoritative(now) ?? false;
  pane.attachment.provisional.last_seq = authoritative ? 1n : 0n;
  let speaks: boolean;
  if (claim) {
    const agent = pane.attachment.provisional;
    if (agent.provider !== claim.provider) {
      agent.reset();
      agent.provider = claim.provider;
      agent.state = "initializing";
    }
    speaks = true;
  } else speaks = pane.detection.update(pane.attachment.provisional, job);
  if (actor?.state.last_seq) pane.detection.followStructured();
  if (job && job.pid !== previous) worker.observeLaunch(job.provider);
  if (previous && !pane.detection.pid) pane.releaseDetection();
  // The provider judges its own screen; without one running, the pane shows nothing.
  const judge = claim?.provider ?? job?.provider ?? actor?.provider();
  let ding = false;
  if (judge) {
    let text: string | null = null;
    const view = {
        id: pane.id,
        title: title?.text ?? "",
        text: () => (text ??= claim || job ? pane.terminal.liveText() : ""),
      },
      known: Known | null = actor && {
        state: actor.state.state,
        authoritative,
        pending_stop: actor.state.observation.pending_stop,
        permission_review: actor.state.permission_review !== null,
        prompt: actor.prompt_watch,
      },
      seen = watcher(workers, judge, pane.account()).read(view, pane.detection, known, now);
    const target = actor && pane.detection.screen_only ? actor.state : pane.attachment.provisional;
    const shown = pane.agent(),
      previous_state = shown.state,
      completed = shown.observation.completed;
    if (seen.shown && speaks && (claim || job)) {
      ding = pane.detection.show(target, seen.shown, watched);
      if (
        (actor === null || pane.detection.screen_only) &&
        !seen.compacting &&
        previous_state === "idle" &&
        pane.agent().state === "working"
      ) {
        const ws = runtime.workspaces.owner(pane.id);
        if (ws) runtime.raiseRecent(ws, { pane: pane.id });
      }
    }
    if (actor) {
      if (target !== actor.state) actor.screen(pane.attachment.provisional, ding, now);
      if (actor.state.state === "working") actor.observeCompactionScreen(seen.compacting, now);
      if (seen.interrupted) actor.state.abandonTurn(now);
      if (seen.answered) actor.state.observeAnswer(seen.answered, now);
      if (actor.state.permission_review !== null)
        ding = actor.state.observePermissionPrompt(seen.prompt === true, watched, now) || ding;
      if (seen.progress !== undefined) {
        if (seen.progress && actor.state.state === "working" && !actor.state.compacting && actor.state.turn.len) {
          const screen = new SummaryText("Latest agent update: " + seen.progress),
            previous = workers.commentary.get(actor);
          if (previous?.turn_epoch !== actor.state.turn_epoch || previous.screen.text() !== screen.text()) {
            workers.commentary.set(actor, { turn_epoch: actor.state.turn_epoch, screen });
            if (!actor.state.activity_inferred) {
              actor.state.setActivity(clip(seen.progress, 160));
              actor.state.activity_at = now;
            }
            actor.state.activity_generation = Bun.hash.wyhash(actor.state.turnId(), 0n);
            worker.submit(actor, screen, null, runtime.panes);
          }
        } else workers.commentary.delete(actor);
      }
    }
    agentEvents.observed(actor ?? pane, shown, previous_state, completed, "screen");
  }
  if (!claim) pane.resume_hint.observe(pane.agent());
  if (generation !== pane.attachment.generation || !Bun.deepEquals(before, pane.agent().comparison())) changed(server);
  attention(server, ding, pane.agent(), watched);
}
/** The live pane that shows `provider`'s `session`, if one does. */
function showing(runtime: Runtime, provider: Provider, session: string) {
  const actor = runtime.conversations.find(provider, session);
  return (actor && runtime.panes.find(pane => !pane.terminal.exited && pane.attachment.actor === actor)?.id) ?? null;
}
/** Recheck installs even when mise hands off without changing the PID. */
function found(server: Server, provider: Provider, pid: number) {
  void import("./launch_service").then(l => l.agentRan(server, provider, pid)).catch(() => {});
}
export function hook(server: Server, query: Request<"hook">) {
  const workers = start(server),
    runtime = server.runtime,
    source = adapter(query.provider),
    now = clock.microTimestamp(),
    seq = query.seq ?? BigInt(now),
    sample = source.context?.(query.event);
  if (sample) {
    if (!query.background && runtime.pane(query.pane)?.detection.claim) return;
    const actor = runtime.conversations.find(query.provider, sample.session);
    if (actor) {
      if (actor.observeContext(sample.reading, seq)) changed(server);
    } else if (!query.background)
      runtime.conversations.pending_context.add(query.provider, sample.session, sample.reading, seq, now);
    return;
  }
  found(server, query.provider, query.pid);
  const event = source.hook(query.event);
  if (!event) return;
  const known = runtime.conversations.find(query.provider, event.session),
    held: Held = {
      provider: query.provider,
      pid: query.pid,
      event,
      seq,
      at: now,
      presence: known && runtime.attachments(known) > 0 ? "attached" : query.background ? "detached" : "attaching",
    };
  if (query.background) {
    if (known) apply(server, known, held, now);
    return;
  }
  const from = runtime.pane(query.pane);
  if (from?.detection.claim) return;
  const route = watcher(workers, query.provider, from?.account() ?? "").route(event, query.pane, session =>
      showing(runtime, query.provider, session),
    ),
    pane = route && runtime.pane(route.pane);
  if (!pane) {
    workers.held.add(held);
    throw Error("NoPane");
  }
  if (pane.detection.claim) return;
  detectPane(server, pane);
  if (source.conversation?.childHook?.(runtime.conversations, pane, event, seq, now)) {
    if (query.pid > 0 && pane.attachment.actor && !pane.attachment.actor.pid) pane.attachment.actor.pid = query.pid;
    workers.summaries.reconcile(runtime.conversations.items, runtime.panes);
    changed(server);
    return;
  }
  if (!event.independent_child && held.seq <= pane.attachment.hook_seq) {
    if (source.conversation?.childHook && event.session && (!known || !pane.attachment.knows(known.id)))
      workers.held.add(held);
    return;
  }
  const actor = routed(runtime, pane, held, route.binds);
  // A pane learns its conversation from its title, which can trail the first hooks.
  if (actor) apply(server, actor, held, now);
  else workers.held.add(held);
}
/** The conversation `pane` shows that `held` is about, which takes it as the pane's latest hook. */
function routed(runtime: Runtime, pane: Pane, held: Held, binds: boolean) {
  const actor = runtime.conversations.routeHook(pane.attachment, held.provider, held.event, binds);
  if (!actor) return null;
  if (!held.event.independent_child) pane.attachment.hook_seq = held.seq;
  if (held.event.kind === "session_start") runtime.rememberAgent(pane.id, held.provider);
  if (!actor.workspace || !runtime.workspaces.get(actor.workspace))
    actor.workspace = runtime.workspaces.owner(pane.id)?.id ?? 0;
  return actor;
}
function apply(server: Server, actor: Actor, held: Held, now: number) {
  const runtime = server.runtime,
    workers = start(server);
  if (held.pid > 0) actor.pid = held.pid;
  const prompted = held.event.kind === "prompt" && !held.event.continuation && held.seq > actor.state.last_seq;
  const watched = actorWatched(server, actor.id);
  attention(
    server,
    runtime.conversations.observeHook(actor, held.event, held.seq, watched, now, held.presence),
    actor.state,
    watched,
  );
  if (held.event.model) {
    const pane = runtime.panes.find(p => p.attachment.actor === actor);
    if (pane && inventory.observeModels(actor.provider(), pane.account(), [{ id: held.event.model }]))
      server.inventoryChanged();
  }
  if (prompted && actor.state.last_seq === held.seq) runtime.raiseActorRecent(actor);
  workers.summaries.reconcile(runtime.conversations.items, runtime.panes);
  if (held.event.initial_request) workers.summaries.names.offer(actor, held.event.initial_request);
  changed(server);
}
/** What a usage result can change of `actor`. A transcript at its end repeats
 * its last result every pass, which mustn't count as a change. */
function usageFacts(actor: Actor) {
  const { points, len } = actor.activity_timeline;
  return {
    state: actor.state.comparison(),
    checklist: actor.checklist,
    model: actor.model,
    usage: actor.live_usage,
    context: actor.context,
    shells: actor.shells.len,
    points: len,
    label: points.at(-1)?.label.text(),
  };
}
/** Applies what usage counting found to its conversations and their workspaces. */
function applyUsage(server: Server, workers: Workers) {
  const runtime = server.runtime;
  for (const result of workers.usage.take()) {
    telemetry.count("agent.usage.results");
    const actor = runtime.conversations.byId(result.actor);
    if (!actor) continue;
    const before = usageFacts(actor),
      model = result.context.model.id.text(),
      compacts_at = runtime.conversations.compaction_points.get(model);
    let moved = false;
    if (result.checklist) actor.observeChecklist(result.checklist);
    if (!actor.model_from_hook && result.model.id.len) actor.model = result.model;
    if (!actor.headless_usage) actor.live_usage = result.live;
    actor.observeContext(result.context);
    // Conversations with one model repeat the compactions they had, and would
    // overwrite each other's every pass; only a new one is learned.
    if (model && result.context.auto_compaction !== actor.compacted_at) {
      actor.compacted_at = result.context.auto_compaction;
      runtime.conversations.compaction_points.learn(model, actor.compacted_at);
    }
    const continuation = adapter(actor.provider()).transcript?.continuation;
    if (result.continued.len && continuation && result.continued.text() !== actor.state.sessionId()) {
      const known = runtime.conversations.items.length,
        next = runtime.conversations.get(actor.provider(), result.continued.text()),
        was = { workspace: next.workspace, state: next.state.comparison() };
      next.workspace ||= actor.workspace;
      if (!next.state.last_seq) {
        next.state.state = actor.state.state === "done" ? "idle" : actor.state.state;
        next.state.cwd = actor.state.cwd;
        next.state.transcript = Path.initTruncated(continuation(actor.state.transcriptPath(), result.continued.text()));
      }
      let followed = false;
      for (const pane of runtime.panes)
        if (pane.attachment.actor === actor) {
          pane.attachment.select(next);
          followed = true;
        }
      moved =
        followed ||
        runtime.conversations.items.length !== known ||
        !Bun.deepEquals(was, { workspace: next.workspace, state: next.state.comparison() });
      if (followed) {
        if (actor.state.state !== "done")
          agentEvents.record(actor, actor.state, agentEvents.state("done"), "transcript");
        actor.state.state = "done";
        actor.state.tool_active = false;
        actor.state.paused = false;
      }
    }
    actor.observeTranscriptTurn(result.spoke_at);
    actor.observeTaskEnds(result.ended);
    if (result.progress) actor.observeTools(result.progress);
    const now = clock.microTimestamp();
    if (result.fallback(actor.state, now)) {
      if (adapter(actor.provider()).caps.native_activity) actor.checkpointActivity(false, now);
      else {
        const live = workers.commentary.get(actor);
        const commentary = live?.turn_epoch === actor.state.turn_epoch ? live.screen : result.progress!.commentary;
        workers.summaries.submit(actor, commentary, result.progress, runtime.panes);
      }
    } else if (result.progress) workers.summaries.tools(actor.id, actor.state, result.progress);
    if (!actor.headless_usage && !workspaceWatched(server, result.workspace))
      runtime.workspaces.get(result.workspace)?.away.record(result.since, result.delta);
    if (
      moved ||
      result.delta.any() ||
      result.delta.tokens_known ||
      compacts_at !== runtime.conversations.compaction_points.get(model) ||
      !Bun.deepEquals(before, usageFacts(actor))
    )
      changed(server);
  }
}
/** Shows `actor` in `pane`, caught up on the hooks it sent before the pane
 * showed it; what the pane already saw speaks for those sent by `covered`. */
function show(server: Server, pane: Pane, actor: Actor, covered = 0n) {
  pane.attachment.select(actor);
  // A turn the screen already saw finish is the one those hooks would report again.
  const finished = actor.state.screenFinished() ? BigInt(Math.trunc(actor.state.changed_at)) : 0n;
  if (finished > covered) covered = finished;
  const now = clock.microTimestamp();
  for (const held of start(server).held.take(actor.provider(), actor.state.sessionId(), now)) {
    if (held.seq <= covered) continue;
    if (!held.event.independent_child && held.seq <= pane.attachment.hook_seq) continue;
    const target = routed(server.runtime, pane, held, false);
    if (target) apply(server, target, held, now);
  }
}
/** Applies the index relationships before delivering hooks that arrived ahead of them. */
export function observeChildren(server: Server, actor: Actor, snapshot: Snapshot, observedAt: number) {
  const runtime = server.runtime;
  runtime.conversations.observeChildren(actor, snapshot, observedAt);
  const pane = runtime.pane(snapshot.request.pane);
  const claim = adapter(actor.provider()).conversation?.childHook;
  if (!pane || !claim) return;
  const held = start(server).held;
  for (const meta of snapshot.children) {
    const child = runtime.conversations.find(actor.provider(), meta.session);
    if (!child || !runtime.conversations.descendant(child, actor.id)) continue;
    for (const hook of held.take(actor.provider(), meta.session, observedAt)) {
      if (meta.killed && hook.seq <= snapshot.observed_at) continue;
      claim(runtime.conversations, pane, hook.event, hook.seq, observedAt);
    }
  }
}
export async function tick(server: Server) {
  const workers = start(server),
    runtime = server.runtime,
    now = clock.milliTimestamp();
  if (workers.settling || now - workers.detected >= 250) {
    workers.detected = now;
    const panes = runtime.panes.filter(pane => !pane.terminal.exited && (workers.settling || pane.detectionDue(now)));
    const foregrounds_started = telemetry.begin();
    const fronts = detection.foregrounds(
      panes
        .filter(pane => !pane.detection.claim)
        .map(pane => ({ fd: pane.terminal.fd, pid: pane.terminal.pid, agent: pane.detection.pid })),
    );
    telemetry.end("agent.foregrounds", foregrounds_started);
    for (const pane of panes) {
      const front = fronts.get(pane.terminal.fd);
      detectPane(server, pane, front && front.job);
      startup.observe(runtime, pane, front);
      if (front?.program?.name) running(server, pane);
      if (front !== undefined && pane.observeFront(front)) {
        server.dirty = true;
        runtime.refreshed();
      }
      pane.detected = { output: pane.terminal.surface_revision, at: now };
    }
    const checkedAt = clock.microTimestamp();
    for (const actor of runtime.conversations.items) {
      const unpaused = actor.checkPause();
      if (runtime.conversations.checkChildren(actor, checkedAt) || unpaused) changed(server);
    }
    observeAccounts(workers, runtime);
    for (const { provider, account, observer } of workers.observers.values()) {
      observer.reconcile(runtime);
      for (const request of observer.takeMissed()) missed(server, provider, request);
      for (const snapshot of observer.take()) {
        telemetry.count("agent.provider.results");
        const actor = snapshotActor(server, provider, snapshot);
        if (!actor) continue;
        const retry_at = agentRetry.observe(
          runtime,
          provider,
          account,
          snapshot,
          clock.milliTimestamp(),
          Date.now() / 1000,
        );
        const previous_state = actor.state.state,
          previous_turn = actor.state.turnId(),
          previous_seq = actor.state.last_seq,
          binding = previous_seq === 0n;
        const watched = actorWatched(server, actor.id);
        attention(
          server,
          actor.observeSnapshot(snapshot, watched, clock.microTimestamp(), retry_at > 0),
          actor.state,
          watched,
        );
        if (snapshot.model && inventory.observeModels(provider, account, [{ id: snapshot.model }]))
          server.inventoryChanged();
        if (
          snapshot.lifecycle &&
          !binding &&
          !retry_at &&
          !snapshot.compacting &&
          snapshot.state === "working" &&
          BigInt(snapshot.observed_at) > previous_seq &&
          actor.state.last_seq === BigInt(snapshot.observed_at) &&
          (previous_state === "idle" || (snapshot.turn.len > 0 && snapshot.turn.text() !== previous_turn))
        )
          runtime.raiseActorRecent(actor);
        if (snapshot.lifecycle || snapshot.children_complete || snapshot.children.length) {
          observeChildren(server, actor, snapshot, clock.microTimestamp());
        }
        if (snapshot.lifecycle) {
          workers.summaries.submit(actor, snapshot.evidence, null, runtime.panes);
        }
        changed(server);
      }
    }
    const at = clock.microTimestamp();
    for (const actor of runtime.conversations.items) if (actor.state.trackWorking(at)) changed(server);
    workers.summaries.reconcile(runtime.conversations.items, runtime.panes);
    if (server.clients.some(client => client.viewer && !client.dead)) workers.summaries.observe(now);
    workers.summaries.remember(runtime.last_agent);
    publishInference(server, workers);
    for (const result of workers.summaries.take()) {
      const actor = runtime.conversations.byId(result.request.actor);
      if (actor && result.apply(actor)) changed(server);
    }
    for (const result of workers.summaries.names.take()) {
      const actor = runtime.conversations.byId(result.request.actor);
      if (!workers.summaries.naming() || !actor || !result.name || !result.matches(actor)) continue;
      const pane = runtime.panes.find(p => p.attachment.actor === actor && !p.terminal.exited);
      if (!pane || [...runtime.renames, ...runtime.wanted_names].some(r => r.pane === pane.id)) continue;
      // The provider checks for a name set while inference was in flight.
      try {
        const status = await adapter(actor.provider()).rename?.suggest?.(
          actor.state.sessionId(),
          result.name.text(),
          pane.account(),
        );
        if (status === "exists") continue;
      } catch {
        // Keep a local name if the provider's channel is gone.
      }
      if (
        runtime.panes.includes(pane) &&
        !pane.terminal.exited &&
        pane.attachment.actor === actor &&
        result.apply(actor)
      )
        changed(server);
    }
    const systemWorking = workers.summaries.implementation.pool.working;
    if (runtime.system_working !== systemWorking) {
      runtime.system_working = systemWorking;
      changed(server);
    }
    const systemUsage = workers.summaries.systemUsage(now);
    if (stringify(runtime.system_usage) !== stringify(systemUsage)) {
      runtime.system_usage = systemUsage;
      changed(server);
    }
    if (runtime.link_labels.reconcile(runtime, workers.summaries, now)) changed(server);
    for (const result of workers.summaries.takeLinks())
      if (result && runtime.link_labels.apply(result, now)) changed(server);
    workers.usage.reconcile(runtime);
    applyUsage(server, workers);
    workers.transcripts.reconcile(runtime.conversations.items);
    for (const result of workers.transcripts.take()) {
      const actor = runtime.conversations.byId(result.actor);
      if (!actor) continue;
      if (result.outcome === "failed" && agentRetry.hold(runtime, actor, result.seq, Date.now())) continue;
      attention(
        server,
        actor.confirmStop(result.seq, result.outcome, clock.microTimestamp()) &&
          !actor.state.paused &&
          !actorWatched(server, actor.id),
        actor.state,
      );
      changed(server);
    }
    for (const held of agentRetry.released(runtime, Date.now())) {
      const actor = runtime.conversations.byId(held.actor);
      if (!actor) continue;
      actor.confirmStop(held.seq, "failed", clock.microTimestamp());
      changed(server);
    }
    if (runtime.pruneConversations()) changed(server);
  }
  for (const session of runtime.sessions) {
    const seq = session.next_seq,
      ding = session.poll(runtime.conversations);
    // The prompt's viewer sounds its own, only while its card is put away.
    server.attention(ding && !session.corgi, session.status());
    const workspace = runtime.workspaces.get(session.workspace_id);
    if (workspace && !workspaceWatched(server, session.workspace_id))
      workspace.away.record(workspace.away.since, session.usage_pending);
    session.usage_pending = new Counts();
    if (session.next_seq !== seq || session.reap()) changed(server);
  }
  if (runtime.sessions.some(s => s.corgi)) {
    const headless = await import("./headless"),
      attached = server.clients.some(c => c.viewer && !c.dead);
    if (headless.retire(runtime, attached)) changed(server);
  }
}
export async function settle(server: Server) {
  const workers = start(server);
  workers.settling++;
  try {
    await tick(server);
    await Promise.all(
      [workers.transcripts, workers.usage, ...[...workers.observers.values()].map(o => o.observer)].map(
        async worker => {
          while (worker.running && !worker.stopping) await Bun.sleep(1);
          await worker.run();
        },
      ),
    );
    await tick(server);
    void workers.summaries.run();
  } finally {
    workers.settling--;
  }
}

/** Pauses the workers a handoff carries. Usage results are applied first: the next daemon
 * reads on from where usage counting stopped, so the checkpoint must hold what it found.
 * A pause that fails leaves both running. */
export async function pause(server: Server) {
  const workers = services.get(server);
  if (!workers) return;
  await workers.summaries.pause();
  try {
    await workers.usage.pause();
    applyUsage(server, workers);
  } catch (error) {
    unpause(server);
    throw error;
  }
}
export function unpause(server: Server) {
  const workers = services.get(server);
  workers?.summaries.unpause();
  workers?.usage.unpause();
}
export function stop(server: Server) {
  const workers = services.get(server);
  if (!workers) return;
  workers.transcripts.stop();
  for (const { observer } of workers.observers.values()) observer.stop();
  workers.usage.stop();
  workers.summaries.stop();
  services.delete(server);
}

export function poke(server: Server) {
  void start(server).summaries.run();
}
