# Projets

A project-first Herdr window: a left column lists projects (one per Herdr space) with tags
and GitLab / Notion badges above an attention box (agents waiting, tasks finished); the
centre shows only the selected project's tabs; a right card holds the project's agents and
conversations, merge requests with pipeline and merge status, a Notion ticket, links and notes.

![Projets](layouts/projets.svg)

## What you see

- **Left column** (310 px, `chrome` `#eee8d5`, 10 px padding): header "PROJECTS" with
  buttons new project, move tab, toggle card, settings. Box **01 PROJECTS · ⌘1** (weight 2,
  `background` `#fdf6e3`, 1 px `border`, radius 3): tag filter chips ("Tous" + every tag),
  then one row per project: 2 px left border in its first tag's colour, status dot (spinner
  when an agent works), name 12 px, tag chips 9 px, a 9.5 px meta line (agent count, "No
  terminal" when its space is gone), and on the right GitLab and Notion badges. A folded
  "ARCHIVED (n)" section ends the list. Box **02 NEEDS YOU · ⌘K next** (weight 1): "REQUESTS"
  (blocked agents, pulsing yellow `#b58900` square) then "FINISHED" (green check `#859900`,
  "3 min ago", ×), with "Clear".
- **Tab bar** (44 px, `solarized-console` role `tabs`): numbered pills, program icon, status,
  + menu, Files / Changes toggles, project name on the right.
- **Main** (`tab: active`): panes as cards, 32 px header (`solarized-console` role `pane`),
  accent border on focus, 10 px gaps, `lone: true`.
- **Project card** (360 px, `chrome`, border, radius 3): status, name, rename / archive / hide
  buttons, folder · branch, tag chips with "+ tag" input; collapsible blocks AGENTS &
  CONVERSATIONS, MERGE REQUESTS, TICKET NOTION, LIENS · FIREFOX, CARNET DE NOTES (textarea).
- Theme `solarized-light`; UI font Geist; terminal padding [14, 16]. All UI labels are in English.

## How it behaves

- Selecting a project runs `space.select`: the centre shows only that space's tabs.
- Agent status: working = spinner `#268bd2`; blocked = in REQUESTS; done (or working → idle)
  = in FINISHED until dismissed, clicked, or the agent works again; idle = plain dot.
- GitLab badge: open MR count; red if a pipeline failed, blue if running, green if all open
  MRs are `mergeable`, orange otherwise, grey when none open. Notion badge: ticket column in
  the column's Notion colour. MR rows show "✗ Tests failed : <jobs>" / "✓ Tests passed"… (click
  opens the pipeline) and a merge badge from `detailed_merge_status` (Needs rebase, Conflicts…).
- Toasts when a pipeline turns failed/success and when a Notion ticket changes column.
- ⌘G dialog modes: projects (search name/tags/MRs/ticket, "Create project “x”"), create,
  move (active tab or a given agent's tab, or a conversation's attachment), conversation
  (attach a saved Claude/Codex session), tag (toggle tags, pick colours).
- Closing a space keeps the project ("No terminal", click recreates the space). Only the
  Archive button archives; a space recreated with a closed project's name takes its card back.

## Built from

- Layout: `row` root → `sidebar` column [`project-board` block: mod `projets` {role: board}]
  → `work` column [`tabs` block: `solarized-console` {role: tabs}; `work-body` row: `main`
  tab block with pane header `solarized-console` {role: pane}; hidden `panel` column with a
  `files` / `changes` stack; `project-panel` block: `projets` {role: panel}]. Root
  `toast: solarized-toast`.
- `projets` mod: one View, three roles (`board.js`, `panel.js`, `jump.js`). Only the board
  syncs `spaces()` into `projects/projets.json` (shared key `projets.data`), runs
  `catalog.py` (Claude / Codex session catalogue, read-only) every 30 s, polls GitLab through
  `glab api` and Notion through `fetch` every 2 min, and applies JSON entries dropped in
  `projects/inbox/` (watched with `watchFolder`). Dialog work that must outlive the dialog
  (create, move, archive) goes through shared `projets.request` + `projets.request` command.
- Moving a tab across spaces: `terminal.park` each terminal, then
  `hc label <t> herdr.space=<target> herdr.tab=<new id>`; Herdr adopts it there, still running.
- `bin/herdr-projet`: finds the space with `hc get $HC_TERMINAL_ID --json` (labels; `hc ls`
  has none) and writes an inbox entry. `zsh/herdr-projet.zsh` wraps `git push` / `glab mr
  create` to call `herdr-projet push`.

## Watch out

- A dialog's tasks are cancelled when it closes: never spawn long work from `jump`.
- `writeTextFile` is compare-and-swap: read the current text and pass it as `expected`.
- `toLocaleString("fr-FR")` is not localised in the engine: format dates by hand.
- GitLab list endpoints carry no `head_pipeline`; fetch each open MR for pipeline status.
- Notion needs an internal integration token shared with the database.
- Firefox tabs and external Ghostty windows cannot be shown inside Herdr (no web view);
  links are opened with `open -a Firefox`.

## Done when

- `herdr-app check` passes for `projets`, `solarized-console`, `solarized-toast`.
- Switching projects in the left column changes the centre tabs to that space's.
- `hp tag x` in a project terminal adds `#x` to that project within a second.
- A pasted MR URL shows its title, pipeline badge and merge badge after one refresh.
- ⌘⇧G moves the active tab to another project and its agent keeps running.
- ctrl-D on a project's last terminal leaves it listed as "No terminal".
