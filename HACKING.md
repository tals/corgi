# Working on Corgi

## Get running

Install Bun. The first build downloads the pinned Zig 0.17.0, and the
ghostty-host that screenshots run in, into `.tools`.
Start in an isolated environment:

```sh
./go.ts --env dev
```

This builds `dist/corgi` and starts or attaches to the named runtime. Its
preferences and recovery state persist; it keeps its own `config.json` too,
under `CORGI_ENV_DIR`, so your shortcuts and theme stay out of it. `--temp` gives each invocation fresh
Corgi state and stops your older temporary runtimes, including their panes and
agents. Use `--temp --no-kill` to keep them. Detaching leaves either runtime
running. Provider accounts and import sources are still shared. Use a sandbox
for fake agents.

Plain `./go.ts` uses the main environment and stops your other Corgi daemons.
`--no-kill` skips this cleanup too.
Inside a named environment it keeps that environment. Run environment-switching
commands from an outer terminal; `./go.ts --help` describes the options.

## Architecture

For user-facing text, see [the translation workflow](locales/README.md).
`bun run i18n extract` updates the four language catalogs; `bun run i18n
generate` refreshes the committed runtime and installer output. While you
hack, builds and typechecks regenerate that output themselves and only warn
about missing translations, which show in English. Handle them before you
publish a PR: CI builds and typechecks with `--ci` (implied by `CI=1` or `CI=true`),
which fails on them.

The daemon owns processes, PTYs, workspaces and conversations. Viewers compose
the UI from snapshots and terminal surfaces; each keeps its own focus, menus,
scroll position and selection. CLI and viewer mutations use the same commands.

| Concern | Start here |
| --- | --- |
| Daemon and shared state | [server.ts](src/server.ts), [runtime.ts](src/runtime.ts), [session.ts](src/session.ts) |
| Viewer and actions | [controller.ts](src/controller.ts), [action.ts](src/action.ts), [viewer_protocol.ts](src/viewer_protocol.ts) |
| Provider observations | [harness overview](docs/agents_overview.md), [conversations.ts](src/conversations.ts) |
| Native terminal, PTYs and rendering | [native/](native/), [native_bridge.ts](src/native_bridge.ts) |
| Persistence and handoff | [persist/](src/persist/) |

Shared layout contains arrangement, not viewer navigation. A pane takes the size
requested by its most recently active viewer; hidden panes retain their size.
Background workers return observations for the daemon to validate and apply.
Keep application policy in TypeScript and the native boundary small.

Pane hibernation reuses recovery's dormant terminal and resume hint. Workspaces
carry an optional `archived` flag and `archive_summary`, capturing agent states
and program counts before stopping. Archived panes keep `manual_resume` so
waking and cold recovery prefill the restore command without running it.
A non-agent program archiving finds running is kept as `manual_command`,
apart from the pane's launch, and is dropped once anything runs there, so an
agent started later resumes as itself.
Older saved state defaults these to false/null; archived panes also imply
manual resume.
Viewer protocol 4 requires wake-on-entry: a viewer records selection changes
while panes are awake too, so a selected pane becoming dormant cannot wake
itself. Older viewers must reconnect with the matching binary. The CLI and
session commands share the same lifecycle operations; see
[hibernation and archiving](docs/workspaces.md#hibernate-panes-and-archive-workspaces).

Remote daemon connectivity lives in `daemon_transport.ts`, separate from RPC,
session resume, and the controller's asynchronous task queues. Machine setup
records the bundled `corgi-remote-bridge` executable's path. SSH invokes that
native helper directly: attachments do not start Bun on the remote host. The
helper relays stdin/stdout to the daemon's Unix socket with bounded independent
buffers. A local socket adapter preserves the interface used by RPC and preview
clients. Old saved profiles without a bridge path retain dedicated SSH socket forwarding;
remove and add the machine again to discover the helper.

Viewer workspace and pane references are branded strings in `viewer_ref.ts`,
such as `7/w42` and `7/p9`. Machine IDs are unique within the viewer process
and survive reconnects; the controller resolves their owner through its
registry. Sidebar rows, selections and cards carry the same qualified workspace
ID, including for local workspaces. Daemon snapshots and persisted machine
caches keep their local numeric IDs; only local IDs cross the owner's connection.
Agent targets use the same qualified strings (`7/p9` for a pane, `7/h3` for a
headless session). Agent history, hover and rename carry the ID itself. Headings
keep their section or worktree context separately; an agent shown in two checkouts
still has two display rows. `machineAgents` reads and annotates daemon-local rows;
`agentRows.qualify` qualifies them once for the shared sidebar. The CLI and saved agent
ordering continue to use daemon-local IDs.
Background worktree scans do not mark that workspace as read.
`action.ts` derives action names and argument types from its command table.
Executable workspace actions require a qualified target. Saved bindings and CLI
input use `action.Template`; `invoke` binds their numeric or current-workspace
selector to an owner before dispatching an `action.Action`. Clicks already carry
a qualified target and dispatch directly. Viewer-local IDs are not saved as
shortcuts. Saved IDs and CLI target syntax are unchanged.
The optional `worktree_detail` on `session.snapshot` requests these scans before
a viewer has opened on that daemon. Older daemons ignore the new field; both
ends need this change for background details to refresh. Saved IDs and CLI
target syntax are unchanged.

Normal stdio attachments and CLI commands share a private Corgi OpenSSH master,
with ten minutes of idle persistence. Bulk image uploads, explicit machine
checks, manual retries, and recovery probes use independent connections. Closing
an attachment closes its channel, not the shared master. A stalled remote shows
its age and pauses input. Successful application round trips adapt the stall
budget (4–30 seconds); a fresh connection is tested after twice that budget,
before the old path times out. Initial SSH/hello has a separate 30-second budget. Retry and pause cancel both ordinary startup and recovery probes. Application
health, replay, and fresh-screen fencing remain in `machine_connection.ts`; the
render loop never awaits a remote request or SSH teardown.

The optional `bridge` path is additive in the version 1 machine catalog and
remote-info response. Runtime/viewer protocols and checkpoint/handoff formats
are unchanged; the bridge forwards their existing bytes.

Machine add/check select the invoking build for the remote installation, in
either direction and across branches. Setup keeps the canonical executable,
managed launcher and release history. Signed releases use the local update
trust; development artifacts match by source identity, without Git ancestry.
Cross-platform development setup requires a matching `dist/corgi-<target>` and
its build metadata; `./go.ts` builds that target automatically when needed.
Setup never installs a remote build onto the local machine. Transfers and RPCs
have deadlines.

Daemons from the branch-aware handoff baseline advertise `handoff: 1` in
management hello and answer `__handoff-info` with their readable state revision IDs.
The source selects the nearest common revision from its own migration lineage,
exports metadata down to it, and transfers that revision ID with the payload. The
candidate imports metadata up its own lineage before acknowledging readiness.
The fixed core travels separately: PTYs, process identities, pending input,
workspace membership and dormant/manual-resume intent cannot be changed by a
metadata migration. Every supported lineage includes the core-only baseline.
Unknown metadata can be discarded and layouts rebuilt with one tab per pane.
Headless provider clients retain their existing compatibility requirements; a
candidate must account for every active headless session before commit.

A rejected metadata import is retried once with only core. Baseline transfers
carry null metadata and bypass auxiliary migration functions in both directions.
A failed candidate leaves the old daemon running. A negotiated core handoff
never falls back to restarting shells. Update preflight and cold recovery read
the same core envelope, so a checkpoint from an unknown branch recovers its
panes without understanding that branch's metadata. Recognized metadata that
fails validation is also discarded, with a fresh runtime validating the core
before recovery starts any process. During baseline rollout,
recovery files also retain the legacy checkpoint fields for older readers.

Development launches through `./go.ts` dial each saved SSH machine and check its build in parallel. You can use a compatible remote daemon throughout a cross-build and upload. Each machine has one status row. Builds show elapsed time, and uploads show the percentage and average transfer speed. On a narrow sidebar the label shortens to keep the metrics visible. Hover over the machine for the full build target, update details, daemon version, and any mismatch with the viewer. A quick hello that matches this checkout and its deployment receipt skips setup entirely. Older peers can report their installed source during setup before a cross-build is needed. The viewer reconnects when installation reloads the daemon. An update failure has its own details and can be retried from the picker while the session stays online. Local startup waits only for the local incremental build and daemon. Remote commands and machine add/check wait for setup. Machine status and `list --all-machines` report on the existing installation.

Each dev launch installs this checkout’s build on a mismatched machine, including one updated by another checkout. Use `./go.ts --no-remote-update` to connect to the installed builds for one launch. Verified build IDs in `dist/dev-deploy/` let a matching machine skip setup on reattach. Pause or quit cancels pending builds and transfers. A helper that has started the atomic install finishes verification independently. Helpers serialize target builds and updates to the same machine.

`go.ts` uses `bun build.ts --incremental`: unchanged artifacts are reused, and
TypeScript-only changes skip Zig. The daemon reports its embedded UTC build timestamp and Git revision for reload checks. Transfers verify the executable bytes against their SHA-256. Each target keeps one artifact and native output;
the native key includes the target, native sources, build script, pinned toolchain
and SDK identity. Binaries publish by atomic rename after checking that sources
didn't change during compilation. Builds that share native output or an executable
wait for each other. A background cross-build can run alongside the local build.
Cross-building macOS needs an SDK at `.tools/macos-sdk` (the main checkout's copy
also works) or `CORGI_PROBE_SYSROOT`; the normal pinned Zig/Bun pipeline handles
the rest. The remote needs neither Bun nor a compiler.

A changed dev build takes two SSH commands on the shared connection. The first reads the installed build. The second stages the transfer, installs and verifies the executable, confirms the daemon is running it, and returns the bridge path. A receiver that advertises `delta_transfer: "rsync-zstd-v1"` sends checksums of its installed binary and receives a compressed delta. The sender needs only the new build. Older receivers and first installs receive the full executable. A failed transfer cleans up the candidate so it can be retried. The Bun port of Apache-2.0 `fast_rsync` also runs over arbitrary duplex Web streams. The installer checks the basis and candidate, verifies signed release manifests when applicable, preflights saved state, and hands off live shells. Managed installations retain their existing release-history policy.

Pane surfaces carry Kitty image placements; `viewer.image` transfers decoded
pixels in bounded chunks. [pane_images.ts](src/pane_images.ts) gives each viewer
its own image ids, clips pictures to their panes and frees images that leave
the screen. Pictures sit above text, so `render.frame` places them last, cut
around the cards and menus drawn over them, and only while their pane isn't
dimmed. This supports static RGB/RGBA and PNG images sent directly or by local
file, including Unicode placeholder placements. Ghostty resolves placeholder
cells into visible image fragments; the text surface carries blanks instead of
placeholder glyphs and diacritics. Animation, Sixel and iTerm2 image commands
are not forwarded. The host must support Kitty graphics and report its
cell pixel size. The added surface fields and cell-size hint are optional, so
wire versions and saved formats are unchanged; older viewers continue to
receive text. `./go.ts --sandbox images` shows a picture to open cards over.

Pane processes identify the emulated Ghostty terminal through `TERM_PROGRAM`,
not the daemon's original host. Outer-terminal identity hints such as
`ITERM_SESSION_ID` are removed, so programs such as omp choose Kitty graphics
rather than the outer host's protocol. `TERM` stays `xterm-256color` for
portable terminfo lookup. Already-running shells keep their old environment;
open a new pane after updating to pick up the corrected identity.

`terminal_input.ts` frames host stdin once into keys, mouse reports, control
sequences and streaming paste events. The viewer's endpoint queues retain those
events through routing and reconnects; the controller never re-frames queued input.
The standalone prompt uses the same decoder. Only the decoder owns Escape and
incomplete-sequence deadlines, and cancelling a paste destination does not reset
its stream. Legacy Escape/Alt prefixes still require a timing decision.
String replies need a recognizable header: a numeric OSC command, DCS parameters
or intermediates, or Kitty's APC `G`. Other prefixes remain legacy Alt chords.
Identified controls have a fixed deadline and briefly drain late tails; a missing
terminator cannot hold normal typing indefinitely. Only a clipboard packet, which
a slow link can take seconds to deliver, gets the long deadline; every other
string gives up within a second. Paste delimiters never expire.

`terminal_info.ts` consumes complete terminal replies and owns live terminal
state. The viewer and daemon keep its plain snapshot, including `Probe.info`,
without report formatting. `bug_report.ts` interprets that data only when a
report is requested. Its reader also accepts the older `answers` payload.
The cached terminal JSON now carries optional `info`; required wire fields and
saved formats are unchanged. Older report readers still show the common
terminal metadata but do not interpret the new measurements.

Raster drawing requires Kitty graphics support and a measured cell size.
Terminal information prefers the terminal's cell-size reply, with PTY pixels
and a window-size reply as fallbacks, and asks again on resize. Without a usable
size, the viewer keeps text and emoji fallbacks. The sidebar badge is resized
with `Bun.Image` and displayed at its native pixel size, like thumbnails and
tab icons, without terminal-specific scaling commands.

Agent-derived tab labels keep Unicode names, including emoji, while replacing
terminal controls with printable placeholders. Tabs measure and clip labels in
Ghostty display cells, keeping combining marks with their base character.
This is display-only; saved-name rules and wire formats are unchanged.

Workspace star bindings survive live handoff so a replacement conversation
cannot inherit the previous one's star during startup. Cold recovery omits
these process bindings. The optional checkpoint field `star_bindings` defaults
to an empty list for older state; checkpoint 6 and runtime protocol 3 are
unchanged, with no migration needed.

The binary bundles two native shared libraries: `corgi_term` owns Ghostty
terminal emulation, rendering, frame diffs and input encoding; `corgi_system`
owns POSIX/PTY helpers, process inspection, resource sampling, descriptor
readiness and crash reporting. Loading the system library does not initialize
crash reporting; the application enables it explicitly. `pty-exec` and
`corgi-hook` remain separate helper executables.

The viewer's [composition](src/composition.ts) keeps pane surfaces as native
terminal references while TypeScript draws the surrounding UI. The native
differ combines that UI with retained pane cells and emits changed cell spans.
TypeScript redraws the current UI for each presentation; exact byte comparison
lets unchanged chrome skip native replay. The differ tracks pane identity,
geometry and row revisions, compares damaged cells exactly, and owns the previous
displayed rows, including graphemes and links. Current Ghostty cells are borrowed
only during the synchronous call; no borrowed pane page pins survive it. Overlaps,
selections, pane images and unsupported clipping use the complete ANSI frame
as a fallback.

Surface rows cross the in-process FFI boundary as positioned ANSI bytes and
scalar input modes, avoiding another JSON encode/decode. The mirror compares
canonical incoming row strings and installs only changed rows; cursor and input
modes travel separately. Per-terminal row revisions accumulate across updates,
and each differ keeps its own receipts. The daemon/viewer wire format and saved
terminal formats remain unchanged. Screen observers reuse a
terminal's live text until its native revision changes, while their status
confirmation and time-based transitions continue on every observation pass.

Corgi Tricks run as daemon-owned subprocesses. `trick_runner.ts` calls their
`register(on, corgi)` and dispatches callbacks; `tricks.ts` owns the underlying
JSONL contract.
`trick_host.ts` owns discovery, subscriptions and atomic per-runtime KV;
`trick_budget.ts` bounds CPU and memory, and `trick_ui.ts` draws views.
`trick_watch.ts` watches installed source folders with bounded, debounced native
watchers and restarts only changed tricks. Settings → Tricks controls per-runtime
enablement; its Development section rescans and restarts. `trick_config.ts`
normalizes status and preferences. `trick_defaults.ts` seeds editable account
colors once in the normal install folder, preserving user edits and removals.
`corgi --skill tricks` serves the bundled authoring skill.
`trick_runner.ts` caches patches from named UI hooks on agent metadata changes;
terminal frames never run trick callbacks. `trick_elements.ts` builds bounded
rows, columns and buttons; functions stay in the runner. The viewer lays out
those cached descriptions and routes visible controls through actions. Button
presses return to their owning process, and viewer navigation returns only to
the viewer that pressed them. `trick_markup.ts` parses bounded inline
text and bundled icon references. `trick_style.ts` exposes symbolic palette
colors, blends and brand references; viewers resolve them in their own themes
and reuse the tab-logo image cache.
`trick_palette.ts` caches stable keys to palette slots; `trick_palette_store.ts`
persists assignments and user overrides separately from KV. Settings → Tricks
and `corgi tricks palette` edit them without restarting Tricks. Names beginning
with `globals.` share locked, atomic files across environments; native watchers
deliver changes to running consumers. Other palettes belong to one Trick and
runtime. Automatic identity hues follow each viewer's terminal palette with
readable contrast and Corgi fallbacks. Fixed categorical schemes and CSS colors
are explicit choices. Palette summaries carry preview colors and owning Tricks
so settings can group them, including shared palettes when a Trick is disabled.
Metadata is the default stream; transcripts require explicit opt-in and tap
the existing usage reader without another watcher. Pane content is never sent.
Viewers receive an optional `tricks` field; runtime protocol 5 and viewer protocol 4 are unchanged. State revision `904e5f6a3ee6` adds account identities and public agent environment metadata; older state defaults these to `null` and `{}`, and older readers ignore the added fields. The revision preserves other metadata in both directions. Handoff stops the old trick processes and the committed daemon starts fresh ones; rollback restarts them in the old daemon. See [Tricks](docs/tricks.md) and the `tricks` sandbox and integration suite.

## Build, test and format

```sh
bun build.ts --no-native      # TypeScript-only rebuild
bun test src ./tools/*.test.ts # unit tests
bun typecheck.ts             # types and formatting
bun format.ts                # format TypeScript
bun build.ts --test          # dist/corgi-test
bun integration.ts           # process, socket and PTY suites
bun integration.ts --standalone  # suites that don't need corgi-test
```

Use `bun build.ts` when native code changes. Iterate with a focused unit test or
named integration suite, then run the full unit suite and relevant integrations.
If a parallel integration suite fails, rerun it with `--jobs 1` first.
`bun integration.ts --check` only parses and bundles suites; it does not run them.

[AGENTS.md](AGENTS.md) owns coding and commit conventions.
[tests/README.md](tests/README.md) explains test tiers, isolated runtimes and
deterministic waiting. [evals/README.md](evals/README.md) covers activity-summary
evals; live model checks consume provider usage.

The landing page's “Works with” badges live in `site/index.html`, with icons
in `site/icons/`. Keep them on one row on mobile; `omp` uses the short command
name. Build with `bun run landingpage:build` and preview with
`bun run landingpage:start`.

The site serves `/en/`, `/zh/`, `/ja/`, `/ko/` and `/ru/`, with a saved
language picker and browser-language detection at `/`. Its interactive
panels use the application's translations; recordings use the same renderer
in each language. Site translation work is opt-in and never runs in the
application's normal translation, build or typecheck loop:

```sh
bun run i18n extract --site
# Translate new entries in site/locales/{zh,ja,ko,ru}.json.
bun run i18n generate --site
bun tools/site_frames.ts --all-languages
```

`bun run i18n check --site` validates site messages and
`bun tools/site_frames.ts --all-languages --check` rejects stale recordings.
A separate CI job runs these, the site tests and the static site build.
Record just one locale with `--language ja` while iterating. Each built page
contains only its own recordings; `site/.generated/` remains disposable.
The dev server reports bundling and prerender progress on startup and saves,
preparing up to three languages in parallel.
Prerendering draws only the hero's opening prompt through the page's shared
screen renderer; the other demos initialize when the browser loads the page.

## Try the UI

```sh
./go.ts --sandbox review
bun tools/ui_driver.ts run current -e 'key ctrl+b c; snap'
```

The sandbox supplies a seeded repository and fake agents with separate HOME,
provider configuration and state. Add a world in [tools/sandboxes/](tools/sandboxes/)
when a feature needs repeatable setup. Sandbox `--restart` discards that world.

`./go.ts --sandbox docking` opens real shells in tabs and nested splits. Drag a
tab to dock its whole tree, or a pane's `::` grip to move just that pane. The
grip appears when the pointer is on the pane's top border and stays until
the pointer is more than a row away. The
broad middle zone around the root divider docks across the whole layout;
elsewhere an edge splits only the pane under it. Holding over another tab
opens it after half a second. Escape, right-click and focus loss cancel.
Dragging a tab into itself starts a shell at its focused pane's working directory.
The dotted preview uses the terminal's actual contents.

Prefix then Ctrl+Z / Ctrl+Y undo and redo docking, restoring
arrangements without restarting processes. Undoing a shell creation moves it into
its own tab. History belongs to the viewer and daemon lifetime; another layout
change, including a pane closing, invalidates it. Docking commands check the
workspace revision before committing, including after a shell finishes spawning.

To watch one of the corgi's animations without setting up what triggers
it, such as the walk-off on uninstall, play it with
`bun tools/anim.ts farewell`. Space pauses, the arrow keys step a frame, and
`--speed 0.25` slows it; with no name it lists the rest.

The [UI driver](tools/ui_driver.ts) drives a real viewer in an isolated PTY
and records screens. It uses `dist/corgi`, so rebuild first. Scripts live in
[tools/ui_scenarios/](tools/ui_scenarios/) and use the `.scenario` extension.
The command reference is at the top of the driver. Use
[UI tokens and rules](docs/ui_styleguide.md) for visual work.

For screenshots and videos, capture a live Ghostty terminal in ghostty-host,
libghostty drawing into memory with no window or display, on an Apple silicon
Mac or on Linux:

```sh
bun tools/ghostty_screenshot.ts --sandbox review -o /tmp/review.png
bun tools/ghostty_screenshot.ts --do 'action help' -o /tmp/help.png
bun tools/ghostty_screenshot.ts --do 'action help; wait 1000; key esc' -o /tmp/help.mp4
```

It needs ffmpeg. `scripts/ghostty-host` downloads the pinned host into
`.tools` on first use, as `scripts/zig` does Zig; `GHOSTTY_HOST` runs another
build. Builds come from the `corgi` branch of
[tals/ghostty](https://github.com/tals/ghostty), Ghostty with a small patch that
lets it draw with no window: `bun corgi/build.ts --publish` there cross-builds
macOS arm64 and Linux x86_64 and arm64 and uploads them beside Corgi's releases.
To use a new build, run `bun scripts/pin_ghostty_host.ts VERSION` and commit the
change it makes to `scripts/ghostty-host`. On
Linux the host draws with EGL on a GPU or with Mesa's software renderer
(`libegl1` and `libgl1-mesa-dri` on Ubuntu).
Captures keep the terminal's native resolution and Ghostty's font shaping, box
drawing, colors and Kitty images. Use `--size 110x32`
and `--font-size 16` to control the capture; no image scaling is applied.
The UI driver's cell dumps are useful for assertions, but repainting them into
SVG, canvas or another terminal renderer does not produce a faithful screenshot.

`--do` takes a script: the UI driver's commands (`key`, `type`, `click`,
`clicktext`, `hovertext`, `waittext`, `settle`, `wait` and the rest)
separated by `;`, plus `action NAME` and `corgi ARGS` for the sandbox's corgi,
`shot PATH`, `record start PATH [FPS]` and `record stop`, `spot` / `highlight`
for rail annotations, `curve` / `path` for custom pointer motion, and `scroll COL
ROW up|down [COUNT] [MS]`. The host runs [a relay](tools/ghostty_relay.ts) in
front of the viewer. Keys reach the viewer as terminal input; the mouse goes
into Ghostty as its own input, following Fitts's-law two-phase curves along
subtle wrist arcs, so Ghostty sees every hover and reports it to the viewer
itself.

To drive a sandbox step by step, keep a session running and send it scripts:

```sh
bun tools/ghostty_screenshot.ts serve --sandbox review > /tmp/serve.log &
bun tools/ghostty_screenshot.ts drive 'action review; shot /tmp/review.png'
bun tools/ghostty_screenshot.ts drive 'record start /tmp/demo.mp4; clicktext Files; wait 1000; record stop'
bun tools/ghostty_screenshot.ts stop
```

`drive` and `stop` find the session from `--session`, `$CORGI_CAPTURE_SESSION`
or, when only one is running, by themselves; the log's first line names its
folder. Scripts run one at a time. The relay serves HTTP on
`$SESSION/session.sock` (`POST /drive`, `GET /screen`). Code takes the same
scripts: `capture()` with a `drive` callback starts a fresh sandbox, and
`attach()` joins a running session. A session cleans up when stopped, on
SIGINT or SIGTERM, or when the host exits.

Videos keep the time each script runs and cut the time between scripts down
to `--idle` seconds (default 0.6), so the time spent deciding the next step
doesn't reach the video; a script's own `wait` stays. They hold the first and
last screens for `--idle` too. The pointer is drawn where it went, aligned to
Ghostty's frame latency, in the shape Ghostty asked for (arrow, hand, closed
grab hand, I-beam, either resize or move), with a fading ring on each press;
keyboard-only recordings omit the pointer. Scripted `key` presses appear as
rounded keycap pills at the bottom-right corner (with rapid repeats collapsed,
such as `↓ ×3`), pulsing mint on press and fading out shortly after. Beside each
video, a `.timeline.json`
of the same name (`demo.mp4` gets `demo.timeline.json`) lists, in the video's
seconds, the pointer's moves, presses and shapes, the keys and text typed, what
a click opened, and each script command with the cell a text command found.

To annotate a walkthrough, use `spot` to highlight one or more cell rectangles
(`COL1,ROW1,COL2,ROW2`, 1-based inclusive) with Corgi's mint-green rings and an
orthogonal rail connected directly to a dark label card:

```sh
spot dim 1,5,27,6 1,12,27,13 -- "Workspace bars" 2100
spot nodim 31,5,119,16 -- "Worktrees" 1600
spot clear
```

`spot dim` (the default) dims the rest of the screen with rounded cutouts;
`spot nodim` leaves the surrounding screen bright for live interaction. Label
cards use ImageMagick (`magick`) for system fonts when installed and fall back
to a built-in bitmap font otherwise. Back-to-back
`spot` calls crossfade smoothly. Prefer short, single-line titles (1–4 words);
only add a subtitle (`-- "Title" "Subtitle" MS`) when a second line genuinely
adds context, and keep durations tight (~1.2–2.1 s) so labels fade as each
action completes instead of lingering. Use `spot dim` to orient the viewer on
new UI anatomy (for example, highlighting workspace bars and then their nested
agents) before demonstrating interactions, calibrate `scroll` counts so they
never over-scroll past the end of a list, and inspect full-resolution frames of
each highlighted beat to verify box bounds.

To customize pointer pacing or arcs, use `curve natural|gentle|snappy|direct`
(or `curve X1 Y1 X2 Y2 [arc N|auto] [tempo N] [ms N|auto]`), `move` / `glide COL
ROW [via COL ROW ...] [ms N]`, or `path COL ROW COL ROW ... [ms N]`.

To fast-forward a long stretch, such as an agent at work, put `speed 8` before
it and `speed reset` after it: `drive 'speed 8; wait 60000; speed reset'`. Any
speed from 1 to 1000 works, such as `speed 2.5`, and `speed 8 top` puts the
badge at the top instead of the bottom. While sped up, a badge centered on the
video rises in with the speed and the wall-clock time since the speed-up
began, and sinks away on reset. The holds at each end stay at real time, and
press rings play at the video's pace.

MP4 is the format for PRs: GitHub plays it inline, and `gh pr create --attach
./demo.mp4` uploads it. The tool records losslessly, then encodes H.264 at 60
frames a second (`--fps 30` or 15, or `record start PATH 30`) with every pixel doubled, so 4:2:0 chroma subsampling can't put
halos around colored text. A GIF keeps the window's size and plays without a click, but is larger
for anything long.

Inspect regenerated PNGs and videos before committing or attaching them.

`bun tools/tricks_screenshots.ts` regenerates the Tricks guide's images. Its
recipe waits for the seeded accounts and tricks, shows the account-colors
example's source, and captures its account card and Settings → Tricks.

## Reload, restart and recovery

| Action | What survives |
| --- | --- |
| `./go.ts --env dev --reload` | Rebuilds and hands off the daemon; pane processes and attached viewers stay alive. |
| `corgi reload /absolute/path/to/corgi` | Same handoff using an existing executable. |
| `./go.ts --env dev --restart` | Ends processes, then restores saved context in new shells or dormant agents. Run outside Corgi. |
| `corgi checkpoint` | Saves recovery state now and prints its path. |

Before live handoff commits, the replacement must restore and validate its state.
Failure resumes the old daemon; it never falls back to killing the session.
The transfer retains PTYs, native pipes and buffered input. Viewers reconnect
after handoff; compatible metadata retains their resumable links. Terminal restoration requests a repaint; parser fragments and some
terminal state are approximate, so applications can retain display artifacts.

Cold recovery restores layout, directories, retained output and agent identities,
not process memory. Ordinary panes start new shells. Recovered agents are dormant
until their pane gains focus, which runs their resume command. Arbitrary saved
input is not replayed. Missing directories fall back to HOME.

Recovery files are private, atomic snapshots under
`${XDG_STATE_HOME:-$HOME/.local/state}/corgi/recovery`, keyed by socket. Malformed
or unsupported files fail startup rather than being replaced with an empty
session. Do recovery experiments in a disposable runtime.

## Change protocols or saved formats

These are separate compatibility boundaries:

| Boundary | Definition |
| --- | --- |
| Management, runtime and viewer wire formats | [protocol.ts](src/protocol.ts), [viewer_version.ts](src/viewer_version.ts) |
| Core and branch metadata | [persist/core.ts](src/persist/core.ts), [persist/formats.ts](src/persist/formats.ts), [persist/state_formats.ts](src/persist/state_formats.ts) |
| Saved-state revisions and decoding | [persist/revisions/](src/persist/revisions/), [persist/formats.ts](src/persist/formats.ts), [persist/migrations.ts](src/persist/migrations.ts) |
| Live terminal/update compatibility | `terminal_abi` and `update_abi` in [persist/handoff.ts](src/persist/handoff.ts) |

Wire renames, required-field or type changes require the corresponding protocol
version to change. Defaulted fields can be compatible, but `session.command`
rejects unknown nested fields: changing its payload also affects old clients.
Unversioned requests cannot rely on a version handshake for compatibility.

Code kept only for older peers or saved formats until a version changes is
marked `XXX: Remove for next protocol bump.`, with the reason after it. Before
bumping any protocol or saved-format version, run
`git grep -n "XXX: Remove for next"` and remove what the bump makes
unnecessary.

Adding a provider changes no version. The schemas say `provider` for a
provider's name and `{provider}` for a record keyed by one, and each peer
parses names at its boundary: a viewer reads a provider it doesn't know as
none, and the daemon ignores one in a per-provider record.

`hello` and `server.reload` use management protocol 1, checked independently of
the runtime version. Keep their request and reply shapes compatible so a new
client can discover and replace an older daemon without speaking its runtime protocol.
`hello` advertises the client's runtime version in `runtime_protocol`; its reply's
`protocol` advertises the server's runtime version. Only a matching runtime
version negotiates ordinary requests on that connection. Management requests
always carry their own version, even on a negotiated connection.

A request may carry a positive safe-integer `request_id`, which the daemon
echoes on its success or error reply. Tagged replies can arrive out of order: a
branch listing or worktree addition answers after requests sent later.
`rpc.Connection` tags by default and fails the connection on an untagged reply;
subscription events remain untagged. With `requestIds: false` it sends one
untagged request at a time, and those are answered in order: a slow one holds
the connection's later ones until it replies.

The daemon serves its Unix socket with `Bun.serve` (`socket_server.ts`); there is
no other endpoint or TCP listener. A one-shot request is an HTTP `POST /rpc`
whose body is a request envelope. A client that stays connected opens a
WebSocket with subprotocol `corgi-stream-v1`, whose binary messages carry a
stream of JSON lines; native WS deflate is off. One-shot callers go through
`rpc_http.ts`: `rpc.request`, CLI commands, `corgi rpc`, bug reports, update
checks and hooks. The viewer, `corgi watch`, the prompt pane and startup
reporters keep an `rpc.Connection` over `websocket_socket.ts`. A sender that
hangs up mid-request counts as a closed connection, so an interrupted
`headless.start` is cancelled. The daemon binds `<socket>.<pid>` and renames it
over the socket path, so a reload never leaves the path without a listener.
From a shell:

```sh
curl --unix-socket "$CORGI_SOCKET" http://localhost/rpc \
  -H 'Content-Type: application/json' -d '{"op":"hello","protocol":1}'
```

`rpc_http.discover` sends the management `hello`, which every daemon since the
Bun port answers whatever its runtime protocol. The reply's optional
`transports` advertises HTTP management 1 and the WebSocket subprotocol. Only a
missing or refused socket lets startup start a daemon; an inconclusive probe
must not unlink a live daemon's socket. A mutation is never retried after a lost
reply.

Each viewer keeps two daemon WebSockets in `viewer_connection.ts`. The control
connection owns the viewer, commands, pane input, metadata and launcher/history
subscriptions. The data connection carries surfaces, images, searches and wake
notifications. Changing folders replaces the launcher subscription on the
control connection and keeps the history subscription.

The control connection sends `viewer.sync` with `surfaces: false`; after it updates
the viewer's interests, `viewer.surfaces` reads the corresponding frames on the
data connection. `viewer.watch` associates that connection with the existing viewer,
so pane sizing, focus and activity still belong to one viewer. If a watch is refused
or the data connection closes, content reads use the control connection until a
later sync attaches the data connection again. Interrupted content reads retry on
control.

A client may offer `accept_encoding: ["zstd"]` in its first, uncompressed
`hello`. The daemon selects `content_encoding: "zstd"` in its plaintext reply;
omitting it keeps the connection plain. Unknown offers are ignored, and clients
reject an unsupported or unoffered selection. Only the first request may
negotiate, and it must finish before another is sent. After that reply's newline,
both directions use live-history zstd level 3 with a 1 MiB window, flushed per
message. Queues are bounded and a codec failure closes the connection. Local
connections stay uncompressed; remote machines opt in. `wire.compress` records
raw and emitted bytes.

`link.open` gives a connection a link (`link.ts`) that outlives it. Requests that
must run once (`protocol.once`) carry a `seq`; the daemon records their replies,
so one sent again after a reconnect is answered from the reply it had. `answered`
confirms replies the client has. `link.resume` moves a link to a new connection,
with the viewer it carried. Detached links last 10 minutes, at most 32 of them.

The terminal viewer reaches its daemon through an endpoint
(`machine_connection.ts`), which reconnects, resumes its link and holds typing
across reloads. A path (`machine_path.ts`) opens the endpoint's connections.
`viewer_data.ts` binds the pane-data connection to the control connection's
viewer link with `viewer.data`. Commands, input, receipts and unsolicited
`viewer.controls` stay on control. `viewer.stream.configure` sends frames,
including streamed metadata, on data; surface, image, search and pick replies
use data too. Local traffic stays uncompressed; remote traffic uses zstd on
both connections. Older peers without these operations keep the
single-connection stream.

The data SSH lane has a separate ControlMaster namespace, so it cannot block
control in a shared SSH/TCP queue. Both handshakes start together, including a
previously attached machine reconnecting in the background. The data lane checks
the daemon identity before binding to its viewer link. Its pending handshake has
its own progress clock, so healthy control traffic cannot hide a stuck data dial.
The physical link and daemon event loop remain
shared: this is queue isolation, not a network QoS guarantee. Adaptive frame
admission still bounds outstanding pane work. Publishing yields to the event
loop before capturing a new frame, and a descriptor flush writes at most 64 KiB.

`viewer.stream` pushes `viewer.frame`s every 16 ms at most instead of answering
`viewer.sync` polls. With `incremental`, a stream sends full surfaces first, then
rows changed against the last surface sent, which the receiver checks against the
base stamp. Cumulative `viewer.receipt`s bound outstanding frames and wire bytes
with adaptive allowances (`viewer_stream.ts`); while blocked, the daemon captures
the latest screen after a receipt instead of queuing every screen in between.
`remote.stream.window` records the window. `viewer.data` binds a second
connection to the control connection's link, and `viewer.stream.configure` sends
frames there, so pane data has its own socket and queue; commands, input and
`viewer.controls` stay on control. These operations are additive and
`viewer.sync` keeps working.

A reload hands over no connections. Handoff format 7 carries the runtime and the
links, so a viewer's link keeps its id, controls and counters. Once the
candidate commits, it binds the socket and answers the reload. The old daemon
relays that answer to its requester and forwards HTTP requests that arrived
meanwhile to the new daemon. It then closes every WebSocket with code 1012, which
clients see as `ServerReloading`, and from then on ignores disconnects: what its
clients started belongs to the new daemon. A request it held but never ran isn't
run there. The viewer reconnects, resumes its link, sends again the numbered
requests it hadn't heard back about and repeats an unnumbered one the close cut
off, which is safe to run twice. `corgi watch` and the launcher preview
subscribe again.

Importing format 6 from an older daemon closes its clients' JSON-line connections
and its listener. Viewers among them hear `UnsupportedViewerProtocol` and
reattach; the reload's requester gets its reply, as an HTTP response when it
asked over HTTP.

Older candidates reject format 7. On exactly `UnsupportedStateVersion`,
`persist/handoff_rollback.ts` retries once in format 6: the older build adopts a
listener that the old daemon renames over the socket after the commit, and its
reload reply reaches the requester through a client it restores. Running
processes survive. WebSocket clients get close code 4000 (`ServerRolledBack`),
and the viewer and `corgi watch` ask the user to reattach with the selected
Corgi version. This applies while the handoff/checkpoint versions are 7/6.

Runtime protocol 5 dropped JSON lines on a bare connection; a client of an older
protocol is rejected, without a serial fallback. Management protocol 1 is
unchanged.

Reload returns `ReloadBusy` while a worktree addition is still running, with
`busy` naming it (`{"op": "worktree.add", "path": …}`). Retry
after it finishes; worktree mutations are never replayed. A branch listing still
running is answered with `Reloading` and dropped. Handoff
retains the reload request id and pending headless-start ids as optional fields
defaulting to null, so the saved-format versions are unchanged.

Saved-state migrations use explicit revisions modeled on
[Alembic's revision records](https://alembic.sqlalchemy.org/en/latest/tutorial.html#create-a-migration-script).
IDs are generated once and checked in; they are independent of Git commits,
release labels, schema contents and descriptions.
They are 12-character random hex identifiers.
Revision filenames are `YYYYMMDD_HHMMSS_<id>_<description>.ts`, using UTC.
The timestamp is set once; keep it through rebases and cherry-picks. It makes
files sortable by creation time; parent links determine migration order.

```sh
bun tools/state_revision.ts "Store activity timestamps in milliseconds"
```

The command creates a migration in `src/persist/revisions/`, records its
structure fixture, and selects it in `persist/state_formats.ts`. Every revision
has an ID, parent, description and pure-JSON `up`/`down` functions. Generated
steps discard auxiliary state; replace those resets when retaining metadata
matters. An additive field with defaults can use identity steps in both directions.
For `workspaces.json`, pass `--workspaces`; its generated steps preserve the
workspace list by default. The generator selects that history without changing
the daemon-state head. New daemon changes go in the shared state history.
Checkpoint and handoff histories before the core baseline are fixed.

Use `--accounts` for the machine-wide `accounts.json`. The file records its revision in `format`. Its `accounts` map holds the portable definitions, including launch options and presets. Only the local reader loads `local`, which contains ownership records and other machine-specific metadata. The revision steps join or split the older pair of files. The account reader resolves provider directories and launch inheritance when translating older settings.

For the viewer’s preference files, pass `--viewer`. Its steps take both files as one value, `{ viewer, config }`, so a revision can move a field from `viewer.json` to `config.json`. `config` is null when there is none. `viewer.json` records the revision in `format`. Viewers step both files up on startup and write `config.json` first. They hold the lock beside `viewer.json` and a shared `preferences.lock` in the user’s runtime folder. Saves serialize across config paths, linked folders and developer environments. Each file is replaced atomically. Nothing steps while either file can’t be read. A viewer that encounters a newer revision reads what it can and saves only the fields it changes.

`__handoff-info` advertises readable preference revisions in `viewer_formats`. The December 2 release predates that field and reads `7f791e9ff70d`. After preflight, both live and stopped rollback use `preference_files.prepareRollback` to export the active scope and order to `viewer.json` before removing the newer sidebar settings from `config.json`. Ordinary saves patch the files in place. After rollback, a closing viewer can still save scroll position. The selected release owns settings edits. Only a failed switch can restore the original files from memory.

Viewer revision `7f791e9ff70d` stores the prefix as a key chord. Its up step rewrites only `ctrl_a` and `ctrl_b`; other values pass through. The down step keeps `ctrl+a` and uses the old Ctrl+B default for every other explicit prefix. This is intentionally asymmetric: downgrading loses a custom prefix.

1. Keep the envelope and core in `persist/core.ts` and the
   `fixtures/transfer-v1.json` fixture fixed. Core is the permanent common
   revision; all future binaries must import and export it. Import limits must
   never drop existing panes or workspaces.
2. Once used by a binary, keep a revision's ID, parent and state meaning fixed.
   Add a revision for semantic changes even when fields and types stay the same,
   including during uncommitted development. Descriptions explain the change;
   correcting their wording does not change identity. Rebases, cherry-picks and
   release tagging preserve IDs when their migration contracts stay the same.
3. Each checkout must contain one linear history per saved format. The runner
   rejects forks, and the registry rejects unselected revisions or extra roots.
   The generator only appends to the current head. When merging code branches
   with conflicting migrations, retain one chain and select its head in the
   registry. Remove the other branch's divergent revision files, fixtures and
   registry entries, then add new sequential revisions for the combined state.
   Do not reparent existing IDs; a different parent or state meaning requires
   a new ID. Previously built binaries retain their own chain.
   Switching branches or reverting code rolls metadata down to the nearest
   shared revision, then up the target binary's chain. Each binary advertises
   its head followed by its ancestors; running processes stay in the fixed core.
4. Down steps may discard metadata. Up steps must supply defaults for missing
   data. Migrations cannot access core; the receiver restores core identities,
   membership and screens after importing metadata. Frozen core fields must not
   acquire new meanings. Live auxiliary processes must be accounted for in the
   candidate's readiness receipt.
   Core recovery commands retain agent resumes and dormant or archived commands;
   an active custom launch opens a fresh shell after a crash. If metadata loss
   leaves a dormant command's purpose ambiguous, preserve it at the prompt for
   Enter instead of automatically running it.
   Resume commands include account selection and resolved transcript paths. The
   core retains durable session IDs rather than expiring background-job IDs;
   current metadata retains launcher options, the observed account and the
   executable used to generate the command. Saved
   commands may exceed the launcher's input limit; older metadata revisions drop
   oversized command fields. Exports preserve long commands through short shell
   references to private, content-addressed files in the state directory's
   `corgi/resume-commands/`. Older readers can execute these references; new readers
   recover the original command. Keep these files while saved sessions may refer
   to them, including across downgrades and cold recovery.
5. `state_formats.test.ts` compares the current saved-state structures
   (`checkpoint` and `handoff`) with the fixture recorded for that revision in
   `fixtures/state_revisions/`. Saved-state schema changes require a new
   revision; never refresh an existing revision's fixture to silence this
   check. Wire-only changes in `protocol.schema` and `viewer.schema` are
   checked separately by `core_schema.test.ts` and do not need a state
   revision. These fingerprints are test-only. Existing schema coverage still
   has opaque payloads and custom types: changes to those, defaults or meanings
   need explicit revisions even when the test passes.
6. Keep schema snapshots and migration fixtures, and test divergent siblings,
   downgrade/upgrade cycles, unknown cold formats, descriptor ownership,
   pending input and pre-commit failure. `branch_handoff` exercises real shell
   continuity; set `CORGI_BRANCH_EXE` to a different-format build for the
   compiled-binary round trip.

Historical transformations live in ordinary revision files. Down steps reach
release `20261106T233845Z-03c72b717526`: checkpoint 6, handoff 6 and workspaces 2.
Earlier steps have `down: null`; their up steps remain supported.
The same runner applies both directions. Numeric versions in existing JSON
are decoded through a fixed number-to-revision lookup; they do not select a
second migration implementation. New workspace files record their revision ID,
as recovery and modern handoff envelopes already do. Numeric headers remain
for older readers during rollout, and never advance to identify new revisions.
Keep the historical transformations and their input/output fixtures fixed.
Historical checkpoint, handoff and workspace roots are independent of the
terminal baseline and are never advertised for live handoff negotiation.
Old checkpoint and handoff payloads continue through later state revisions
after the historical steps, with their terminal core and transport handles
kept outside those metadata transformations.
Exports to pre-baseline builds first reverse shared state revisions to the initial
metadata format, with terminal core and transport handles kept outside the steps.
The format-6 transport adapter then supplies a listener and runs the handoff
revision's down step. The old release gets a reply client; viewer connections and resumable
links are discarded. This adapter is separate from core handoff negotiation.
Terminal/update ABI checks still protect that legacy path. The fixed core
uses VT terminal data; parser fragments and some display state remain
approximate, independently of metadata compatibility.

Each managed daemon records its socket and state directory under the installation’s `runtimes/`. Switching the shared release also affects stopped sockets. The updater exports their recognized checkpoint metadata to the newest revision both releases understand and asks the target to check a private copy. Damaged metadata can still fall back to the terminal core. The fixed core and numbered checkpoint fields stay unchanged.

Checkpoint replacement takes the socket start lock and the same file lock as a save. The updater rechecks the file after writing `.before-update` so a save from an older build during the backup also wins. If activation fails, it restores only checkpoints that still contain its export.

Recovery backs up the original bytes after successful migration and writes a
fresh core envelope. Its payload keeps current metadata as a JSON string so older
issue reporters redact it as one opaque value. The top-level checkpoint is migrated
down to the initial format for pre-baseline readers. Readers also accept earlier
envelopes with object payloads or metadata at the top level. A failed restore
leaves the source untouched. An unknown metadata revision can recover through
the baseline; malformed core fails without starting a partial session.

## Debug

`server.log` lives beside the runtime socket, normally
`/tmp/corgi-UID/server.log`; `CORGI_SOCKET` selects another runtime. Only the
daemon and handoff process log there. Use `getLogger("scope")` from `src/log.ts`
and `log.warn("Message", { err, ...fields })` for diagnostics. The logger adds
the time and scope; polling jobs keep their own `Failure` to suppress repeats.
`CORGI_LOG_LEVEL` selects `debug`, `info` (the default), `warn` or `error` when
the daemon starts. Use the same logger for activity, for example
`log.event({ kind: "pane.opened", message: "opened", subject: { kind: "pane", id } })`.
The daemon keeps activity and enabled diagnostic messages in the 10,000-entry
buffer behind `corgi log`. Diagnostic fields go to `server.log` and can include
exact model inputs and outputs. Keep diagnostic messages suitable for a bug report.
Checkpoints take the last 128 pane, conversation attachment and recovery changes
from this logger and save their timestamps and IDs.

Remote recovery traces use the existing opt-in recorder. Start a viewer with
`CORGI_TELEMETRY_DIR=/tmp/corgi-trace CORGI_TELEMETRY_TRACE=1
CORGI_TELEMETRY_FILTER=remote.` and send its PID `SIGUSR2` to flush. The filter
keeps the bounded timeline focused while all aggregate counters still run.
`remote.connection`, `remote.race`, `remote.transport`, and `remote.rpc` record
machine name, connection generation, recovery phases, SSH child IDs and RPC
operation/duration/outcome. They contain no input bytes, request bodies or SSH
credentials. Trace timestamps use epoch microseconds for comparison with
external fault events. Nothing is recorded unless telemetry is enabled.

A silent remote gets a spare SSH connection beside its existing one. Primary
request timeouts retain that spare; it can win while the endpoint reconnects or
waits to retry. Previously connected endpoints continue probing during a hung
reconnect, measuring silence from received traffic rather than each new dial.
Only one spare is active. The initial race waits for two latency-adaptive stall
budgets; during reconnect, spare attempts are spaced by one stall budget. Spare
handshakes use the learned request timeout capped at 30 s.
Initial connections keep their original startup budget. Successful recovery
still resumes the numbered link, and pause, retry and close cancel both paths.

Use `corgi integration status` for hook installation/trust and `corgi which codex`
or `corgi which claude` for executable discovery. `corgi rpc` can inspect a
snapshot; [protocol.ts](src/protocol.ts) defines the requests. Test failures
retain their isolated runtime directory when cleanup fails.

Release builds configured with Sentry report daemon/viewer crashes; ordinary
development builds have no DSN. [crash.ts](src/crash.ts) owns local reports and
uploading; [releases.md](docs/releases.md) covers publisher setup.
