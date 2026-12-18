# Workspaces, activity and worktrees

A workspace groups tabs and agents around a folder. Its sidebar shows activity,
optional resource readings and linked Git worktrees. Its root stays at the folder
chosen when creating or editing it; changing directories inside a tab, reordering
tabs or deleting a linked worktree a tab is in does not change that root.
`corgi workspace edit ID --cwd DIR` moves it.

You can close every workspace. The pane area then holds a **Create workspace**
button, chosen from the start: Enter, a click, or the sidebar's `[ + ]` opens
the New workspace dialog. A fresh install starts there after onboarding, and
Corgi keeps starting there until you make one.

The New workspace dialog starts at the folder of the last workspace created with
it, or at the current workspace's folder until then. Cancelling it changes
nothing.

## Follow activity

| Indicator | Meaning |
| --- | --- |
| Working | Agents currently running a turn |
| Needs input | Agents waiting for an answer or approval |
| Unread | Agents with a completed turn you have not acknowledged |
| Tool count | Reported tool calls while you were away |

Away counts clear while a focused viewer watches the workspace. Working,
needs-input and unread are separate live counts; a new turn does not erase an
unread result. Counts depend on observable provider events, not terminal output
volume, and incomplete provider data can leave gaps.

**Jump to attention** (`prefix f` in the Corgi preset) visits waiting agents
before completed ones. Visiting acknowledges attention without answering the
agent. Completion sounds stay quiet for a pane focused in a watching viewer;
input requests can still sound. **prefix m** toggles sound in the Corgi preset.

Hover an agent to inspect its activity, children, usage and background commands.
A `≥` marks partial usage coverage; **Last reported** means a task list may
be stale. These are observations, not process controls or a billing statement.
[The harness guides](agents_overview.md) explain how Corgi obtains them.

**Corgi setup → Clever Corgi** selects the inference provider and switches
activity summaries, worktree briefs and Smart Links. Auto chooses a provider
from launch history and keeps it once it answers. These features use the
provider login and consume model usage. Activity labels and link names are
inferences; they do not establish agent lifecycle or verify page titles.

Its **Auto-retry capacity errors** switch, on by default, starts a Codex turn
again when the model was at capacity: after 15s, 1m, 2m, 5m and 10m, then it
gives up. Until then the agent's row shows a yellow ‖ and the time left. A
retry waits while you work in that pane, and Esc there calls it off. It needs
Codex on its shared app server; a Codex with a server of its own leaves the
failure as it is.

## Order workspaces by activity

Turn on **Corgi setup → Workspaces → Auto-order workspaces** to let the
workspace list follow your work. Workspaces you worked in lately form an
active group at the top, in the order they had; the others sink below it,
most recently used first.

- **Activity** is an agent in the workspace running a turn, with or without a
  pane, or you typing or pasting into one of its panes. Creating or
  unarchiving a workspace counts too. Looking, clicking, scrolling and text
  sent with `corgi pane send` or by scripts don't, and an agent waiting on a
  permission prompt isn't working.
- **Stale after** (default 10 minutes): a workspace idle this long leaves the
  active group. Activity brings it back, at the end of the group. Agents
  going from working to idle and back never move an active workspace. A
  workspace auto-order moves fades out where it was and back in where it
  lands; one you drag moves at once.
- **Fade**: a stale workspace's name darkens in five steps, closer together in
  the first hour, down to the gray of a napping agent. Only the name fades.
  A dashed line under the last active workspace marks where the stale ones
  begin.
- **Archive after** (default 8 hours, or Off): a stale workspace idle this
  long is archived as if you had chosen **Archive workspace**, without the
  review. It waits while it runs a program or script or serves a link, its
  process list can't be read in full, an agent in it works, waits on you or is
  paused until a wakeup, a viewer shows it, or it is the last workspace left.
  A notice names each one archived, and
  `server.log` records why one waited. Switching auto-order on, or lowering
  this, holds archiving back for one full period.
- **Pause**: when nothing happens anywhere for 5 minutes (no agent working,
  no typing, no prompt sent to Corgi), every idle clock stops until something
  does. Lunch, nights, a stopped Corgi and a sleeping computer don't age
  anything. Setup doesn't offer it; `workspace_pause_after` in `settings.json`
  changes it.

Setup offers stale times from 10 minutes up, so stale stays longer than the
pause, and grays out archive times that aren't longer than the stale time.

You can still drag workspaces within the active group, including to the slot
right below it. A stale workspace stays where its idle time puts it, and
nothing can be dropped among the stale ones; such a drop snaps back.
Switching auto-order off keeps the order as it is, without the fade or
archiving.

With several machines in one sidebar, a change on the setup page goes to
every machine connected at that moment, with the switch, "stale after" and
"archive after" as the page shows them. A machine that was offline keeps its
own values, and the page names each machine that differs, such as "off on
buildbox". Changing any setting, or choosing the value already selected,
sends the values shown again and brings that machine in line. Each machine
still runs its own clocks. Without the combined section below, a machine
that orders by activity keeps the places its workspaces hold among the other
machines' and fills them in its own order.

**Combine active workspaces**, on the same page, puts the
active workspaces of every machine in one section at the top, under a gold
"active" heading. Each card names its machine in a dimmed tag. You can drag
cards anywhere in the section, across machines; the viewer on this computer
remembers that order. Stale workspaces stay in their machine's block under
its header. Collapsing a machine hides only that block, so collapsing all of
them leaves just the active section. Selecting a card in the active section,
or cycling to it with the keyboard, leaves its machine collapsed instead of
expanding it.

Two sliders at the end of the page tint the list on this computer. **Workspace
tint** shades the whole workspace list apart from the agents, with or without
auto-order. **Active workspaces tint** puts the active group's cards, and the
combined section's heading, on a band of their own, so you find them without
looking for the dashed line; at full strength the band reaches the same
strength whatever the workspace tint, always short of the selected
workspace's tint. While auto-order is off, it and Combine are dimmed and keep
their values for when it's back.

Try it with `./go.ts --sandbox auto_order`.

## Hibernate panes and archive workspaces

Pane hibernation is a CLI/RPC primitive for scripts and tricks. It stops the
process even when busy, retaining the pane's identity, folder, saved output
and position in the layout. On wake, Corgi resumes a known session; without
a session it restarts the saved agent or launcher command. With no usable
launch information, it starts a shell in the saved folder. Shell variables,
jobs and unsaved interactive application state are not restored.

Hibernating a selected pane leaves it selected and asleep, even with several
viewers attached. Selecting another pane and returning wakes it once. Use
`corgi pane wake ID` to wake it without leaving. Attaching a new viewer
also counts as entering its initial pane. A failed resume waits for another
entry or an explicit retry.

Right-click a workspace and choose **Archive workspace** to review what will
stop before archiving. The review lists agents with their names, status symbols and brand icons:
running first, then unread, then the rest, newest first within each group.
Non-agent processes use the same script and program names as tabs, ordered by
start time; shells are omitted. Served links appear only when present.
Use Up/Down to select an agent and preview its terminal in the bottom half,
then Enter to open it; clicking a row opens it directly. The review stays
above the preview and shows how many more agents are below the visible list.
Hovering an agent previews it instead of the keyboard selection; moving off the
list restores that selection's preview. Arrow keys take over until the mouse moves again. Previewing keeps the
current pane focused and leaves unread agents unread. Tab returns to the actions;
Page Up/Page Down scroll through long lists. Cancel keeps everything running; press
`a` again or click **Archive workspace** to confirm. Archiving
hibernates its panes and hides it from the normal sidebar list. Processes stop
and release memory; saved output and agent sessions remain, but unsaved process
state is lost and served links go offline. A collapsed **N archived** section
at the bottom of the workspace pane keeps archived workspaces accessible.
Click it, or select it with `prefix w` and press Enter or Right, to expand it.
Each entry shows its saved agent states and program counts, largest first.
Use the wheel or Up/Down to browse long archived lists. Opening one unarchives it;
entering each pane opens a shell with its restore command ready for Enter.
Agents and other programs wait for you to run those commands. Its menu's **Unarchive workspace** reveals it
without waking any panes. Keep at least one workspace active.
Starting new work in an archived workspace, or moving an awake pane into it,
also makes the workspace visible again. Jump to attention, next and previous
workspace, and last workspace pass over archived workspaces.

Hibernation accepts working, blocked and newly starting agents, including
those that have not reported a session yet. A batch checks that all pane IDs
exist before stopping any. Archiving converts live headless agents to hibernated
tabs, keeping their session identity and event output for later recovery.
Saved hibernation and archive state survive daemon reloads and restarts.

The CLI exposes the same operations directly, without the review window, for scripts and future parking tricks:

```sh
corgi pane hibernate 12 14 18
corgi pane wake 14
corgi workspace archive 3
corgi workspace unarchive 3
```

`corgi list --json` and `corgi workspace list --json` include `dormant`
and `archived`. The corresponding session commands are `pane.hibernate`
with `targets`, and `pane.wake`, `workspace.archive`, `workspace.unarchive`
with `target`. Repeating an operation is harmless. Beyond
[auto-order](#order-workspaces-by-activity), core does not choose when to
park idle workspaces; other policies belong in a script or trick.

Try an isolated example with `./go.ts --sandbox hibernation`.

## Inspect resource use

Hover the workspace's resource row for CPU, memory and disk history plus a
process table. Click a metric's header to sort. **Corgi setup → Resources**
turns readings on or off; sampling stops when no viewer displays them. Unified
View has no resource row; hover a workspace's line for its card.

Click a process, press an arrow over the card, or press prefix `R` (`corgi
action resources`) to hold the card open for the keyboard. Its rows then stay
put: new processes join at the foot, and ended ones read "exited". The bar
under the table says where the selected process runs.

| Key | Does |
| --- | --- |
| `↑` `↓` | Select a process |
| `←` `→` | Sort by another column |
| `Enter` | Go to the pane it runs in |
| `t` / `k` | SIGTERM / SIGKILL, once pressed again to confirm |
| `space` | Tag it, or untag it, and move down |
| `c` | Tag it and the processes it started |
| `u` | Untag all |
| `Esc` | Cancel a signal, or close the card |

As in htop, a signal goes to the tagged processes, or else to the selected
one, and never to a whole process group.

CPU uses one core as 100%, so a workspace can exceed 100%. Memory is summed
physical footprint on macOS or RSS on Linux; shared mappings may overlap.
Disk rates cover attributed disk traffic, not network traffic. Missing metrics
are omitted rather than shown as zero. **CPU busy** is a host/workspace
utilization heuristic, not proof that a particular process is stalled.

Attribution follows pane/headless-session processes and descendants. Brief,
detached, remote or container processes may escape it. Partial readings are
estimates; resource collection does not call a model.

## Push commits

A workspace with commits its upstream lacks shows `↑` and their count; click
it to push. Hover it for the unpushed commits. Hovering the card's heading
shows the review panel dimmed on **all**, and hovering a commit shows it on
that commit. A click opens that review; so does Enter, after an arrow holds
the card open for the keyboard (`↑` `↓` select, `Esc` closes it).

## Create or choose a worktree

In the [agent picker](agent-launcher.md), press `w` and type in **Branch** to
filter the checkouts. Arrows or a click fill the field with a choice; Enter
switches to it. An empty field shows all checkouts.

When the typed name has no exact match, **+ Create “name”** appears alongside
any partial matches, lit in green while it's the selection. Enter or the
**↵ create** button plans it.
**From** appears for a new worktree, defaulting to the repository's local
default branch; Tab lets you search for another base. **Folder** previews
the destination from the configured template.
Reopening a planned worktree keeps its name and base, with all checkouts
shown until you edit the name.

The worktree is created only when an agent, saved command or terminal launches.
Escaping the picker leaves nothing behind. An existing branch/folder or an
invalid branch name returns you to the form without launching.

**Corgi setup → Source control** sets the folder template. The default is
`$PROJECT_ROOT/.worktrees/$NAME`; `../$PROJECT_NAME-$NAME` puts it beside the
project. Supported variables are `$PROJECT_ROOT`, `$PROJECT_NAME`, `$NAME`
and `$HOME`; a leading `~` also means home. The branch's slashes become
hyphens in `$NAME`. Relative paths start at the primary checkout.
A new worktree inside the project is locally ignored through `.git/info/exclude`.

## Browse and compare worktrees

Hover the sidebar's worktree count or run `corgi action worktrees`.
Arrows or the wheel browse; Enter focuses its agents. For an empty worktree,
Enter restores recent conversations asleep, waking the focused one, or opens
the picker if there are none. Agent membership follows observed working
directories and successful edits; uncertain observations can retain a previous
association.

The count excludes the primary checkout and missing prunable registrations.
Corgi does not prune Git metadata or fetch remote updates for this view.

| Reading | Interpretation |
| --- | --- |
| Ahead / behind | Commit counts against the local default branch |
| Included in main | Ancestry proves the checkout's HEAD is reachable there; squash merges are not inferred |
| Changed files | Local staged, unstaged, untracked or conflicted changes |
| Stale | A refresh failed; retained data may be out of date |

The comparison uses the local counterpart of `origin/HEAD`, then `main`,
`master` or `trunk`; without one, comparison is unavailable.
Enabled worktree briefs summarize commits and diffs while the overview is
open. Press `r` to refresh them. Review changes with `e` or the worktree
name's menu in the agent list; see [Review changes](reference.md#review-changes).
That menu also has Open folder, which focuses a shell already waiting
at its prompt in the worktree or opens a tab there.

## Remove a worktree

Pin the overview, select a worktree, then hold Backspace/Delete. The footer
states what will be lost and which agents close. Release before completion
to cancel the hold.

Removal closes that worktree's agents and runs `git worktree remove --force`:
**uncommitted files are discarded; the branch and its commits stay**.
Locked worktrees and checkouts containing an open workspace are refused.

Once Git is deleting, Esc stops Git but cannot restore files already removed.
A stopped removal can therefore leave a partially deleted checkout. Read the
result in the footer before retrying or using that checkout.
