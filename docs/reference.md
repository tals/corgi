# Using Corgi

Corgi keeps terminals and agents running in workspaces. Each workspace has a
folder, tabs and split panes. Start with the [installation guide](../README.md);
building and working on Corgi are covered in [HACKING](../HACKING.md).

## Set up and import

Run `corgi` to start or attach. `corgi onboard` reopens setup; inside Corgi,
click the corgi badge or press **prefix i**. Choose a shortcut preset and a
prefix. The cmux preset is available on macOS.

**prefix** means press the prefix, release it, then press the next key.
Press it twice to send it to the program. **prefix ?** opens the current
keymap; **Corgi setup → Keymap** changes it. Command shortcuts need host
forwarding. Setup can install a Ghostty configuration block on local macOS;
it affects Ghostty globally and requires a Ghostty configuration reload.

The import step lists real sessions, regardless of the shortcut preset.
Select workspaces and review what will happen before importing, or choose
**Skip import**. Expanding a workspace's preview does not change its selection.

| Source | What comes across | What happens to the source |
| --- | --- | --- |
| tmux | Folders, window names, split layout and recent output; editable restart commands where available | Programs keep running in tmux. Corgi opens shells; suggestions do not run automatically. |
| Herdr copy | Layout, folders and known agent resume suggestions | Source sessions keep running. Suggestions do not execute automatically. |
| Herdr handoff | The whole source session, including its running processes and PTYs | Ownership moves to Corgi. Start Corgi outside the Herdr session being moved. Requires compatible Herdr support. |
| cmux (macOS) | Saved workspaces, readable surfaces, folders and approximate layouts where needed; browser URLs as text | Processes remain in cmux. Corgi starts new shells. |

Copying cannot transfer arbitrary application memory or a shell's environment.
Import notes identify partial recovery; a failed import does not complete setup.
Even an isolated Corgi environment imports from real source sessions.

## Tabs and panes

**prefix c** opens the [agent and terminal picker](agent-launcher.md).
**prefix N** creates a workspace; choose its name and folder, then press Enter.
The name starts as the folder's and stays as created until you rename it.
Missing folders can be created from the folder picker. A name already in use
gets a number: "Foo", "Foo · 2".

Click a tab, pane or sidebar agent to focus it. Drag split dividers to resize.
Right-click tabs, panes and agents for their actions; hold Shift when an
application captures the mouse. Drag workspace rows to reorder them.

The sidebar defaults to **⊟ Dual View → By Workspace** with **Adaptive** order, showing the workspaces above
and the current workspace's agents below grouped by activity.
Open the dropdown next to **agents** and hover a view or move with ↑/↓ to preview it.
Click a view or press Enter to keep it. Click a sort chevron (`Adaptive ▶ ● ○ ›` or `Manual ›`)
or press → to open **Sidebar options**. Sort order and **Show brand icons** apply across views.
Enter or click saves the focused choice. Esc returns to the views, and Esc again dismisses the menu.
**Corgi setup → UI Style** offers the same controls and a choice of Left, Top, or Auto position.

In `config.json`, the sidebar's settings share one object:

```json
{
  "sidebar": {
    "mode": "unified",
    "scope": "workspace",
    "sort": "activity",
    "brand_icons": true,
    "position": "left"
  }
}
```

The defaults are Dual, By Workspace, Adaptive (`"activity"`), brand icons on, and Left.
Existing configs keep the active view's sort when they move to the shared setting.

Under **Unified View**, **By Workspace** shows every workspace and its agents in one tree.
With **Adaptive** order, each workspace shows starred agents first, followed by working, ready,
idle, and done agents without section headers. **Unified View → All agents** shows one row per agent across
workspaces—grouped by activity sections under **Adaptive** order, or by workspace under **Manual** order.
As you scroll, the workspace name stays above its agents, with the linked worktree name beneath it
when applicable. Click a workspace heading to fold or expand it. Ctrl-click to apply the same change
to all workspaces on that machine. Drag agents within their activity group in Adaptive order.

Under **⊟ Dual View**, **By Workspace** shows the current workspace's agents; with **Adaptive** order,
they are grouped by activity: working (including those waiting on you, in warm, and paused ones), ready to read,
idle and done. A new agent stays dimmed in working through startup and idle,
until its first prompt starts work. Each section keeps the order you drag it
into; an agent that enters one goes on top. Agents next to each other in a linked worktree share a ⌥
label, and ⌥ main marks where they stop. Click a section's header to fold it;
done starts folded. Right-click an agent and choose **Star** or **Unstar**
(`s` while the menu is open). Starred agents stay in the top **★ starred**
section as their activity changes. Dragging only reorders agents within
their section; it never stars or unstars them. Stars and order are shared
and saved with the workspace; they don't move panes. Stars follow conversations
when closed and resumed in that workspace, and show beside their titles in
its new-tab history.
**Dual View → All agents** shows agents from all workspaces under their workspace headings
without activity section headers—with starred and recent agents first under **Adaptive** order,
or in your dragged order under **Manual** order.
Under **Manual** order, **By Workspace** and **All agents** show agents in your dragged order and mark starred agents with ★.
New agents go on top, or first in their existing linked worktree group. Starring does not change the selected order.
On upgrade, previous **This workspace** and **All** choices migrate to the matching **Dual View** layout.

Use **prefix w** to choose a workspace, **prefix a** to choose an agent, and
**prefix g** to search agents in the Corgi preset; in the focused agent list,
`/` searches and Esc returns to the list. Arrow focus crosses between
the sidebar, panes and review panel. **prefix b** hides or shows the sidebar.
Opening an agent from a tab, search, or a shortcut keeps the sidebar still
if its name is visible. Otherwise, Corgi unfolds its group if needed and
centers the agent as far as the list allows. Offscreen ↑ and ↓ badges include
agents inside folded groups, sections, and machines; click a badge to unfold
them if needed and center the nearest agents it counts without changing focus.
[Workspace activity and worktrees](workspaces.md) explains its indicators.

In **Dual View** and **Unified View**, focus the agent list with **prefix a**.
Use **Space** to toggle individual agents or **Shift+↑/↓** to extend a range.
Press **m** to star, unstar, mark unread, or close the [selected agents](agent-selection.md).
Switching layouts keeps the selection, including agents hidden in the new view.

You can also switch layouts with `corgi action compact-sidebar`.
In **Unified View**, click a workspace's bar (outside its Git and worktree controls)
to fold or unfold it (or select an empty workspace in **By Workspace**), or drag it to reorder workspaces.
From the keyboard, Left folds an agent's workspace and Right unfolds a folded line.
With remote machines, a shaded line names each machine above its workspaces;
click it to fold them.
An agent's line shows its status glyph. In terminals that show images, it also
shows the agent's logo. Hover an agent's line for its activity. Hover a
workspace's line for its resource readings. Each discovered server link has its own
row at the bottom of the expanded workspace bar. Click the link or press Enter
to open its URL. Click the tab number and name on the right, or press Right on
the row, to focus the pane running the server. A warm **!** replaces **↗** when recent server output contains a
stack trace. Hover the row for the reason and full URL. A folded workspace
shows how many links need attention, such as **2!**. The mark clears as fresh
output pushes the trace out of the last 24 lines. Servers that write to the
same pane can share a warning. Servers with separate log files are checked independently.
Archived workspaces appear in **Dual View**.
With the sidebar on top, wide bands split the agent list into two independently scrolling columns: workspaces keep sticky column assignments in **Unified View → By Workspace**, **Unified View → All agents (Manual)** and **Dual View → All agents**, activity-sectioned views (**Dual View → By Workspace** and **Unified View → All agents** in **Adaptive** order) put starred and working agents on the left and ready, idle and done agents on the right, and a single workspace in **Manual** order absorbs promotions with boundary slack while hover pauses automatic reorders.
**Dual View** puts workspaces beside the agent columns. The same layout choice applies on the left and on top.

Drag terminal text to copy it; hold Shift over mouse-aware applications.
A line the terminal wrapped copies as one line.

**Smart Copy**, on by default under **Clever Corgi** in Corgi setup, also
tidies what a drag copies, after [Trimmy](https://github.com/steipete/Trimmy).
A command an agent wrapped onto up to four indented rows, split with trailing
backslashes, or continued after `|` or `&&`, pastes as one line, without its
indent or a leading `$ ` prompt. A wrapped row that could be a command of its
own, starting with a plain word such as `make` or `helm` or with a `./script`,
stays separate unless the row above ends in a flag or an open quote: `npm install react` wrapped
before `vite` keeps its two lines. Other text, such as YAML, a list, a stack
trace, a here-document or a code block, keeps its lines and loses only the
indent they all share. A triple-click over several lines is tidied the same way; a single
line is only trimmed and loses a leading `$ ` prompt. A path the agent split
exactly at the pane edge can join the next word without a space, because it
looks the same as a long URL running on. Hold Alt or Ctrl when you press to
copy the text exactly as shown. On macOS, Ghostty may turn a Ctrl press into a
right-click, which opens the pane menu; use Alt there. A pane whose
application takes the mouse is never tidied, Shift drags included, and text an
application copies itself is never changed. The copy notice says **Copied as
one line** for a joined command, and **Copied to clipboard** otherwise.

The wheel enters scroll mode. There, `j/k`, PageUp/PageDown and `g/G` move,
`/` searches, `n/N` repeat the search, `y` or Enter copies, and `q` exits.
Output continues while you scroll.

A file's name in a pane, such as `src/app.ts:42` or `at f (src/app.ts:42:7)`,
links to the file when it is on this machine. Rest the pointer on it to peek:
the card shows that line amid its neighbors, or a log's newest
lines as they arrive, and the wheel scrolls it. Click the name, or a line in
the card, to open the file in a pane beside it, where `z` folds, `F` follows a
log, `e` opens `$VISUAL` or `$EDITOR` at the line, and `q` closes it. Logs and
files over 8 MB are read from their end, so a large one opens at once. A line
deep in such a file takes a scan: the card says how large the file is and
offers to find the line, shows the scan's progress once you click, and keeps
an index of where lines start under the tmp directory, so a later scan of the
same file resumes where it left off. The pane scans without asking.

Closing a tab or pane ends its processes. **prefix u** reopens the latest
recoverable closed agent in the workspace, resuming its conversation; closed
shells and unsaved application memory cannot be restored. **prefix q** detaches
this viewer and leaves the runtime running.

Viewers share processes and layout but keep their own selection and zoom.
A pane takes its size from the last-used viewer displaying it; other viewers
clip or pad it. Hidden panes keep their last size.

In the tmux preset, **prefix l** returns to the last visited tab in the current
workspace, and **prefix L** returns to the last visited workspace. Press again
to toggle back. Each viewer keeps its own history, including shell tabs. If the
previous target has been closed, Corgi shows a notice and keeps the current
selection. The `last-tab` and `last-workspace` actions can also be bound in any
preset through the shortcut editor.

After a crash or reboot, Corgi restores saved layout and output. Recorded agent
sessions return dormant and resume when their pane enters focus; other panes
start new shells unless explicitly hibernated. Scripts can use `corgi pane
hibernate ID` and `corgi pane wake ID`;
[workspace archiving](workspaces.md#hibernate-panes-and-archive-workspaces)
keeps a whole workspace asleep and out of the normal sidebar list.
Recovery cannot restore arbitrary process memory. See
[reload and recovery details](../HACKING.md).

### Customize shortcuts

Open **prefix ?**, then **Ctrl+E**, or **Corgi setup → Keymap → Customize**. Use `/` to filter by action name, arrows or Tab to select a shortcut, and Enter to edit it. Click an alternate to edit that exact binding; `+` adds another. **Ctrl+L** hides or shows alternatives. The `◇` symbol means your prefix; direct bindings have no diamond. All text uses ordinary terminal cells, including the stacked Focus and Swap keycaps.

Help caps at 112 columns and adapts to the available space. Focus and Swap
stack when necessary while keeping their directional arrangement. In very
narrow terminals, Panes follows Tabs before the remaining sections. Long
bindings wrap, and a scroll indicator marks content outside the visible area.

Every edit opens a compact dialog. Controls use unfilled outlines, color,
and bold, with a green focus marker. Short or narrow terminals use a denser
layout. Arrows move between controls; Enter chooses. Select a binding chip
to edit that alternative, or `+` to add another. **Use prefix** toggles whether
the shortcut follows the prefix or runs directly. Record a shortcut to capture
its modifiers. `◇` denotes the prefix and `⇧` denotes Shift.

For **Select tab** and **Select workspace**, the Keys dropdown offers numeric
and function-key ranges (`[1..9]`, `[F1..F9]`), or an arbitrary ordered set recorded one key at a
time. Enter finishes recording a set; Backspace removes its last key. Only
key sets have a separate modifier dropdown: Ctrl, Alt and Shift toggle
independently with Space, Enter or a click. The menu stays open for multiple
changes. A dash means only some keys have that modifier; toggling it applies
it to the whole set. Dropdowns open below their fields; Esc closes a dropdown
first, otherwise it cancels the entire edit.

**Remove** or Backspace deletes the selected binding and selects the next
remaining binding. Keep pressing Backspace to clear the action. Ctrl+Z or
Cmd+Z undoes removals one at a time. **Save** applies all edits to the action;
**Cancel** discards them. **Use defaults** restores the action's preset bindings;
Save applies the restoration. The defaults row stays hidden when the bindings
already match the preset, without moving the controls or resizing the dialog.
A conflicting key
shows its current owner before **Move** saves it. A member of an indexed set
cannot be reassigned separately.

Overrides live in `$XDG_CONFIG_HOME/corgi/config.json`, normally
`~/.config/corgi/config.json`, beside the other settings you choose: `preset`,
`prefix`, `language`, `theme`, `corgi_intensity`, `resources` and
`worktree_folder`. Corgi writes the file only when you change one of these in
onboarding, setup or the shortcut editor, so it can live with your dotfiles,
symlinked or not. It writes through a link, keeps the file's mode, and
leaves a read-only file as it is.
Add a `keys` object:

```json
{
  "preset": "corgi",
  "prefix": "ctrl+b",
  "keys": {
    "new": ["prefix+y", "ctrl+alt+n"],
    "split:right": "prefix+v",
    "tab": "prefix+1..9",
    "close": []
  }
}
```

To change the prefix, search for **Prefix key** in **prefix ?**, click its header label, or press **F2** there. In **Customize Keys**, **Up** from the first shortcut selects the prefix header; **Enter** opens it. It uses the same editor as other shortcuts: use the arrows to move between controls, press **Enter** on the shortcut field to record a key, then **Save**. **Esc** cancels. **Corgi setup → Keymap → Prefix** opens the same editor.

You can also set `"prefix": "f9"` in `config.json`. The prefix uses the same single-key grammar as shortcuts: for example `"ctrl+space"`, `"ctrl+\\"`, `"alt+x"`, or a Unicode character. Escape stays reserved for canceling. The prefix takes precedence over preset shortcuts on that key; custom shortcuts cannot reuse it. Pressing the prefix twice sends it to the pane. Printable prefixes remain ordinary text in setup and launcher form fields.

Existing `ctrl_a` and `ctrl_b` settings migrate to `ctrl+a` and `ctrl+b`. Downgrading is intentionally asymmetric: `ctrl+a` becomes `ctrl_a`, and any other explicit prefix becomes the old default, `ctrl_b`. A custom prefix is lost on downgrade.

An omitted action inherits the preset. A string replaces all its shortcuts;
an array supplies alternatives; `[]` unbinds it. Action names are those used
by `corgi action`; append an argument with a colon, such as `focus:left`.
`tab` and `goto-workspace` each describe a complete indexed set. Numeric and
function-key ranges expand in order. For another layout, use an explicit set:

```json
{ "tab": { "keys": ["prefix+&", "prefix+é", "prefix+'"] } }
```

Each key in that set selects the corresponding tab, starting with tab one.
Use a literal single character, or `space`, `enter`, `tab`, `backspace`,
`insert`, `delete`, `home`, `end`, `pageup`, `pagedown`, an arrow name, or
`f1` through `f25`. Spell a literal plus as `plus`. Modifiers are `ctrl`,
`alt` (`opt`), `shift`, and `cmd` (`super`). Unmodified uppercase ASCII letters imply
Shift. Escape and the configured prefix key are reserved.

Bindings follow the logical characters received from the terminal, so a set
can use the characters on your keyboard instead of assuming a US number row.
They do not track physical key positions after changing layouts. Some key
combinations require terminal forwarding or an enhanced keyboard protocol;
for example, legacy terminals cannot distinguish Ctrl+I from Tab or Ctrl+M
from Enter. The recorder shows what Corgi actually receives. Command/Super
also requires host forwarding. Its toggle appears only for an existing or
recorded Command binding; ordinary modifier choices do not assume support.

Edits reload in open viewers. Corgi reads each shortcut on its own, in file
order: one it can't use, such as an unknown action, a malformed key or a key an
earlier override already took, is skipped with a notice that names it, and the
rest apply. Other settings fall back the same way, one at a time. Saving
rewrites only what changed, so a skipped entry stays in the file until you fix
it. Invalid JSON leaves the working bindings active; viewers refuse to save
over it or over a stale editor.

A custom shortcut replaces an ordinary preset binding only when both its chord
(key and modifiers) and prefix mode match. Direct and prefixed shortcuts
coexist. Indexed sets must be changed as a whole. If you unbind help, run
`corgi action keybindings` from a pane to reopen the editor. Remove an action's
override to inherit its preset again.

### All shortcuts

These are the preset defaults printed by `corgi keys`; the interactive help shows your active overrides. Keys without `prefix` are held
with their modifiers. In resize mode, `h/j/k/l` resize and another key exits.
tmux tab numbering starts at zero; other presets start at one.

| Action | Corgi | tmux | Herdr | cmux |
| --- | --- | --- | --- | --- |
| Undo layout change | `prefix Ctrl+Z` | `prefix Ctrl+Z` | `prefix Ctrl+Z` | `prefix Ctrl+Z` |
| Redo layout change | `prefix Ctrl+Y` | `prefix Ctrl+Y` | `prefix Ctrl+Y` | `prefix Ctrl+Y` |
| Filter workspace machines | `prefix M`, `prefix Shift+M` | `prefix M`, `prefix Shift+M` | `prefix M`, `prefix Shift+M` | `prefix M`, `prefix Shift+M` |
| Developer connectivity | `prefix ~`, `prefix Shift+`` | `prefix ~`, `prefix Shift+`` | `prefix ~`, `prefix Shift+`` | `prefix ~`, `prefix Shift+`` |
| New tab (agent picker) | `prefix c`, `Ctrl+T` | `prefix c` | `prefix c` | `Cmd+T`, `prefix c` |
| Next tab | `prefix n` | `prefix n` | `prefix n` | `Cmd+Shift+]`, `prefix n` |
| Previous tab | `prefix p` | `prefix p` | `prefix p` | `Cmd+Shift+[`, `prefix p` |
| Last visited tab |  | `prefix l` |  |  |
| Select tab | `prefix 1–9` | `prefix 0–9` | `prefix 1–9` | `Ctrl+1–9`, `prefix 1–9` |
| Rename tab | `prefix T`, `prefix ,` | `prefix ,` | `prefix T` | `Cmd+R`, `prefix T`, `prefix ,` |
| Close tab | `prefix X` | `prefix &` | `prefix X` | `prefix X` |
| New workspace | `prefix N` | `prefix N` | `prefix N` | `Cmd+N`, `prefix N` |
| Edit workspace | `prefix W` | `prefix $` | `prefix W` | `Cmd+Shift+R`, `prefix W` |
| Next workspace | `prefix }` | `prefix }` | `prefix }` | `prefix }` |
| Previous workspace | `prefix {` | `prefix {` | `prefix {` | `prefix {` |
| Last visited workspace |  | `prefix L` |  |  |
| Choose workspace | `prefix w` | `prefix s` | `prefix w`, `prefix g` | `Cmd+P`, `prefix w` |
| Select workspace |  |  |  | `Cmd+1–9` |
| Close workspace |  |  | `prefix D` | `Cmd+Shift+W` |
| Find agent | `prefix g` | `prefix G` | `prefix f` | `Cmd+Shift+P`, `prefix g` |
| Choose agent | `prefix a` |  |  | `prefix a` |
| Agents: toggle selection | `Space` | `Space` | `Space` | `Space` |
| Agents: select consecutive agents | `v` | `v` | `v` | `v` |
| Agents: select all shown | `a` | `a` | `a` | `a` |
| Agents: extend selection up | `Shift+↑` | `Shift+↑` | `Shift+↑` | `Shift+↑` |
| Agents: extend selection down | `Shift+↓` | `Shift+↓` | `Shift+↓` | `Shift+↓` |
| Agents: selection actions | `m` | `m` | `m` | `m` |
| Next agent | `prefix ]` |  |  | `prefix ]` |
| Previous agent | `prefix [` |  |  | `prefix [` |
| Last visited agent | `prefix Tab` |  |  | `prefix Tab` |
| Jump to attention | `prefix f`, `F1` | `prefix F` | `prefix o` | `Cmd+Shift+U`, `prefix f` |
| New agent | `prefix A`, `prefix Ctrl+A` | `prefix a` | `prefix a` | `prefix A`, `prefix Ctrl+A` |
| Mute / unmute sounds | `prefix m` | `prefix m` | `prefix m` | `prefix m` |
| Focus left | `prefix ←`, `prefix h` | `prefix ←` | `prefix h` | `Cmd+Opt+←`, `prefix ←`, `prefix h` |
| Focus down | `prefix ↓`, `prefix j` | `prefix ↓` | `prefix j` | `Cmd+Opt+↓`, `prefix ↓`, `prefix j` |
| Focus up | `prefix ↑`, `prefix k` | `prefix ↑` | `prefix k` | `Cmd+Opt+↑`, `prefix ↑`, `prefix k` |
| Focus right | `prefix →`, `prefix l` | `prefix →` | `prefix l` | `Cmd+Opt+→`, `prefix →`, `prefix l` |
| Swap left | `prefix H`, `prefix Shift+←` |  | `prefix H` | `prefix H`, `prefix Shift+←` |
| Swap down | `prefix J`, `prefix Shift+↓` |  | `prefix J` | `prefix J`, `prefix Shift+↓` |
| Swap up | `prefix K`, `prefix Shift+↑` |  | `prefix K` | `prefix K`, `prefix Shift+↑` |
| Swap right | `prefix L`, `prefix Shift+→` |  | `prefix L` | `prefix L`, `prefix Shift+→` |
| Next pane |  | `prefix o` | `prefix Tab` |  |
| Previous pane |  |  | `prefix Shift+Tab` |  |
| Split right | `prefix v`, `prefix %` | `prefix %` | `prefix v` | `Cmd+D`, `prefix v`, `prefix %` |
| Split down | `prefix -`, `prefix "` | `prefix "` | `prefix -` | `Cmd+Shift+D`, `prefix -`, `prefix "` |
| Resize mode | `prefix r` |  | `prefix r` | `prefix r` |
| Resize left |  | `prefix Ctrl+←` |  | `Ctrl+Shift+H` |
| Resize down |  | `prefix Ctrl+↓` |  | `Ctrl+Shift+J` |
| Resize up |  | `prefix Ctrl+↑` |  | `Ctrl+Shift+K` |
| Resize right |  | `prefix Ctrl+→` |  | `Ctrl+Shift+L` |
| Zoom / unzoom pane | `prefix z` | `prefix z` | `prefix z` | `Cmd+Shift+Enter`, `prefix z` |
| Move pane to a new tab | `prefix !` | `prefix !` | `prefix !` | `prefix !` |
| Close pane | `prefix x` | `prefix x` | `prefix x` | `Cmd+W`, `prefix x` |
| Reopen last closed agent | `prefix u`, `Ctrl+Shift+T`, `Cmd+Shift+T` | `prefix u` | `prefix u` | `Cmd+Shift+T`, `prefix u` |
| Scroll / copy mode | `prefix s` | `prefix [` | `prefix [` | `Cmd+Shift+M`, `prefix s` |
| Paste copied text |  | `prefix ]` |  |  |
| Detach | `prefix q`, `prefix d` | `prefix d` | `prefix q` | `prefix q`, `prefix d` |
| Toggle sidebar | `prefix b` | `prefix b` | `prefix b` | `Cmd+B`, `prefix b` |
| Review changes | `prefix e` | `prefix e` | `prefix e` | `prefix e` |
| Corgi prompt | `prefix Space`, `Ctrl+Shift+K` | `prefix Space`, `Ctrl+Shift+K` | `prefix Space`, `Ctrl+Shift+K` | `prefix Space` |
| Setup | `prefix i`, `prefix C` | `prefix C` | `prefix s` | `Cmd+,`, `prefix i`, `prefix C` |
| All shortcuts | `prefix ?` | `prefix ?` | `prefix ?` | `prefix ?` |

## Review changes

**prefix e** opens the review panel for the focused pane's checkout. Press it
again to focus the panel, and a third time to close it. Esc returns to the pane;
drag the panel's left edge to resize.

| Task | Key |
| --- | --- |
| Review commits and uncommitted changes together | Default view |
| Compare the working copy with HEAD | `u` |
| Pick one commit | `g` |
| Move between file list and diff | Tab |
| Move between hunks | `[` / `]` |
| Search / toggle wrapping | `/` / `w` |
| Select lines / add a note | `v` / `c` |
| Paste notes into the pane / copy notes | `s` / `y` |
| Pin the checkout while changing agents | `p` |
| Show all review keys | `?` |

The default comparison includes changes since the branch diverged from the
default branch. On that branch, it includes work not yet pushed.
**Review changes** on a worktree heading starts a Reviewer agent there and
pins the panel to that checkout.

Pasting notes does not press Enter. For a pane without bracketed paste,
such as a bare shell, notes are copied instead. Notes belong to the viewer
and disappear when it exits. The panel reads Git without modifying the
repository; binary and oversized files show a notice instead of a diff.

## Ask Corgi

**prefix Space** opens the Corgi prompt over any pane, and closes it again.
In the Corgi, tmux and Herdr presets, **Ctrl+Shift+K** does too, in terminals
that report Shift with Ctrl (the Kitty keyboard protocol); plain Ctrl+K stays
with the pane.
It runs one of your agents without a terminal and draws the conversation
itself. It knows the workspace, the focused agent and the others beside it.
The conversation stays when you close the prompt; the status line says when
it needs you or has answered, with a short yip of Corgi's own (muted with
the other dings). Moved to a Corgi pane, it shows in the agent list as Corgi.

| Task | Key |
| --- | --- |
| Send / new line | Enter / Shift+Enter |
| Recall previous messages / return to draft | ↑ / ↓ |
| Browse interactive results | Shift+Tab, then ↑↓ and Enter; Esc returns to input |
| Pick the model and effort | Tab, then ↑↓, → for effort, `/` to search |
| Attach an agent's screen, the selection or the diff | `@` |
| Attach the clipboard's image | Ctrl+V, or Cmd+V with no text copied |
| Remove the last attachment | Backspace in an empty box |
| Steer the turn under way | Type, then Enter |
| Stop the turn | Ctrl+C |
| Continue in a Corgi pane of its own | Ctrl+O, or `/pane` |
| Commands (`/new`, `/erase`, `/incognito`, `/memory`) | `/` |
| Close | Esc |

Replies can link to a commit as `[review](abc1234@/project)` or an endpoint
comparison as `[changes](main..topic@/project)`. Hover previews the diff on the
right; click opens the review tool. Relative folders resolve from the prompt's
workspace, and `~/` works. Code spans such as `HEAD@.` and `abc1234@/project`
also work. Standalone hashes and hash ranges in normal prose are recognized
automatically in the prompt's workspace, including hashes made entirely of
digits or letters. Git verifies bare hashes in a cached batch before making
them interactive, so unrelated numbers stay text. Old `commits` blocks render as inline links.
The hover preview overlays the right side; opening review makes room for it.
In a narrow terminal,
clicking opens review at full width. Plain ↑↓ recall messages into the input;
modified arrows keep their text-selection behavior, and returning past the
newest recalled message restores the draft and caret.

The pane you opened it over goes with your next message, as a chip at the
start of the input; Backspace drops it. `@` adds another agent's or shell's
recent screen, the text selected in a pane, or the workspace's `git diff`.
An `@` search may run to several words. `@` also offers your other
workspaces: one attached tells the model what runs there, and its agents,
panes and diff join what `@` offers. Type `/` in an empty box to list the
commands.

A pasted image, or a pasted or dropped image file, becomes an "Image 1" chip
and goes to the model as an image (OpenCode 2 gets its file's path); point at
the chip to see it. Ctrl+V reads this machine's clipboard, so over SSH an
image pastes only from a terminal that sends paste events.

Corgi remembers in Markdown files beside its settings, as OpenClaw does: a
curated `MEMORY.md` it always starts with, a log per day of which it starts
with the last two, and a note per workspace. What you ask it to remember goes
to today's log; a log line its searches keep finding (three times, on two
days) moves to `MEMORY.md` the next time a conversation starts. `/new` gives
the conversation it ends one unseen turn to store what's worth keeping, and
the conversation stays in Resume. `/erase` deletes it instead: its transcript
and the memory lines it added with `corgi memory`, not ones you wrote yourself.
Direct file edits show "Memory updated"; `/erase` leaves those edits in place.
`/incognito` starts one that keeps neither; its `corgi memory` only reads.
`/memory` browses the files in the card: `/` or typing searches, Enter edits
a line, Tab adds one to its file, Backspace twice removes it, Ctrl+E opens the
file in your editor. The model searches and
writes the same files with `corgi memory search`, `get`, `add` and `forget`,
which run without asking.

The model drives Corgi through a `corgi` tool that only its own session
has: each call gives a command's words, and Corgi runs that command without a
shell. Claude Code reaches it inside its own process, Codex as a tool of
the thread, and Pi through an extension loaded into that session alone.
OpenCode and omp take no such tool, so their sessions run `corgi` in their
shell and pass `--chat ID` to `corgi memory` and `corgi grep`, as their
instructions say.

A message sent while Corgi works goes to the turn under way rather than
waiting for it, and the conversation marks it steered. Ctrl+C stops the turn,
even one still starting; the input line says "stopping" until it ends.

Ctrl+O moves the conversation to a tab of its own running the same chat, which
goes on with the same session; before you've asked anything it opens a fresh
one there. In the tab, Esc only backs out of menus, Ctrl+C
stops a turn, and `/close` or Ctrl+D in an empty box ends the chat and closes
the tab. Closing the tab stops its session.

The picker opens on Auto, which runs the newest middle-tier model (Sonnet,
Terra) of the agent you run most. Below it, models are grouped by agent, with a
row per account or routed source giving who it's signed in as, its plan and its
limits. The agents you run most come first, opening with the models you run and
then the newest of their lineup; older versions wait for a search. A model's
effort shows at its right; → or a click on Edit opens the levels. Your last pick
is the next viewer's default.

The prompt lists the agents and accounts the launcher shows, so hiding one in
**Manage agents** takes it out of the picker too. Their model lists are read in
the background, a few seconds after Corgi starts, once for each workspace, and
again after **Find agents**; open the prompt before the first arrive and it
says "Loading models…".

Conversation searches show the expression and a count as results arrive. The
latest search previews three conversation titles; earlier searches collapse to
one line. Click a search heading for the workspace and matching excerpts, or
click a title to open that conversation.

## Script Corgi

Commands print text; `--json` prints the daemon's reply as JSON instead. Take
IDs from `corgi list`. `current` means the pane running the command, not UI focus.

```sh
corgi list
corgi tab new --workspace 1 --name Tests --command 'bun test src'
corgi pane split current --right
corgi pane read 3 --lines 100
corgi message 3 --stdin < /path/to/prompt.txt
corgi pane idle --cwd /path/to/project --first
corgi launcher hide codex claude/work --workspace 1
corgi focus 3 --viewer 1
```

`corgi grep --max-age 7d -i 'branch|pull/[0-9]+'` searches past conversation
text in the workspace holding the current directory, its git worktrees included,
newest first. `--workspace` takes another workspace's name or ID, or a directory;
use `'*'` for all workspaces, `--tools` for commands and tool results, `-C2` for
nearby lines, or `-o` for exact matches. Narrow with `--session PROVIDER:ID`;
`--json` returns structured provenance. Each result names the conversation's
cached copy once indexed, one JSON message per line, and a hit numbered 18 is
line 18 of it. The private index refreshes changed conversations automatically,
Codex archives and OpenCode's database included. Patterns are JavaScript regular
expressions. See `corgi grep --help`.

`pane send` types literal input; `--enter` submits it. `message` prompts an
agent through its provider's own channel where there is one (Claude Code's
session inbox, Codex's app server, OpenCode's server, Corgi's Pi and OMP
extension, a headless session's protocol), and otherwise types the text and presses Enter, refusing an agent
that is waiting on a prompt or has a draft Corgi can see in its composer. It takes a pane ID,
`current`, `headless:ID` as `list` prints it, or `provider:session` for a live conversation. `pane close` and
`tab close` terminate their target processes without prompting. Layout changes
do not focus a viewer; `focus` requires an explicit `--viewer` from `list`,
and `workspace switch` and `action` take one too.
`pane idle` lists the panes whose shell waits at its prompt, by workspace then
tab; `--cwd` and `--workspace` narrow them and `--first` stops at one.
`launcher hide` and `launcher show` take agents out of one workspace's launcher
or put them back, as Manage agents' **Show in** column does; `launcher list`
says what each workspace shows.
Commands do not implicitly start a missing runtime.

`corgi usage --json` returns cached usage and history once, one account per
subscription in launcher order. With no daemon it returns
`{"running":false,"accounts":[]}`. It uses the read-only `agent.preview.cached`
RPC and requires a daemon running the updated binary. Each account has raw
`limits`, `history` in the provider's window order, `spend`, `spend_history`, `usage_fetched_at` and
`usage_error`. Limit samples divide each window evenly from its start to its
reset; gaps stay null and decreases remain. Limit history currently retains
14 samples per window. Spend history returns every retained daily reading,
including prior billing periods, as `{day, period_start, used_minor}`; `day` is
the UTC day's start in Unix seconds. The cache retains up to 32 daily readings.
Spend amounts use `spend.exponent` minor units and `spend.currency` (null means
provider credits). Stale readings keep their timestamp and error so consumers
can decide freshness. Consumers choose their own range, sampling, labels and
formatting.

When a coding agent (Claude Code, Codex, Cursor, Gemini CLI, Copilot, or one
that sets `AI_AGENT`) runs these commands through a pipe, `pane read` trims
line ends, shortens rules and collapses blank runs. `--agent` and `--no-agent`
force it either way, as does `CORGI_AGENT_MODE=1` or `0`.

`corgi --help` lists the common commands, and `corgi help --all` all of them;
agent mode prints the full list either way. Use `corgi pane read --help` or
`corgi help pane read` for a command's syntax, or `corgi --skill` for the
[bundled scripting guide](../assets/corgi-skill.md).
[The harness guides](agents_overview.md) cover hooks and headless provider sessions.

### Agents behind a bridge

A local SSH, container or Slurm wrapper can identify the agent its pane shows:

```sh
#!/bin/sh
corgi claim claude --owner "$$"
trap 'corgi claim --clear --owner "$$"' EXIT
ssh -t compute-node claude
```

`claim` enables that provider's existing screen watcher; it does not launch an
agent. The pane defaults to `CORGI_PANE`, or use `--pane ID`. The owner defaults
to the CLI's parent process; `--owner PID` names the long-lived local bridge.
Only that owner can change or clear a live claim. A claim disappears when its
owner exits or the pane ends. Claims survive live reload, not cold recovery.

Run these commands where `CORGI_SOCKET` is reachable: normally the local
bridge, not the remote shell. Screen inference supplies status and completion
notifications when observed work returns to a confirmed idle screen. It can pick
up an agent already working; initial idle alone does not complete a turn.
Autodetected local agents use the same screen-only lifecycle until hooks or the
provider protocol take ownership; a quiet structured source does not switch back
to inferred completion. Screen-only observations are marked as screen-derived,
not backed by remote transcripts, usage, conversation identity or local resume
commands. Clearing a
claim or losing its owner does not complete a turn or erase existing unread
receipts.

For multiple machines, use `corgi machine add HOST` and `corgi --machine HOST list`. The terminal viewer lists all workspaces together; its **all** dropdown filters by machine and shows connection status. See [Machines over SSH](remote.md) for setup, authentication and reconnect behavior. You can also run Corgi directly through SSH (`ssh -t host corgi`); the runtime persists there when the connection drops. Corgi itself does not expose a TCP listener.

## Settings and troubleshooting

Prefer **Corgi setup** for changes. **Panes → Shell** selects the shell for new
panes; **Theme** changes appearance; **Clever Corgi** controls model-backed
features, Smart Links and auto-retrying capacity errors. Settings and launcher
commands survive restarts.
Its model picker is the prompt's: Auto first, then cheap models under each
agent, account and routed source, with heavier ones a search away. Auto is
resolved by Corgi, preferring subscription-backed access, and does not pin a
model in saved settings; an explicit pick does, saved apart from the prompt's.
Neither changes an agent's normal chat model.

For a standard runtime, state lives under `$XDG_STATE_HOME/corgi`, defaulting
to `~/.local/state/corgi`:

| File or folder | Purpose |
| --- | --- |
| `viewer.json` | Setup completion, sidebar and review panel sizes, agent list scroll, workspace order, and the prompt's last model |
| `workspaces.json` | Saved workspace configuration |
| `settings.json` | Runtime settings, including `shell`, `scrollback_limit` (default `10mb`, or `"unlimited"`), and inference choices |
| `recovery/` | Saved layout, terminal output and agent recovery context |
| `account-previews/`, `limit-history/` | Each account's latest usage reading, and its limit and spend history |
| `accounts.json` | The [account inventory](agent-launcher.md#import-an-account-inventory), launch settings, presets and local records of directories Corgi created or forgot. All environments share this file. |
| `accounts/` | Folders Corgi created for accounts. Each new account waits in a private `corgi-account-*` folder in the temporary directory until sign-in completes. |

Settings you choose, including shortcuts and sidebar style, live in `config.json` under `$XDG_CONFIG_HOME/corgi`, defaulting to `~/.config/corgi`. Corgi moves settings from an older `viewer.json` on startup. A `config.json` already there, such as one restored from dotfiles, takes precedence.

When you roll back to the December 2 release, Corgi moves the active sidebar scope and sort order back to `viewer.json`. That release uses two lists, so a unified view becomes a dual view with the same scope and order. Sort choices for inactive views are discarded. On the next upgrade, Corgi uses the choices you made in the older viewer.

An explicit `CORGI_SOCKET` selects another runtime; its workspace/settings
files live beside the socket. Viewer preferences remain shared. Developer
environments can isolate these paths; see [HACKING](../HACKING.md).
Saved inference choices override inference environment defaults.

| Symptom | First check |
| --- | --- |
| A shortcut goes to the terminal or does nothing | Open `prefix ?`, check the preset and prefix, then check host key forwarding. Reload Ghostty after setup changes its bindings. |
| Mouse selection or links do not work | Hold Shift for terminal selection; use Cmd+Shift-click for Ghostty's native link handling on macOS. |
| Image paste fails, especially over SSH | Open **Corgi setup → Terminal capabilities**. The paste notice identifies missing terminal support, tmux interference or clipboard permission. Text paste is independent. |
| An agent is missing or status is wrong | Run `corgi which codex` or `corgi which claude`, then `corgi integration status`. Codex hooks need trust in `/hooks`, once per account; newly installed hooks need a new agent session. |
| An agent in a second account doesn't show its usage or history | `corgi account list` shows the accounts Corgi knows and who signed in; `corgi account add claude NAME --dir FOLDER` adds a folder it doesn't. |
| Usage says Unavailable | Check the provider's login and the reason shown in the launcher; usage failures do not necessarily prevent launching. |
| Installed Corgi seems out of date | `corgi update status` shows installed/running versions; `corgi update --check` checks for a release without installing it. |
| A release needs reverting | `corgi update rollback` switches to the retained previous release, when available. |
| You want fixes before stable gets them | `corgi update --channel test` follows test releases; `--channel stable` goes back, keeping the running release until stable passes it. |

Update commands apply to installed releases. Development or unmanaged builds
use the workflow in [HACKING](../HACKING.md).

For remote work, run `ssh -t host corgi`; detaching or losing the connection
leaves the runtime on that host. Image paste and sound behavior depend on the
outer terminal; plain SSH uses the terminal bell for notifications.

`corgi log` shows recent events across every workspace in the selected daemon. It prints the latest 100 matches in chronological order. Use `corgi log --limit 10000` for the full buffer or `corgi log turn.finished --json` to query a specific event kind. JSON entries carry a millisecond Unix timestamp (`at`), `level`, `scope`, `kind`, `message`, `source`, an optional subject (type, ID, provider and title), and event-specific `fields` such as `outcome` or `state`.

**Setup → Report a bug** shows activity, warnings and errors from the same buffer below the report controls. Click the card or select it and press Enter to browse the daemon’s last 10,000 events with UTC timestamps. Click the `server.log` path above the feed or select it and press Enter to copy the full path. In the expanded view, Tab selects the path. Esc collapses the card.
Rows run from oldest to newest, with the UTC timestamp on the left, the event next, and its subject on the right. For agent events, the subject is the provider icon and conversation title. Press `/` to search the whole buffer, including informational diagnostics, by title, provider, timestamp, severity, scope, source, or event text. Each word matches anywhere, in any order. Enter browses the matches and Esc clears the search.
Use the arrows or mouse wheel to scroll, Page Up and Page Down to move a page, and End to follow new events.
The log starts fresh when the daemon restarts. `corgi bugreport --full` includes activity and warnings with subject IDs. Detailed diagnostic fields such as model inputs and outputs stay in the local `server.log`.

For a bug report, include `corgi --version`, OS, terminal, whether SSH/tmux is
involved, and the shortest reproduction. The runtime's `server.log` sits beside
its socket (normally `/tmp/corgi-UID/server.log`). Logs and recovery files can
contain conversation and terminal contents; inspect excerpts before sharing.
Use the [sandbox and UI driver workflow](../HACKING.md) for reproducible UI cases.
