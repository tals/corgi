# Select agents

Try the isolated world with `./go.ts --sandbox multiselect`. It contains twelve fake agents in `app` and another in `docs`. Use `--restart` to reseed it after closing agents.

Click **[Select]** below the agents header, or use **prefix, a** to focus the agent list. The sandbox prints its prefix when it starts.

Try selecting two agents in the split sidebar (**Dual View**), then choose **Unified View → By Workspace** from the agents menu. Both agents stay selected. Fold their workspace to see the hidden count. **Actions** still applies to the whole selection, including hidden agents.

**Dual View → By Workspace** lists the current workspace's agents. **Unified View → By Workspace** lets you select across expanded workspaces. Both layouts also offer **All agents**. Ranges skip workspace and machine headings, worktree labels, and server links. Ctrl-clicking a workspace heading in the unified tree still folds or expands every workspace on that machine.

| Input | Behavior |
| --- | --- |
| Space | Toggle one agent, keeping the cursor there. |
| ↑ / ↓ or j / k | Move the cursor without changing existing marks. |
| Shift+↑ / Shift+↓ | Select consecutive agents from the starting row. Reverse direction to shrink the block. Earlier independent marks stay selected. |
| Ctrl-click | Select or deselect one agent without opening it or switching workspaces, when the terminal forwards the modifier. |
| Shift-click | Extend from the anchor, when forwarded. A click during a `v` range chooses its end. |
| a | Select all agents in unfolded groups in the current scope, including offscreen rows. |
| Actions, m, or right-click on a marked agent | Star, unstar, mark unread, or close the selected agents. |
| Clear | Deselect all agents. |
| Esc | Cancel a visual range, otherwise clear marks, then leave the list on the next press. |
| Plain row click / Enter | Open that agent and clear marks. Enter first commits an active visual range. |

For a block of consecutive agents, move to the first row and hold Shift while pressing ↑ or ↓. Use Space or Ctrl-click for separate agents. Selection moves the list cursor; the displayed agent stays unchanged until a plain click or Enter opens another one.

An optional `v` shortcut also selects a block: press v on its first row, move to its last row, then press v or Enter to finish. Esc restores the selection from before that block. Space and v are separate commands, not a chord.

The first Ctrl-click outside the focused list starts from the currently focused agent: clicking another adds it, and clicking the same agent deselects it.

The selection menu shows Star if any selected agent is unstarred, otherwise Unstar. Press `s` to run the displayed action. The menu can also mark eligible agents unread or close selected agent panes. Closing asks for confirmation with Cancel initially highlighted. Headless agents support starring. Unread and close apply to panes.

Each daemon checks that the selected conversation is still there before applying a bulk action. If a new conversation has taken its place, the action skips that agent and continues. Older daemons that lack this check reject bulk Star, Unstar, and Close. Update the daemon on that machine to use those actions.

All four keymap presets share these list-only defaults. The `agent-select-*` actions can be rebound in the keyboard settings; their bindings can coexist with pane shortcuts. They are not exported as global Ghostty shortcuts. Space and letters continue to reach terminal programs when a pane has focus.

Ctrl-click depends on the terminal forwarding SGR mouse modifiers. Shift is often reserved for terminal text selection, and standard SGR mouse reports have no dedicated Command modifier. Space and v work without mouse modifiers; Shift-arrow ranges accept both legacy modified-arrow sequences and Kitty keyboard events.

Selection uses row color, with the existing bar or rail showing the list cursor separately. Selection is private to the viewer. Folding retains marks and shows a hidden count. Search remains a navigation overlay; canceling it restores the marked list. Ordinary workspace switches and opening an agent clear the selection. Ctrl-click keeps the displayed agent and workspace unchanged, including when selecting across workspaces in All scope. Departed agents and replacement conversations lose their marks.

While you're selecting, the viewer keeps agents in place so activity updates don't move a range. Statuses refresh and departed agents drop out. New agents appear when you clear the selection or change the layout, scope, or sort. Switching any of those finishes the current range and keeps the marks in the new order. Selection lasts only in the current viewer.
