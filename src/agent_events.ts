//! Agent transitions written to the daemon log.
import type { Agent, State } from "./agents";
import type { Owner } from "./breadcrumbs";
import type { Entry, Event } from "./event_log";
import type { Source } from "./observation";
import { getLogger } from "./log";

const log = getLogger("agent");
export function state(value: State): Event {
  return {
    kind: "agent.state",
    message: value === "blocked" ? "needs input" : `detected as ${value}`,
    fields: { state: value },
  };
}

type EventOwner = Owner | { id: number };
export function record(owner: EventOwner, a: Agent, event: Event, source: Entry["source"]) {
  log.event({
    ...event,
    source,
    subject: {
      kind: "holder" in owner ? owner.holder : "conversation",
      id: owner.id,
      provider: a.provider,
      name: a.displayName(),
    },
  });
}

/** Only accepted changes go in the log. A completed turn also goes idle, which needs one entry. */
export function observed(owner: EventOwner, a: Agent, previous: State, completed: bigint, source: Source) {
  if (a.observation.completed > completed) {
    const outcome = a.observation.outcome;
    record(
      owner,
      a,
      {
        kind: "turn.finished",
        message: outcome === "completed" ? "finished a turn" : `turn ${outcome}`,
        fields: { outcome },
      },
      source,
    );
    if (a.state === "idle") return;
  }
  if (a.state !== previous) record(owner, a, state(a.state), source);
}
