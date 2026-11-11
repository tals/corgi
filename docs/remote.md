# Machines over SSH

Phase one connects Corgi's CLI and terminal viewer directly to other machines.
Each machine keeps its own daemon, agents, files and Unix socket. There is no
Corgi network listener, account service or hosted relay.

Use an existing SSH alias. Setup reconciles the installed builds:

```sh
corgi machine add workbox
corgi machine add mini tal@mini --executable /Users/tal/.local/bin/corgi
corgi machine list
corgi machine check workbox

corgi --machine workbox list
corgi --machine workbox tab new --workspace 1 --cwd /work/project
corgi --machine workbox pane send 3 'run the tests' --enter
corgi list --all-machines
```

`machine add` checks the host through OpenSSH, starts Corgi if it is not running,
and verifies protocol compatibility before saving the profile. Add/check select
the invoking Corgi build on the remote, including downgrades and development
branch switches. The canonical executable stays in place and live handoff keeps
terminal shells and agents running. Incompatible auxiliary state may reset.
When Corgi is missing, setup installs it at `~/.local/bin/corgi`.
`--executable` selects a different existing installation. Releases are checked
against their publisher; development artifacts must match the local source.
See HACKING.md for the handoff baseline, headless-client limitations and
cross-platform development artifacts. Development launches through `./go.ts` update saved machines to this checkout in the background. To use their installed builds for one launch, run `./go.ts --no-remote-update`.

In the viewer, the machine picker (Ctrl+]) and the New workspace dialog's list
of machines show the other hosts in `~/.ssh/config` under a divider. Enter on
one adds it as `machine add` does, with its progress in the row, and the viewer
connects to it without restarting. Typing searches the list; a host it doesn't
name, such as `devbox` or `tal@10.0.0.5`, is offered as `+ devbox`.
Before the first, **prefix + Shift+M** opens the picker to add one, and New
workspace offers its list once the SSH config names a host.
The viewer can't answer SSH prompts, so the host's key must already be known
and SSH must log in with a key or agent. Hosts that are patterns, or whose
block logs in as `git`, are left out.

A release viewer moves a machine to its own release as it connects, up or
down, with progress in the machine's header. The machine installs a copy it
already has, or downloads the release itself with curl or wget; either way it
must match the SHA-256 in the viewer's signed manifest. It keeps the last three
releases viewers asked for, for two weeks, so switching back needs no download.
A machine that can't download a release gets it from this computer. Live
handoff keeps its shells and agents running. `corgi update auto off` on the
machine stops only its own hourly updates. Add/check install releases the same
way.

Each viewer moves a machine once, when it starts. A viewer left unable to talk
to the release another viewer moved it to says so, naming that computer, and
Ctrl+R takes the machine back to its own release.

With saved profiles, `corgi` starts locally and connects to the other machines
independently in the background. The sidebar shows **all workspaces**, with a
shaded machine header above each group and reception bars for remote link
responsiveness and reliability. Hover over a header for one second to see that
machine's response time, traffic, recent history and
[forwarded ports](#links-to-localhost). Headers repeat when workspaces
from different machines are mixed. Click a machine header to collapse or expand
its workspaces without switching the active pane. Collapsing preserves their
saved order, including workspaces interleaved with other machines.
Click any workspace or use the ordinary
workspace keyboard navigation to open it. Connecting or disconnected workspaces
stay visible but dimmed; local work remains usable during a remote outage.
With **agents: all**, the agent list shows every online machine's agents, each
workspace's header naming its machine. Clicking one, or moving to it with the
agent keys, opens it on its machine; folding a group folds it on that machine.

With a saved remote machine, **all ▾** appears beside **workspaces**, even before
its first successful connection.
Click it, press **Ctrl+]**, or use **prefix + Shift+M** for a dropdown of machines
and connection status. Arrows and Enter filter the list without switching the
active workspace; click a workspace to open it. Escape closes the dropdown.
Ctrl+F folds or unfolds the highlighted machine. Workspace keyboard navigation
skips machines needing attention, but includes machines that are connecting or
automatically retrying. Opening a workspace unfolds its
machine.
Ctrl+R cancels the highlighted machine's current request or connection attempt
and retries immediately. Ctrl+X, pressed twice, removes it as
`corgi machine remove` does; right-clicking a machine's header in the sidebar
offers **Remove machine** too. Corgi forgets the machine, and its agents keep
running there. A machine stays in the dropdown through outages so these
controls remain available.
Local-only Corgi has the same header as before, with no machine dropdown, and
Ctrl+] goes to the pane.

A machine that needs you shows **! auth** for authentication problems or
**! error** for others, such as a changed host key; one that will retry on its
own counts down to the retry instead. Click that status, or press **!** on a
machine in the dropdown, to read the diagnostic and a suggested command. The notice stays open until
dismissed; use arrow keys or the mouse wheel to read long diagnostics.
`corgi machine status NAME` checks reachability without changing the installation.
`corgi machine reconnect NAME` opens normal SSH authentication, then verifies the
saved machine without installing, upgrading or restarting Corgi. Authentication
and host-key failures recheck every 30 seconds so an open viewer can recover
after authentication is repaired. Ctrl+R retries immediately. Host-key approval
still requires verifying the host identity. `machine check` remains the explicit
build-reconciliation command and can upgrade an installation.

Each machine retains its own workspace and pane selection. Only the selected
workspace's machine streams terminal surfaces; other machines update metadata
and resource readings without resizing panes or marking output read. Resource
sampling stays enabled across workspace switches while readings are displayed.

With saved machines, the New workspace dialog names the machine it creates on,
as in **New workspace on studio ▾ ^O**, starting with the one shown. Click the
name, press **Ctrl+O**, or press Up from the name field for the machines and
their status; arrows and Enter, or a click, choose one. Each machine keeps its
own folder: switching back finds it as you left it, and each starts at the
folder of the last workspace created on it this way, or else at its current
workspace's folder. Cancelling remembers nothing. A machine that is still
connecting can be chosen: its folders show, and Enter creates the workspace,
once it connects. The viewer then switches to the new workspace on its machine.

`corgi --machine workbox` starts on that host. `corgi --machine local` opens the
ordinary local viewer. `CORGI_MACHINE=workbox` is an optional CLI default outside
Corgi panes; an explicit `--machine` takes precedence. Switching the viewer never
retargets a running shell's commands. Remote CLI arguments and `--cwd` paths are
resolved on the remote host. `current` requires a caller pane on that host; a
local `CORGI_PANE` is deliberately not forwarded.

The aggregate list returns one result per machine, including individual errors,
and exits nonzero if any machine fails. Remote commands execute once: Corgi does
not automatically retry mutations after a timeout or disconnect. Check the host's
state before manually repeating an operation whose result was lost.

Remote launchers and **Manage agents** use the selected host's accounts,
models and saved launch options. The daemon reads and changes that host's
account files; local accounts are not offered for remote sessions.

Adding or signing in to an account opens the usual guided sign-in screen.
Its process runs on the selected daemon. Open the displayed link in your
browser and use a device code or paste the returned code when offered; a
browser callback to localhost targets the computer running the provider.
A disconnected viewer can resume its sign-in for two minutes. Closing the
viewer cancels it; after two minutes without a viewer, the daemon discards
unfinished account creation. Reload waits until active sign-ins and account
removals finish.

## Authentication and permissions

OpenSSH authenticates both the host and the user; Corgi needs OpenSSH 7.6 or
newer on this computer. Adding a machine uses normal
SSH prompts and host-key confirmation. Background tunnels use `BatchMode=yes`
and `StrictHostKeyChecking=yes`: they never ask for a password, accept an unknown
host, or ignore a changed host key. They require an SSH key, an agent, or another
noninteractive SSH authentication method. Unlock encrypted keys in your SSH agent
before attaching. SSH config aliases, jump hosts and certificate authentication
remain available.

The native `corgi-remote-bridge` helper connects SSH stdin/stdout directly to the
remote daemon's private Unix socket, without starting Bun for each attachment.
Normal attachments and commands reuse a private Corgi-owned OpenSSH master;
closing a channel leaves the master available. Pane data has a master of its
own, without SSH compression, since Corgi compresses it already; pasted images
ride it too. Recovery probes and manual retries bypass the masters, so a stalled
one cannot trap recovery, and pastes then follow the fresh connection. Each
bridge direction has a bounded buffer and can progress independently.
Older profiles without a bridge path use SSH Unix-socket forwarding and require
`AllowStreamLocalForwarding`; re-add the machine to discover its bridge.
Agent forwarding, X11 forwarding, the SSH config's port and socket forwardings
and SSH `LocalCommand` are disabled.

Profiles live in `remote/machines.json` under Corgi's state directory, inside a
private directory. They contain names, SSH targets and remote paths. The daemon's
Unix socket remains its access boundary: authenticating as that user permits
control of that user's Corgi sessions, including running commands.

The viewer learns a stall budget from successful application round trips (4–30
seconds), keeping the last frame and holding typing when that budget is exceeded.
A brief hiccup recovers on the existing connection. Established RPC requests get
three times that budget; SSH authentication and the first daemon reply have a
separate 30-second allowance, including machine checks and remote listings.
A broken connection closes immediately. A lost connection is retried at once,
then after 1, 2, 4, 8 and at most 15 seconds, with a visible countdown.
A remote silent for twice its stall budget gets a second connection beside the
first, and after the computer sleeps one is tried at once. A changed network
can recover before the original request deadline, while a daemon that is only
busy keeps its connection. Cached workspaces do not mean the current viewer has
connected: initial attempts say **Connecting… 4s**, including retries before the
first success. **Reconnecting… 4s** follows a previously working link. The timer
shows time spent in the current attempt. Most connects finish within a second,
so one at startup or from a working link shows nothing until then; one after
an outage that was already showing says so at once.
Numbered actions retain their replies across that handover. A worktree checkout
uses a separate connection and is not automatically replayed; if that connection
is lost, check the remote worktree before retrying.

Actions never make the viewer wait for a machine's answer. Keys typed right
after one that decides where they go, such as a split, a new agent, a rename or
closing a pane, wait for it, at most one second, then land where they would
have. A reply that arrives after you've moved elsewhere still takes effect on
the machine but doesn't move you back. If the connection goes before the reply
comes, Corgi says so: the request may have run, so check before trying again.

A machine still behind a second after a switch, a stall or a reconnect says so
on the focused pane's top rows: **work: Syncing… 2s**, or the stall, countdown
or error instead. While that notice shows a machine that isn't online, its
panes drop typing, clicks and pointer moves rather than hold them for later;
Corgi's own keys, such as the prefix and **Ctrl+]**, still work. Once the
machine can't be reached (down or failing to reconnect), **Ctrl+R** cancels
the current request or SSH handshake and starts a new attempt immediately, and
**!** shows details. Before the
machine has first come online, **Ctrl+C** detaches the viewer. These controls
also work in the machine dropdown, which remains responsive during an outage:
open it with **Ctrl+]** to manage connections there.

Each connection carries a link the daemon keeps for ten minutes after the
connection goes, as EternalTerminal keeps a session. Typing and actions already
sent go numbered over the link: after a reconnect Corgi sends again whatever
wasn't answered, and the daemon runs each once, answering a repeat with the reply
it already had. The viewer comes back as the same viewer, with its pending
controls. Only when the link has expired, or the daemon has restarted, can a
request's outcome be unknown; Corgi then says so, and you check before repeating
it.

Keys typed before the notice shows go to the pane they were typed into and
wait there through a switch, a stall or a reconnect, drawn ahead of the screen
where Corgi can predict them, and are sent once the machine is back online,
even if you've moved on to another machine. A paste interrupted by an outage
finishes after it. Keys meant for a daemon that has since been
replaced are never sent to the new one. A daemon incarnation identifies which
cached selections can be restored.
Removing a machine or detaching closes only the viewer's connections; remote
agents keep running. Background retries never install or upgrade a remote daemon. A viewer
reaching a machine whose daemon isn't running starts it, as after a crash or a
reboot, unless it was shut down on purpose: that one stays stopped until you
retry. `corgi machine status`, remote commands and `list --all-machines` never
start one.

Workspace names, activity counts and the last resource readings are cached locally
in private files. Reopening shows these cards dimmed with **retrying**
in the machine header until fresh metadata arrives. A bright glimmer travels
across reconnecting workspace names; counts and readings remain steady.
The header keeps connection status separate from workspace controls. The cache contains no
terminal contents and grants no authority to reuse workspace IDs from a different
daemon or machine profile.

Remote viewers require the `viewer.stream` capability. Input is sent without
waiting for earlier input acknowledgements; the daemon pushes changed terminal
surfaces over the same SSH tunnel. Stream envelopes are distinct from RPC replies,
and only the latest surface per pane is retained while the UI is busy. Outstanding
input is bounded to 1 MiB and 64 writes. Heartbeats detect a silent connection even
when no one is typing. The existing runtime and viewer wire versions stay unchanged;
`viewer.stream` is a separately advertised operation using the existing view payload.

`corgi machine remove workbox` forgets the saved profile. Existing viewers read
their catalog at startup; reattach to refresh it. Removing a profile or detaching
does not stop remote agents. Revoke SSH access using your normal SSH key or
certificate policy.

Clipboard text travels over the selected connection. Supported terminal image
pastes upload the image directly over SSH and paste the resulting **remote** path.
Uploads are limited to 32 MiB and validate the image format. Clipboard operations
remain bound to the machine and pane that owned them when the paste began.

**Open image** on a remote pane's image link copies the image, up to 128 MiB, into
a private temporary folder here and opens the copy in this computer's image
viewer. Opening it again reuses the copy until the image changes. The viewer
removes its copies when it exits.

A remote daemon must speak exactly this viewer's runtime and viewer protocols
(`version` and `viewer_version` in `src/protocol.ts`), which setup ensures by
matching the two builds; its `hello` must also carry `viewer_protocol` and
`instance`. A mismatch shows as incompatible rather than retrying. Local
clients are unaffected. Saved sessions and handoffs are unchanged; no data
migration is needed.
`session.snapshot` accepts an optional `resources` boolean to keep background
sampling subscribed for that connection. Older daemons ignore the field; use a
matching build on each host for continuous background readings.
`viewer.stream` and `viewer.stream.configure` accept an optional `heartbeat_ms`,
how often a stream with nothing new still sends a frame (default 250). A viewer
over SSH asks for 1000; older daemons ignore the field and send one every 250 ms.
`link.open` and `link.resume` are new operations, so `hello` lists them; numbered
requests add `seq` and `answered` fields that older daemons ignore. A viewer uses
links only with a daemon that lists them, and otherwise behaves as before. Handoffs
carry the links across a daemon reload: the handoff format gains `links` and each
client's `link`, both defaulting to none, so no migration is needed.

Browser access, HTTPS and browser/device pairing belong to phase two.

## Instant typing

**Predictive Rendering** is on by default in Corgi setup → **Remote**. Corgi
previews ordinary ASCII insertion, backspace, delete, cursor movement within the
draft, word and line edits, and Shift/Alt+Enter newlines in a recognized Codex or
Claude composer. A recognizable draft or dim placeholder
can start immediately, without a training edit. An unstyled placeholder waits
until the first real draft arrives. Words wrap using the agent's own input width,
and edits preserve tracked hard breaks and soft wraps. The box grows the way its
agent grows it: Claude's upward, Codex's downward while there's room below and
upward once its footer reaches the bottom of the screen. The agent still owns the native input box.
Local panes use their ordinary input path.

Shells and other plain terminal prompts (including agent sign-in screens) learn
echo from the first confirmed ASCII character, then preview insertion, deletion,
left/right movement and word or line edits within that learned suffix. The prompt
and any text preceding the learned suffix stay outside the editable region.
A changed prompt, unsupported control keys, paste, Unicode input or an unknown
line wrap resets this training.
Return retains an already visible preview while matching earlier echoes arrive,
so the caret does not jump back before submission reaches the remote. Further
typing waits for remote echo until the submission changes the screen or is
acknowledged; the existing expiry budget still applies.
Hidden cursors, mouse-driven interfaces and editing outside the learned region use remote
echo. Prediction stops before screen borders and uncertain wraps, preserving the
UI's cell colors and surrounding content. A mismatch discards the preview and
starts a tentative epoch: guesses stay hidden until a new nonblank character is
confirmed, even if the caret stays on the same row. Blank echo alone cannot
establish confidence. Generic prediction cannot infer invisible box margins or
their indentation; a wrap there can briefly be wrong before remote echo resets it.
Once a native agent composer is recognized, its stricter rules take over.

Turn it off to always wait for the remote screen, or use
`corgi --machine workbox action instant-typing off` (`auto` turns it back on).
The choice applies across machines in this viewer and persists for new viewers.
Its default choice, **On (dim unacknowledged typing)**, shades changed input
cells gray until their echo arrives, retaining the UI's backgrounds and borders;
**On** shows them undimmed.

This is conservative prediction, not an acknowledgement from the agent. Incoming
screens confirm pending edits or immediately replace a wrong prediction. It does
not predict submit, history navigation, paste, Unicode text, completion menus, or layouts
it cannot recognize. Existing multiline drafts can start prediction when their
short rows prove where hard breaks are; ambiguous soft wraps need a known draft.
The editor keeps its text, hard newlines and caret separately from the displayed
box. Claude's line edits follow visual rows; Codex's follow hard lines. Ghostty
normalizes encoded control keys and renders the private preview surface.
Completion tokens such as `@file` pause the preview while being edited;
literal punctuation elsewhere does not disable the whole draft. Closing a popup
and receiving a matching plain composer resumes preview without retraining,
including for a draft whose soft wraps are already known. Intermediate screens
that match the pending editing trajectory retain its latest preview. Repeated
pixels, such as typing then erasing, do not confirm an edit count: the bounded
history stays pending until a later screen distinguishes it or its deadline expires.
Unknown keys, temporary missing boxes, changed geometry and timed-out previews
retain a bounded draft journal, so matching output can recover a multiline draft
without clearing the field. Uncertain URL/hyphenation wrapping also uses remote echo.

Unconfirmed previews expire after a latency-adjusted budget (750 ms–30 seconds),
fixed when each edit is typed. Continuing to type does not extend older edits.
Only successful round trips teach the budget; failures and detected outages do not.

Input command replies carry a terminal-lifetime receipt. Screens carry a late
acknowledgement after a 50 ms settling interval, including when the pixels did
not change. Generic shell prediction uses this heuristic to reject no-echo guesses.
Recognized Claude and Codex editors use matching screens and the expiry budget;
delivery receipts never invalidate a matching older editor frame. The delay gives
the program time to respond, but does not prove it processed or drew the input.

Disconnect, machine/pane changes, scrolling, selection and agent replacement
discard previews. A recognized editor reflows its known draft after resize;
unrecognized geometry hides the preview until a matching box returns.
Previews never modify the real terminal, copied text
or input queue, and never cause input to be replayed. The choice is saved in
`config.json` as `instant_typing` (`auto` or `off`) and `dim_predictions`; a
file without them means `auto` and true.

To diagnose prediction pauses, launch the viewer with
`CORGI_TELEMETRY_DIR=/tmp/corgi-prediction CORGI_TELEMETRY_TRACE=1`.
The existing telemetry JSON records `prediction.*` transitions: unknown input,
unmatched frames, expiry, hidden boxes, unsupported layout, and resumed prediction.
Trace arguments include the pane/provider, input and delivery sequence counts,
pending edits, box size and relative caret. They contain no typed text or screen
contents. Files flush on normal viewer exit or its existing SIGUSR2 telemetry hook.

## Connectivity tests

`bun integration.ts remote --jobs 1` exercises actual OpenSSH and real terminal
viewers against disposable daemons. It requires `ssh`, `sshd`, and `ssh-keygen`.
The suite creates temporary keys/configuration and a userspace TCP fault proxy;
it needs no firewall changes or root access and runs on Linux and macOS.
Cases cover one-way stalls, a full network blackhole, automatic recovery,
immediate retry during an RPC or SSH handshake, repeated disconnects,
independent local interaction, daemon replacement, and input and pastes held
through outages.
They also cover cached cards on reopening and compare typing echo latency with
plain SSH through the same proxy at a simulated 120 ms round trip. Unit tests check
stream/RPC ordering, stale frame rejection, input bounds and private cache handling.

For a focused recovery check:

```sh
bun build.ts --test
bun integration.ts remote --jobs 1 -- -t 'shared_master_and_failed_recovery|spotty_connection|retry_aborts'
```

The master test first proves CLI channels share the viewer's TCP connection.
It then strands that connection, strands the next SSH handshake, and strands
the recovered connection again. Local navigation must respond within one second,
local typing must reach its pane within one second, and accepted remote markers
must appear exactly once. Input typed during the stall lands once after it.
`TcpFault.strandNext(n)` makes failed recovery handshakes reproducible without
changing the system network. Retry cancellation also has a unit regression: a
late abandoned task cannot clear or revive its replacement.

`src/instant_input.test.ts` compares wrap/unwrap behavior with sanitized terminal
captures from Codex 0.162.1 and Claude Code 2.1.296, including their different
full-line cursors and long-word handling. It covers corrections, coalesced frames,
ambiguous acknowledgements, expiry, reconnect/resize, unsupported input and copy/
replay isolation. The SSH suite replays these captures in a real PTY behind 240 ms
round-trip delay and withheld responses, testing local wrap/unwrap, the off switch
and automatic recovery without duplicate input. Shell and sign-in tests use a
one-second one-way delay; a raw no-echo prompt verifies acknowledgement-driven
retraction and retraining on the same row. No model calls are needed.

OpenSSH documents [Unix-socket forwarding](https://man.openbsd.org/ssh#L~4)
and the [client configuration](https://man.openbsd.org/ssh_config).

## Links to localhost

A link in a remote pane opens in this computer's browser. One to that machine's
own loopback (`localhost`, `127.0.0.1`, `[::1]`, or a wildcard address servers
print, such as `0.0.0.0`) opens through a forward of its port. Resting the
pointer on the link reserves a port here: the same number when it's free, else
the next one up, else any. Corgi then draws the link pointing there, so the
terminal's own Cmd+click opens it forwarded, as a click or Ctrl+click does.
The bottom line shows where it goes when the port differs. Only the link's host
and port change; its path, query and fragment stay as the server printed them.
A server listening only on the machine's loopback, such as
`python -m http.server -b localhost`, gets a link button on its workspace's
row the same way.

A reservation holds nothing on the machine until the first request or a click
realizes it. Until then it isn't listed, any forward that wants its port takes
it, and it expires a minute after the pointer leaves. Realized forwards last as
long as the viewer.

A sign-in link can include a callback to the remote machine's loopback, such as
`redirect_uri=http://localhost:1455/auth/callback`. Corgi forwards the callback
on the same local port before opening the link. If that port is busy, the link
opens as written without setting up any forwards.
A forward created for the callback closes after five minutes without traffic.
Once traffic has passed and the last connection closes, it closes after one
minute. Reopening the sign-in link starts a fresh five-minute window.

Programs on a remote machine open links the same way. On a Linux machine with
no browser of its own, with no display or reached over SSH, each pane's
`BROWSER` names Corgi's helper, which hands a web link to the viewer in use; the
viewer opens it as a click would, so `gh auth login` or a dev server's "open in
browser" works there. When that viewer can't open it here, being on the pane's
own computer or without a browser itself, or none is attached, the link goes to
the pane's previous `BROWSER`, then the system's opener, else the helper prints
it. So does a link from a machine not shown since Corgi connected to it; one
shown before opens its links at once from the background. A program that
ignores `BROWSER`, or a shell started before Corgi set it, opens links as it did
before. Corgi leaves `BROWSER` alone on a Linux desktop, whose programs open
links on its screen, and on macOS, where tools such as Vite open it as an
application.

`./go.ts --sandbox forwarding` opens a world to try this in: `devbox`, a
stand-in machine, runs a dev server.

Over SSH, each connection is an `ssh -W` on a master of its own, so a page
loading can't hold up typing or pane updates. The machine's SSH server must
allow TCP forwarding (`AllowTcpForwarding`, on by default).

The machine's hover card lists realized forwards under **Forwarded ports**: the port there,
the server on it when the machine's port tracker knows it, the port here, and its
open connections or why the last one failed. As with the resource card, hovering
a port selects it, and clicking one or pressing an arrow over the card holds it
open for the keyboard.

Click **+ Forward port** (or press `f` or `+` while the machine card is open, or right-click
the machine's header and choose **Forward port**) to forward a remote port manually. Type the
remote port and press `Enter`: by default Corgi uses the same local port (or the next free
one if it is already in use) and shows it beside `▸ localhost:…`. Click `▸ localhost:…` or
press `Tab`, `→`, or `:` to expand and edit the local port; typing a remote port that is
already forwarded with a new local port moves it there. Manual forwards are saved on the
machine's profile in `remote/machines.json` and restored when the viewer restarts; stopping
one with `x` removes it. Auto-forwarded links remain for the viewer session only.

| Key | Does |
| --- | --- |
| `f` / `+` | Forward a port manually (`Tab` / `→` / `:` edits the local port) |
| `↑` `↓` | Select a port (`j` / `k` when held open) |
| `Enter` | Edit the selected forward's local or remote port (`e` also works) |
| `o` | Open its link again in the browser |
| `g` | Jump to the remote pane serving the port, when known |
| `x` | Stop forwarding it |
| `Esc` | Close the card (or cancel adding/editing) |

## Image uploads

Remote image pastes show a small bar above the caret (below it at the top of a
pane). The bar overlays the terminal without changing its layout. It follows
the visible caret as you type or wrap, and stays within the original pane.

“Preparing…” covers the host clipboard read and SSH startup. Upload percentages
come from bytes read by the remote helper, not bytes queued locally. “Uploaded”
means the remote file was saved; it does not claim that the agent has processed
the image. A failed upload shows an error. Switching machines or losing the
connection cancels the upload and removes its indicator; a paste is never replayed.

The internal `__remote-image` helper emits bounded `{"received":N}` lines before
its final `{"path":"…"}` line. Older viewers still read the final line. With an
older helper, a new viewer stays indeterminate until the final path arrives.
No daemon/viewer protocol or saved format changes are needed.

## Port and protocol compatibility

This implementation was ported from `feature/remote-ssh` onto the current
TypeScript daemon and viewer. It retains native provider UIs and conservative
Codex/Claude composer prediction and learned plain-terminal echo for other prompts.
Transport is currently native stdio over OpenSSH, with Unix-socket forwarding
as a compatibility fallback; WebTransport negotiation
and direct agent presentation remain future work described in `remote-access.md`.

The optional `input_receipt` result and `input_ack` surface fields are additive;
older viewers ignore them. Receipts are ephemeral and do not change saved formats.
Correlated request IDs belong to one connection; link sequence numbers survive
reconnects. Cached replies acquire the new request ID when replayed, and only
contiguous acknowledgments release cached results. Links and streaming are
additive capabilities; new handoff fields default to
empty state when absent. Use matching builds on the two machines for remoting.
