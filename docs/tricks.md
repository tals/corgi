# Corgi Tricks

A trick exports `register(on, corgi)` from a JavaScript or TypeScript file.
Register metadata or named UI callbacks with `on`. UI callbacks edit the existing
drawing with shared operations. Start with strings; opt into rows, columns and
buttons only for the additions that need them.
Corgi runs the file with its bundled runtime: no imports, SDK, npm install,
or separate Node/Bun installation required.

For example, give each account a stable color in the sidebar:

```js
export function register(on, corgi) {
  const accountColor = corgi.palette.map("accounts");
  on("ui:agent.sidebar", async ({ agent, ui }) => {
    if (agent.account) ui.marker(await accountColor(agent.account.id));
  });
}
```

That is the complete [account-colors trick](../examples/tricks/account-colors/main.mjs).
It implements [issue #44](https://github.com/tals/corgi/issues/44): a margin
marker in both flat and grouped sidebars, dim when unfocused and bright when
focused. The key includes the provider and exact account/config folder: two
custom accounts get separate colors, and agents sharing an account match across
workspaces. Assignments survive reloads and restarts. Change the mapping key to
color providers, projects, or other categories. Corgi removes a patch when its
agent disappears or its callback stops drawing. Returning early is enough when
a condition stops matching.

The flat-list marker uses the same `▌` as Corgi's normal focus bar. Here are
three seeded accounts in one workspace, each with its own color:

![Personal, Work and Client accounts with distinct sidebar colors](images/tricks-account-colors.png)

The accompanying `trick.toml` identifies and launches the code:

```toml
version = 1
id = "account-colors"
description = "Color sidebar markers by **account**."
entry = "main.mjs"
```

Use `main.ts` for TypeScript; relative imports work too. Behavior and
subscriptions belong in code.
`description` is optional: up to 512 UTF-8 bytes of inline Markdown, using the
same bold, italic, code, and bundled-icon syntax as Trick UI text. Settings
shows it beneath the Trick’s name even when disabled, clipped to one line.
Right Arrow or Enter opens its palettes; Left Arrow returns.

## Install and try

```sh
./go.ts --sandbox tricks
```

This opens fake agents and the five bundled examples in an isolated world.
To install one in your normal environment:

```sh
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks"
cp -R examples/tricks/account-colors "${XDG_CONFIG_HOME:-$HOME/.config}/corgi/tricks/"
corgi tricks reload
corgi tricks list
```

Edit the copied code: saves automatically restart only that trick, keeping its
KV store. Atomic editor saves and nested relative imports work. Native file
watchers debounce bursts and reload at most once per second; there is no polling.
Source (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.jsx`, `.tsx`), JSON and TOML
files trigger reloads. Dependency/build folders, hidden directories and nested
directory symlinks are excluded. Watches are capped at 128 directories and eight
levels. Changes outside this scope require `corgi tricks reload`.

The account-colors trick is installed automatically on first use of the normal
Tricks folder. It is ordinary, editable code; Corgi preserves edits and removals.
An explicit `CORGI_TRICKS_DIR` uses exactly the Tricks installed there.

Open **Settings → Tricks** (`prefix i`) to enable or disable Tricks and edit
their palettes. Saves reload automatically. The **Development** section has
**Restart**, which rescans the folder and restarts installed Tricks, and a
**Copy** button beside the folder path. Enablement persists per runtime in `settings.json`
and overrides a manifest's `enabled` value. Disabling immediately clears a trick's
UI but keeps its saved values. A failed trick stays stopped until its source is
edited or it is explicitly restarted. Autoreload errors appear in Settings.

![The Tricks section in Corgi settings](images/tricks-settings.png)

For an agent writing a trick, `corgi --skill tricks` prints the bundled authoring
instructions and examples without connecting to a daemon. The base `corgi --skill`
points agents there for UI customization.

`CORGI_TRICKS_DIR` on the daemon overrides
this directory. Corgi discovers explicitly installed folders, never code in
repositories. Set `enabled = false` in a manifest to start disabled unless Settings overrides it.
Each trick runs once per daemon with its folder as the working directory.

`agent.account` is an object, or `null` when unresolved. Corgi resolves the
provider's profile and login details for both pane and headless agents:

| Field | Meaning |
| --- | --- |
| `id` | Opaque general profile lookup key, including the provider; unchanged by labels or token refreshes |
| `name` | Profile display name |
| `directory` | Canonical profile folder, or `null` for native accounts |
| `loginId` | Corgi's existing internal login identity, or native credential ID; `null` if unknown |
| `email` | Reported email, or `null` |
| `type` | Authentication kind: `"oauth"`, `"api_key"`, `"external"`, or `null` |
| `plan` | Reported plan label, or `null` |
| `usage` | Last account usage reading, or `null` |

Use `id` for profile lookups. Two profile folders can have different IDs while
sharing a `loginId`; use `[agent.provider, agent.account.loginId]` when grouping
by login, and skip unknown logins. Login IDs are opaque and provider-scoped.
They are lookup references, not credentials. `type` describes authentication;
`plan` describes the subscription.

Usage reuses Corgi's existing background account readings, with no extra polling
for Tricks. It describes the account's limits, not an individual agent's token
count. `usage.limits` is `"none"`, `"metered"`, `"rate_limited"`, or
`{ windows: [...] }`. Each non-null window has `used` (percent), nullable
`minutes`, and nullable `reset_at` (Unix seconds). `usage.spend` is nullable and
contains `used_minor`, `limit_minor`, `currency`, `exponent`, `period_start`, and
`reset_at`. `usage.fetched_at` is nullable Unix seconds; check it and
`usage.error` before treating a reading as fresh. `usage.needs_consent` reports
when collection needs consent. Fields stay `null` until Corgi has the data.

The [provider-flair example](../examples/tricks/provider-flair/main.mjs) shows
email, plan, and the last reported usage in the agent's popover.
`corgi rpc '{"op":"session.snapshot"}'` shows this metadata in each pane's
`agent.account`. To color an entire agent type, check `agent.provider`.

## The API

| Call | Effect |
| --- | --- |
| `on(events, callback)` | Register a callback for an event string or array |
| `on(callback)` | Register for `"metadata:*"` |
| `on("ui:agent.sidebar", callback)` | Edit a sidebar row; also `ui:agent.popover` and `ui:agent.pane` |
| `ui.color(color)` | Change the primary text color |
| `ui.marker(color)` | Color the identifying edge or marker |
| `ui.append(content)` | Add inline Markdown or a small layout; Corgi handles placement |
| `ui.text(text, color?)`, `ui.icon(reference)` | Styled inline text and bundled icons |
| `ui.row(...content)`, `ui.column(...content)` | Arrange strings and elements |
| `ui.button(label, callback, { slot })` | Run a callback when pressed; the optional `slot` names the button for keyboard focus |
| `ui.rule()`, `ui.gap()` | In a title item's card: a divider, and a row's free room |
| `corgi.ui` | The same element builders for independent overlays |
| `corgi.refresh()` | Coalesce a refresh of this trick's agent UI hooks |
| `await corgi.focus(agent)` | From a button callback, select an agent in the viewer that pressed it |
| `await corgi.message(agent, text)` | Prompt an agent as `corgi message` does; resolves to `{ delivery, queued }` |
| `await corgi.send(agent, text, { enter })` | Type literal text into an agent's pane as `corgi pane send` does |
| `corgi.draw(key, view)` | Insert or replace a named overlay |
| `corgi.draw(key, { kind: "title", … })` | Show one short item in the sidebar title row, with an optional card |
| `corgi.clear(key)` | Remove an overlay or title item |
| `corgi.escape(text)` | Escape literal text interpolated into Markdown |
| `corgi.palette` | Theme colors and `mix(a, b, amount)` |
| `corgi.palette.identity` | Six terminal-aware categorical hues |
| `corgi.palette.map(name, colors?)` | A durable async mapper from stable keys to palette colors |
| `corgi.brand.of(name)` | A provider or program's `{ name, color, icon }` |
| `await corgi.get(key, fallback)` | Read saved JSON; use the fallback for an absent or null value |
| `await corgi.set(key, value)` | Durably save a JSON value |
| `await corgi.delete(key)` | Durably delete a saved value |

Drawing and registration calls are synchronous. Storage calls return promises;
await writes whose success matters. `register` may be async and finishes before
the initial events arrive. Register all callbacks before it finishes. A trick
with no callbacks can draw once without subscribing to any events.

Matching metadata callbacks run in registration order, one at a time, including
awaited work. UI callbacks run afterward for the changed agent, receiving
`{ event, agent, previous, ui }`. Multiple registrations add listeners;
one registration never replaces another. An exception or rejected callback
stops that trick and clears its drawings. `console.log` goes to diagnostics.

## Events

Use an event name, an array, or omit the names for the metadata default:

```js
export function register(on, corgi) {
  on("agent.changed", ({ agent }) => { /* observe the agent */ });
  on(["snapshot", "hook"], event => { /* inspect these events */ });
  on(event => { /* every metadata event */ });
}
```

Corgi subscribes the trick process only to the events its callbacks need, plus
agent-removal notifications for cleanup. UI hooks automatically subscribe to
`agent.changed` and `agent.removed`; they do not subscribe to transcripts.
Conditions on provider, account, state, or other fields are ordinary code
inside the callback.

| Event | Contents |
| --- | --- |
| `snapshot` | `agents` and `workspaces`, initially and when observed metadata changes |
| `agent.changed` | `agent` and `previous`; initial agents have `previous: null` |
| `agent.removed` | The last `agent` record after it leaves the runtime |
| `hook` | Normalized `kind`, `tool` name, `provider`, and associated `agent` or `null` |
| `transcript` | Opt-in: `agent`, provider JSON `record`, and `truncated` |

`"metadata:*"` expands to the first four events. `"*"` is an error, including
inside an array. Transcripts must be named explicitly:

```js
export function register(on, corgi) {
  on("transcript", ({ agent, record, truncated }) => {
    if (truncated || agent.provider !== "claude") return;
    // Inspect the provider's record and update an overlay, counter, etc.
  });
  // Metadata too: on(["metadata:*", "transcript"], event => { ... });
}
```

Transcript events reuse Corgi's existing reader. They contain complete new
records observed after the reader's initial history, without replaying the
whole conversation. A record over 32 KiB becomes `record: null, truncated: true`;
the existing reader discards records over 1 MiB. Only attached pane and
headless agents with readable transcripts are included. This is an observation
stream, not a lossless transcript archive. Nothing adds a second file watcher
or rereads a transcript for each trick.

Pane terminal content, screen buffers and images are never sent. Metadata hook
events omit prompts, tool inputs and tool outputs. Transcript records can
contain that information, but only for explicit transcript subscribers.

An agent has `id` (`pane:3` or `headless:2`), `provider`, `account`, `workspace`,
`session`, `name`, `state`, `attention`, `activity`, `env`, and `completed`.
`completed` is a decimal string counter; use `BigInt` to compare it. Pane and
headless agents share the same resolved account metadata. Select a headless
profile with `corgi headless start PROVIDER PROMPT --account DIR`.
Workspace records have `id`, `name`, and `cwd`.

`agent.env` contains that agent's `CORGI_` variables as public metadata, captured
when its process is discovered or launched. Other variables, including provider
API keys, are omitted. Snapshots keep at most 128 entries and 32 KiB; entries
larger than 4 KiB are omitted. Treat this namespace as visible to installed
Tricks, including any secrets deliberately placed under it.

The initial subscription supplies a snapshot and/or initial `agent.changed`
events when registered. Events carry `at` (Unix milliseconds) and `seq`
(a daemon-local decimal string). Gaps are normal with filtering. Metadata
updates coalesce to at most ten batches per second, and further while a
callback runs: a newer snapshot, or a newer change to an agent, replaces one
still waiting, keeping its `previous`. Hooks and opted-in transcript records
arrive as observed and wait in order. There is no replay or exactly-once
delivery across restarts.

## Drawing hooks

```js
export function register(on, corgi) {
  on("ui:agent.sidebar", ({ agent, ui }) => {
    const brand = corgi.brand.of(agent.provider);
    ui.color(brand.color);
    ui.append(`Work !(${brand.icon})`);
  });

  on("ui:agent.popover", ({ agent, ui }) => {
    ui.append(corgi.escape(agent.account?.name ?? "Unresolved account"));
  });

  on("ui:agent.pane", ({ agent, ui }) => {
    if (agent.attention !== "needs_input") return;
    ui.color(corgi.palette.warm);
    ui.append("**Waiting for you**");
  });
}
```

Each hook starts with an empty patch over Corgi's existing drawing. `ui.color`,
`ui.marker`, and `ui.append` record changes; they never replace the whole UI.
Multiple handlers for the same site compose in registration order. Later colors
win, and appended text joins with a space. Each trick owns its own patch.
Doing nothing removes that trick's previous patch for that agent and site.
Use `ui` only during its callback, including awaited work.

| Hook | `color` | `marker` | `append` |
| --- | --- | --- | --- |
| `ui:agent.sidebar` | Agent name and added text | Sidebar rail | Beside the name |
| `ui:agent.popover` | Card title and added text | Card border | Footer inside the card |
| `ui:agent.pane` | Added text | Small marker at the pane's top left | Small overlay at the pane's top right |

Headless agents have sidebar rows and popovers but no pane. A pane hook never
reads or rewrites the terminal's own content. All drawings clip to their site;
logos stay below later cards and menus. Drawings never take focus on arrival. Buttons accept clicks and explicit
keyboard focus; other content leaves input alone. Small windows may omit
content that does not fit. Sidebar additions have one row, popover additions
have up to four, and pane/global cards have up to twelve. Buttons that cannot
fit completely are hidden and cannot be pressed.

UI hooks run once for each initial agent and again when that agent's metadata
changes, after metadata handlers finish. Their patches are cached; a terminal
redraw, resize, hover, or theme change never calls trick code. Identical patches
send no update. Button callbacks run in the same serial queue as metadata callbacks. After a
button finishes, Corgi refreshes this trick's agent UI hooks, so a saved account
color applies to every matching agent. Use `corgi.refresh()` when a metadata
callback changes shared state that other agent drawings depend on. Requests
coalesce. Use `corgi.draw` to update independent overlays.
`metadata:*` selects metadata callbacks, not UI hooks.

Inline Markdown supports `**bold**`, `*italic*`, literal backtick code, backslash
escapes, and `!(brand-reference)` icons. Formatting is deliberately shallow,
without nested markup. Unknown or unfinished markup stays literal. Icon
references resolve only bundled assets and provider glyphs; no files, URLs,
HTML, or image downloads. Use `corgi.escape(agent.name)` when interpolating
literal metadata. Inline text is limited to 512 UTF-8 bytes and 16 pieces;
terminal controls and newlines are rejected.

For an independent card, use the same text format with newlines:

```js
corgi.draw("status", {
  kind: "overlay",
  anchor: "top-right",
  color: corgi.palette.warm,
  text: "**2 waiting for you**\nReview API changes",
});
```

Overlays support all four corner anchors; `top-right` is the default. They
stack inside the pane area, below built-in dialogs and menus. Clear one with
`corgi.clear("status")`. Replacing one preserves its position. Keys are local
to a trick; `ui-` keys are reserved for drawing hooks. There is no animation clock. Layout and button hit testing run in the viewer;
trick callbacks never run for terminal frames.

## Small layouts and buttons

Keep the original Corgi UI and append only what you need:

```js
export function register(on, corgi) {
  on("ui:agent.popover", ({ agent, ui }) => {
    const brand = corgi.brand.of(agent.provider);
    ui.append(ui.row(
      ui.icon(brand.icon),
      ui.text("**Ready to inspect**", brand.color),
      ui.button("Open", () => corgi.focus(agent)),
    ));
  });
}
```

Rows put one space between children; columns stack without gaps. Strings and
button labels use the same bounded inline Markdown as `append`. Use
`corgi.escape` for literal metadata. Builders produce ordinary descriptions;
there are no imports, classes, component registration, `next`, or callbacks
running during native rendering. Text and layouts stay read-only; button
callbacks stay inside the trick process.

An independent card can compose the same elements. Update it explicitly after
changing its state:

```js
export async function register(on, corgi) {
  const ui = corgi.ui;
  let count = await corgi.get("count", 0);
  const draw = () => corgi.draw("counter", {
    kind: "overlay", anchor: "bottom-right",
    content: ui.row(
      `${count} clicks`,
      ui.button("Add", async () => {
        await corgi.set("count", count + 1);
        count++;
        draw();
      }),
    ),
  });
  draw();
}
```

Use either `text` or `content` in an overlay, not both. `color` supplies a
default for otherwise uncolored text. Empty content can be cleared with
`corgi.clear(key)`.

Click a button, or use **prefix U** in the Corgi shortcut preset (`Ctrl+B U`
by default), then **Tab / Shift-Tab**, **Enter / Space**, and **Esc**. The
`corgi action tricks` command focuses buttons with any preset. Arrow keys also
move between them. A popover with controls stays anchored while the pointer
moves into it. Built-in menus and dialogs take precedence; covered or clipped
buttons cannot receive input. Keyboard focus stays on the same button slot
when its drawing updates. A slot is the button's position unless you name it:
`ui.button("Disable", stop, { slot: machine })` keeps focus on that machine's
button when rows above it come and go. Names have up to 39 letters, digits and
`_.-`, and differ within a drawing (`DuplicateSlot`).

`corgi.focus(agent)` accepts an agent object or its `pane:N` / `headless:N` ID.
It is only available during a button callback, including its awaited work.
It selects that agent using Corgi's normal navigation, in the viewer that
pressed the button. Other viewers keep their focus. Headless agents use the
existing headless-agent selection behavior.

`corgi.message(agent, text)` and `corgi.send(agent, text, { enter })` take an
agent object or its ID too, and work outside button callbacks. `message` uses
the agent's own channel when one reaches it, and otherwise types the text and
presses Enter. It resolves to `{ delivery, queued }`: `delivery` is
`"message"` or `"typed"`, and `queued` says the agent was mid-turn. It fails as
the CLI does, for example with `AgentBlocked` rather than type into an agent
that is waiting on a prompt, or `DeliveryUnknown` when the agent may have the
message: check before sending it again. `send` types into the pane, as a paste
when the program asked for one, and presses Enter only with `enter: true`.
Headless agents have no pane, so `send` rejects them with `NoPane`. Text must
fit in 63 KiB once JSON-escaped (`TextTooLong`). Both act at once: guard event
handlers so one change can't prompt an agent twice. While a callback has one
of these calls pending, its five-second clock stops, for up to 30 seconds of
waiting in all. A call it doesn't await, or one from a timer it started, counts
while the callback runs. Later events wait their turn meanwhile: a newer
snapshot or change to an agent replaces one still waiting, but hooks and
transcript records queue up, and past 256 waiting events or 1 MiB the trick
stops.

Drawings own their callbacks. Replacement, removal, agent disappearance,
crash or reload retires old controls; stale presses are ignored. Identical
drawings send no update, while their callbacks receive the latest captured
state. Each tree has at most 128 nodes (256 in a card) and eight levels of nesting,
within the existing total UI budget. Button work has the same five-second deadline,
CPU, memory and queue limits as event callbacks.

This version supports text, icons, rows, columns and buttons. Text inputs,
scroll containers and replacement of whole Corgi regions are not exposed.

## Title items

A trick can keep one short item in the sidebar's title row, just left of
`[ + ]`: a recording dot, a sync state, a build light. It stays in view
whatever the viewer shows and covers no terminal content.

```js
export async function register(on, corgi) {
  let lit = await corgi.get("lit", true);
  const draw = () => corgi.draw("dot", {
    kind: "title",
    text: lit ? "●" : "○",
    color: lit ? corgi.palette.hot : corgi.palette.faint,
    press: async () => {
      lit = !lit;
      await corgi.set("lit", lit);
      draw();
    },
  });
  draw();
}
```

`text` is one line of the same inline Markdown as other trick text; pass
`spans` instead for structured text, not both. `color` is the default for
uncolored text, and an item without one is muted gray. `press` is optional
and runs like a button callback, in the trick's queue with the same deadline,
and may call `corgi.focus`. Replace the item under the same key to update it;
`corgi.clear(key)` removes it. Instead of `press`, an item can have a
[card](#cards-for-title-items).

An item is one line of 1 to 4 cells; a brand icon counts as two. A trick holds
one title item at a time, counted with its other drawings. `corgi.draw` throws
`TitleTooWide` for a wider item, `InvalidTitle` for an empty or multi-line one
or one with `content`, `AmbiguousDrawing` for both `text` and `spans` or both
`press` and `card`, and `TitleExists` for a second key while the first item is drawn.

Items from several tricks sit side by side in trick ID order, the first nearest
the title. Each takes its width and one blank cell. When the row runs out of
room, the "workspaces" title shortens first, down to "work…", then items drop
whole, last first; an item is never cut. With the workspace scope selector shown,
items go between it and `[ + ]`: the title shortens the same way and the
selector moves left with it, keeping its width. `[ + ]`, `<` and the corgi badge
never move.

Click anywhere on an item to press it or open its card. **prefix U** focuses title items first,
shown in reverse video, then the other trick buttons. Items stay drawn but take
no input while a built-in menu or dialog is open or the sidebar is dimmed.

A viewer's title row shows the items of the daemon it attached to first, even
while it shows another machine, and pressing one doesn't switch machines.
Tricks on other machines' daemons keep their overlays and decorations but
don't reach this row. While that first connection is down, the row shows no
items; they return with the daemon's next update. Until that daemon knows the
viewer, as when it started on another machine or lost its link while away, the
items show but take no press.

## Cards for title items

A title item can open a card below its symbol, for details or a question. The
trick describes the content. Corgi draws the frame, opens and closes the card,
and handles its keys. Like the item, it works whichever machine the viewer shows.

```js
export function register(on, corgi) {
  const { ui, palette } = corgi;
  const waiting = [{ id: "contact-1", from: "trurl" }];
  const answer = allowed => {
    const { from } = waiting.shift();
    console.log(from, allowed ? "allowed" : "refused");
    draw();
  };
  const draw = () => {
    const [question] = waiting;
    corgi.draw("contacts", {
      kind: "title",
      text: question ? `⇄${waiting.length}` : "⇄",
      color: question ? palette.warm : palette.faint,
      card: {
        title: question ? "First contact" : "Contacts",
        note: question && `1 of ${waiting.length}`,
        open: question?.id,
        content: question
          ? ui.column(
              ui.row(ui.text("From", palette.faint), corgi.escape(question.from), ui.gap(), "as reported"),
              ui.rule(),
              ui.row(
                ui.button("Allow", () => answer(true), { slot: "allow" }),
                ui.button("Refuse", () => answer(false), { slot: "refuse" }),
              ),
            )
          : "Nobody is waiting.",
      },
    });
  };
  draw();
}
```

| Field | Meaning |
| --- | --- |
| `title` | One line of inline Markdown, in bold |
| `note` | Optional short text at the right end of the title line |
| `content` | A string, or the usual rows, columns, text, icons and buttons |
| `open` | Optional name of the question the card asks, 1 to 80 characters |

In a card's content, `ui.gap()` takes the free room of its row, so what follows
ends at the right edge, and `ui.rule()` draws a divider in a column. Neither
works in other drawings (`InvalidElement`).

**Opening.** Resting the pointer on the symbol for a second shows the card while
the pointer stays on either. A click on the symbol holds the card open and gives
it the keyboard: arrows move between buttons by row, Tab and Shift-Tab go through
all of them, Enter or Space presses, and Esc, `×`, the symbol or a click outside
closes it. **prefix U** gives the keyboard to a card that already shows;
otherwise it focuses the symbol, and Enter opens the card.

**Questions.** While `open` is set, the card is open by itself in every viewer,
without taking the keyboard. Closing it dismisses that question in that viewer,
also across reloads of the trick; hover or a click still shows it. A different
`open` opens the card again. Keep `open` set until the question is settled, even
while the card shows something else, then drop it: the card closes unless the
user already held it before the question came.

For a second after a question appears, changes or goes, the card ignores
presses, so a click meant for the old content can't answer the new one. A trick
can't tell whether its card is open, since viewers differ.

One card shows at a time, and another trick's question waits its turn. Corgi's
menus and dialogs come first; a question comes back after them. When the title
row has no room for the symbol, a question opens at the top left of the panes.

A card has room for 72 cells and 20 lines, the title's included. Corgi doesn't
wrap text. In a narrow window it shortens the longest text in a row, then moves
buttons to the next line; it never leaves one out. A card taller than the window
scrolls with the wheel and with the focused button.

`corgi.draw` throws `InvalidCard` for a card without a `title` or `content`, or
with a `title`, `note` or `open` it can't use.

## Palette and branding

`corgi.palette` exposes `bg`, `surface`, `selected`, `line`, `faint`, `muted`,
`text`, `strong`, `accent`, `warm`, and `hot`. Use `accent` for work and focus,
`warm` for attention, and `hot` for failures. `mix(a, b, amount)` blends toward
`b` by 0–100 percent, defaulting to 50. Mixes are limited to four nested levels.

For categories, `corgi.palette.identity` uses six terminal-aware hues. Auto
follows each viewer’s ANSI palette and adjusts contrast against its background,
with Corgi colors as a fallback. It never assigns code-highlighting roles.
`corgi.palette.syntax` remains available for explicit code styling and exposes syntax
colors, including `string`, `keyword`, `type`, `number` and `property`.

`const color = corgi.palette.map("accounts")` creates a mapper using the identity
palette. `await color(key)` returns a color, durably assigning a slot on first use.
The key can be a string, finite number, boolean, null, or an array of those values.
Use `agent.account.id` for accounts; skip unresolved accounts.
The editor labels accounts with their provider and login email when known,
falling back to the profile name. Labels do not change the saved mapping keys.
Distinct keys take successive slots, cycling after the palette is exhausted.
Existing assignments never move when other keys appear or disappear.

Settings → Tricks groups each Trick with its palettes and a preview of their
colors. Shared palettes appear under each Trick that uses them. Open a palette
to choose Automatic (the Trick’s default), Terminal, or an explicit fixed
[D3 categorical scheme](https://d3js.org/d3-scale-chromatic/categorical): Tableau 10,
Set 2, or Paired. Automatic uses the terminal by default. Pick an entry
to change its color, choose Automatic to remove its override, or reset all
overrides. Type a CSS color name, hex value, RGB, or HSL expression in the
color picker to use an exact custom color. Fixed schemes and custom colors are
opt-in. Changes repaint running Tricks without restarting their code.
No settings UI is needed in the Trick.

![Palette choices with terminal-aware Automatic selected](images/tricks-palette-schemes.png)

![Corgi's palette editor with account colors](images/tricks-palettes.png)

Names are private to the Trick and current Corgi environment by default.
Prefix a name with `globals.` to share assignments and overrides across all
Tricks and all Corgi environments:

```js
const color = corgi.palette.map("globals.accounts");
```

Global palettes live in Corgi's base state directory; local palettes live beside
that runtime's settings. Global updates are locked and atomically saved, and
other running environments notice edits through a directory watch. A shared
palette keeps the colors it was created with: later callers can omit the color
array to use it, or supply the same array. A conflicting array is rejected.

The CLI offers the same editor to people and agents:

```sh
corgi tricks palette list --json
corgi tricks palette show account-colors/accounts --json
corgi tricks palette colors globals.accounts auto
corgi tricks palette colors globals.accounts set2
corgi tricks palette set globals.accounts 'my-account-id' steelblue
corgi tricks palette set globals.accounts 'my-account-id' '#cc8844'
corgi tricks palette reset globals.accounts 'my-account-id'
corgi tricks palette reset globals.accounts
```

Use `TRICK/NAME` for a private palette and `globals.NAME` for a global one.
`KEY` is a string; add `--key-json` for a number, boolean, null, or array.
`set` can create a palette and key before a Trick runs, using the default
identity palette. `colors` accepts `auto`, `terminal`, `tableau10`, `set2`,
`paired`, or a JSON color array; user selections survive Trick reloads. Colors
accept CSS names, hex, RGB/HSL, theme tokens, `terminal.HUE`, `brand.NAME`,
`syntax.NAME`, or a JSON color expression. Translucent colors are rejected. `--json` returns structured replies.
Reset removes overrides and preserves the key's automatic slot.

Authors can pass a preset name (`"terminal"`, `"tableau10"`, `"set2"`, `"paired"`)
or any nonempty array of colors to make a custom palette. For example,
color workspaces with a smaller palette:

```js
export function register(on, corgi) {
  const p = corgi.palette;
  const workspaceColor = p.map("workspaces", ["steelblue", "#f28e2c", "#76b7b2"]);
  on("ui:agent.sidebar", async ({ agent, ui }) => {
    ui.marker(await workspaceColor(agent.workspace));
  });
}
```

These are color references, resolved by each viewer in its current theme.
Hold them in a variable, save them in KV, or mix them once during registration;
changing the theme still recolors the drawing. `#RRGGBB` remains available for
fixed custom colors.

Mappers cache repeat lookups; new assignments commit before drawing. Slots and
overrides survive reload, handoff and restart. Limits: 16 mappings per Trick,
256 keys per mapping, 32 colors per palette, 1 KiB per encoded key and 64 KiB per
palette file. Palette storage is separate from the Trick’s KV; earlier local
`palette.*` KV assignments are imported on first use. Failed writes do not consume
a slot. Changing a local palette’s colors recolors automatic slots while keeping
user overrides.

`corgi.brand.of(agent.provider)` returns a display `name`, readable `color`,
and an `icon` string to interpolate into inline Markdown:

```js
export function register(on, corgi) {
  on("ui:agent.sidebar", ({ agent, ui }) => {
    const brand = corgi.brand.of(agent.provider);
    ui.color(brand.color);
    ui.append(`!(${brand.icon})`);
  });
}
```

The helper uses Corgi's existing provider names, glyphs and logo assets.
Aliases work: `codex` uses the OpenAI mark, and `python3` uses Python's.
Program brands such as `git`, `docker` and `bun` work too. Brand colors adjust
for readable contrast in each viewer's theme. Unknown names return neutral
text and `?`; providers without a logo use their existing glyph.

On terminals supporting Kitty graphics, inline icons use the same cached logos
as tabs. Elsewhere they show text glyphs. Logos occupy two cells, clip as a
unit, and stay beneath menus and dialogs. They share the viewer's existing
image cache, so a trick sends only a small reference, never image bytes.

## State and resources

Code is the source of truth for fixed preferences. For preferences changed
at runtime, save a small JSON map keyed by `agent.account.id`.
For counters, read once in registration and save after each change:

```js
export async function register(on, corgi) {
  let count = await corgi.get("count", 0);
  on("agent.changed", async ({ agent, previous }) => {
    if (!previous || agent.session !== previous.session ||
        BigInt(agent.completed) <= BigInt(previous.completed)) return;
    await corgi.set("count", ++count);
  });
}
```

KV is scoped to manifest `id` and runtime, beside the settings at
`<settings.json>.tricks/<id>.json`. Atomic private writes are fsynced before
resolving. KV survives trick reload, daemon handoff, cold restart, and
uninstall/reinstall. Different environments have separate stores. Changing
an ID starts another store. Invalid stores stop startup and remain untouched.

Drawings and ordinary variables are ephemeral; registration rebuilds them on startup.
Exiting, disabling, removing, or failing a trick clears its drawings and kills
its process group. Failures stay stopped until `corgi tricks reload`;
`corgi tricks list` shows the reason. Diagnostics go to `server.log`.

Idle tricks block on input; callbacks run only when subscribed events arrive.
The daemon samples trick processes and their children once a second, independent
of trick code. Defaults are 128 MiB combined resident memory, eight processes,
and 10% of one CPU core with a one-second CPU burst allowance. Exceeding a
budget stops the trick. These are sampled watchdog limits; brief peaks can
exceed them between samples. This is trusted local code running with your
permissions, not an OS sandbox. The Trick process inherits `CORGI_` variables
and basic runtime variables (home, path, locale, timezone, terminal and temporary
directory), rather than the daemon's full environment. This does not restrict
file, process, network or Unix socket access. Async registration and each
event's callbacks have five seconds to finish.

Queues are bounded to 256 events / 1 MiB in the runner and 1 MiB in the daemon
pipe. Per trick: 256 callbacks, 256 drawings and 64 KiB total UI state, 64 KiB per command and
KV file, 12 lines per overlay, 16 spans per line, 512 UTF-8 bytes per span,
one title item of at most 4 cells, 72 cells by 20 lines per card.
More than 1,000 commands/second or 64 KiB/second stderr stops the trick. At most
16 installed folders run. Process and host-side limits also apply to raw
JSONL programs.

## More examples

- [Provider flair](../examples/tricks/provider-flair/main.mjs): colors names
  and appends its brand icon, adds a popover account note, and shows a pane
  overlay while the agent waits for input.
- [Account palette](../examples/tricks/account-palette/main.mjs): adds color
  buttons to the existing agent popover. Choices persist by account ID
  and recolor every matching sidebar row, including future agents.
- [Attention radar](../examples/tricks/attention-radar/main.mjs): a snapshot
  becomes a card with buttons to select agents waiting for you, cleared when they resume.
- [Completion jar](../examples/tricks/completion-jar/main.mjs): observes
  completion changes, saves a counter, and draws stars with a Reset button. Initial events do not
  double-count completions on reload. It counts observed finished turns,
  including interruptions and failures, rather than providing an audit log.

## Raw JSONL

Other languages can use `command = ["python3", "main.py"]` instead of `entry`.
It is an argv array launched directly, without a shell. Raw programs own their
stdin/stdout JSONL loop; stderr is for diagnostics. Only raw command manifests
accept optional `[subscribe]` and `[config]` tables. The initial message is
`{"event":"ready","version":2,"config":{},"kv":{}}`. Raw programs default
to no events until they subscribe.

| Operation | Fields |
| --- | --- |
| `subscribe` | `events` (string or array), optional `where` |
| `ui.set` | `key`, `view` |
| `ui.remove` | `key` |
| `ui.focus` | `viewer` from a press event, `agent` ID |
| `agent.message` | `agent` ID, `text`; replies `{ delivery, queued }` |
| `agent.send` | `agent` ID, `text`, optional `enter` (default false) |
| `kv.get`, `kv.delete` | `key` |
| `kv.set` | `key`, `value` |
| `palette.define` | `name`, optional `colors` array |
| `palette.assign` | `name`, `key` as a JSON-encoded string |

Add a string or integer `id` for a reply:
`{"id":"save","ok":true,"result":null}` or
`{"id":"save","error":"StoreTooLarge"}`. Commands without IDs omit success
replies; errors still arrive with `id: null`. Failed commands leave prior
state intact. Subscriptions replay initial metadata before their reply.
Raw subscriptions and decorations accept exact-match `where` selectors for
`id`, `provider`, `account`, `workspace`, `session`, and `state`. The `account`
selector compares `agent.account.id`. Fields combine
with AND. Snapshot agents are filtered; a change matches either its current
or previous agent so a consumer sees it leave a filter. Unassociated hooks
match provider-only filters. Replacing a raw subscription replays its initial
metadata. In code tricks, express these conditions directly in callbacks.

Raw drawings remain structured, so other languages need no Markdown parser.
An overlay has `kind: "overlay"`, optional `anchor`, and `lines` of spans.
A span has `text` and optional `color`, `bold`, `italic`, or an `icon` brand name.
An agent patch has `kind: "decorate"`, `where: { id: "pane:3" }`, optional
`surface` (`sidebar`, `popover`, or `pane`; default `sidebar`), `color`, `marker`,
and a `suffix` span array. The wire name `suffix` holds appended content
on all three sites; code authors use `ui.append`. Use agent IDs for popover and
pane patches. Raw programs replace/remove their own patches as metadata changes.
A title item has `kind: "title"`, a `spans` array forming one line of 1 to 4
cells, optional `color` for uncolored spans, and optional `action` and `slot`
following the button rules below. It fails with `TitleTooWide`, `InvalidTitle`
(empty, or with `content`, `lines`, `children` or `anchor`) or `TitleExists`
(a second key while one is set). Instead of an `action` it can have a `card` with
`title` and optional `note` span arrays, an optional `open` string and a
`content` tree, which may also use `{kind:"rule"}` in columns and `{kind:"gap"}`
in rows. A new question needs new action IDs for its buttons:

```json
{"op":"ui.set","key":"dot","view":{"kind":"title","spans":[{"text":"●"}],"color":"hot","action":"toggle-1"}}
{"op":"ui.set","key":"ask","view":{"kind":"title","spans":[{"text":"⇄1"}],"card":{"title":[{"text":"First contact"}],"open":"contact-1","content":{"kind":"button","spans":[{"text":"Allow"}],"action":"allow-1"}}}}
```

Both drawing kinds accept an optional `content` tree: `{kind:"text", spans}`,
`{kind:"row"|"column", children}`, or `{kind:"button", spans, action}`. An
optional button `slot` identifies its keyboard position across updates.
Use unique action IDs per drawing revision: at most 80 ASCII characters,
with slots at most 120, leaving room for the daemon's namespace. A press delivers
`{event:"ui.press", action, viewer}` directly to the owning process, independent
of metadata subscriptions. This is a control event, not part of `metadata:*`.
The daemon namespaces action IDs per process instance and checks that a
control still exists before delivering it. On the viewer wire, the optional
rich content and the capability-advertised `tricks.press` operation are
additive; older viewers may omit drawings they do not understand.

Raw palette clients define a mapping before assigning keys. Both operations
return `{version:1, revision, colors, scheme, owners, keys, overrides}`; `keys` holds encoded
JSON values and `overrides` holds a color or `null` for each slot. An automatic
color uses a slot from `scheme ?? colors`. `scheme` is a nullable user-selected
color array; `owners` records the Tricks that have registered the palette. User edits deliver
`{event:"palette.changed", name, state}` to registered consumers, independent
of subscriptions. Keep the latest revision and redraw affected UI. Code Tricks
handle this automatically.

The core is [trick_runner.ts](../src/trick_runner.ts) (registration and dispatch),
[tricks.ts](../src/tricks.ts) (contract), [trick_host.ts](../src/trick_host.ts)
(processes/events/KV), [trick_budget.ts](../src/trick_budget.ts) (watchdog), and
[trick_ui.ts](../src/trick_ui.ts) (drawing), [trick_card.ts](../src/trick_card.ts) and
[trick_card_state.ts](../src/trick_card_state.ts) (title items' cards), with
[trick_style.ts](../src/trick_style.ts) providing palette and brand references.
[trick_palette_store.ts](../src/trick_palette_store.ts) owns durable allocation,
overrides and cross-environment updates.
Tricks protocol 2 adds normalized account objects and public environment metadata;
version 1 programs using account strings must use `account.id` instead and skip
unresolved accounts. Saved assignments using old account keys need remapping to
the new IDs. Manifest and KV formats remain at version 1. Runtime protocol 5 and
viewer protocol 4 remain unchanged: new management operations are capability-advertised,
and viewer drawings are optional. Title items are one more drawing kind on the
viewer wire, sent after the others; older viewers omit them. `session.snapshot`
replies add an optional `tricks` list, so a viewer polling its first machine
without a stream still gets that daemon's title items; older peers ignore it.
Palette files use version 1. State revision `904e5f6a3ee6` records account identities and public agent environment metadata, defaulting to `null` and `{}` when absent. Upgrades and downgrades preserve other saved metadata; older readers ignore these added fields. Checkpoints and handoffs carry no running Trick state; programs rebuild it from KV and palette files.
