# turn-progress

A Claude Code mod that shows a live, terse progress bar for every turn while Claude works, and leaves a one-line summary toast when the turn ends.

```
⟳ ███░░░░░░░ 1m42s · ~3m left · Write the mod › fanout editions · 3/7 · 84k tok · $0.41
```

- **Elapsed** wall clock for the turn.
- **ETA**, best source available: an estimate Claude states in its own text ("~3 min", "takes 90s"), then `claude-progress` counts, then task-list pace. Omitted when there is none.
- **Step**: the active task-list item plus the current tool's description.
- **Estimate vs actual**: past Claude's stated estimate the bar shows `est 3m · +39% over`; the finish toast shows `est 3m → 4m10s (×1.4)`.
- **Calibration**: each estimate/actual ratio is kept across sessions (last 30). Once three exist, the ETA adds the corrected figure, e.g. `~2m (×1.6 → ~3m12s)`.
- **Counts**: `claude-progress` count, else task-list steps done; `agents 2/3` for background subagents finished vs spawned (failures marked).
- **Tokens and cost** for the turn.
- **Two buttons and hover cards**: `▾`/`▴` at the right end of the usage line opens and folds the whole box; `→` at the top right of the open box opens the side pane (it is never shown while folded). Hover over either button, or over any line of the box, for a card with the detail behind it: a turn's start time, current step in full and where its ETA comes from; a script bar's full detail, pace and file; a helper's type and tokens; the context and rate-limit breakdown with reset times and cache lifetime. Folded, the box is just the usage line, during a turn too. Each turn starts open. When it finishes the box folds, and `▾` reopens the last interaction: the turn's summary row (`✓ 3m12s · 41 tools · 180k tok · $0.92`), its task list, its script bars as they ended (kept past their usual expiry) and its helpers, until the next turn starts. A new failure in one of this session's bars, or in a pinned one, opens the box and draws that row in bold red.
- **Usage line** (dim, always the last line of the box, and all of it when folded): `ctx 46% to compact (183K / 400K max 1.0M) · 5h 36% → 1:30 PM · warm 52m`. Context is measured against the compaction point; the weekly limit appears only past 80%; cache warmth counts down from the last response's cache lifetime. Figures turn amber at 80% and red at 95%, and the first crossing of 90% raises one toast.
- **Subagents**: click the bar to open a list of helpers in place: each one's status, duration, tokens and approximate cost, plus a "Whole job" total.
- **All sessions, in the side pane**: **`→`**, at the top right of the open box, opens a pane with one section per open Claude Code session, labelled with its title. This session is first and open, with its task list, script bars and helpers; the others start closed with a one-line summary (`working 2m10s · 1 failed`). Open one to see its turn row, task list and script bars. **Pin to box** puts any of those rows in this session's box above the prompt, labelled with the session it came from; **Unpin** in the pane takes it out again. To make this work, each interactive session writes a small file, `<status dir>/sessions/<session id>.json`, every 2 seconds during a turn and every 15 seconds otherwise. It is the mod's only write. Per-helper cost is the session's cost shared out by each stream's token weight, so it is an estimate.
- **States**: cyan `⟳` running; amber `⏸` after 60 s with no event; red `✗ <step>` when a tool call fails (clears on the next success). A tool still running counts as work, not silence: past a minute the bar says `Bash running 3m08s` and stays cyan, turning amber only once that one call passes 10 minutes.
- **Script bars**: any script or program can put its own named bar in the box by writing a small JSON status file. Between turns they sit in the folded box (`▾` to look), and a failure opens it. A bar written from inside a Claude Code session shows only in that session's box; one from a program started elsewhere shows in every session. See [Integrating your own work](#integrating-your-own-work).
- **On finish**: a toast such as `✓ 3m12s · 41 tools · 180k tok · $0.92 · 2 ✗` that stays until clicked.

## Integrating your own work

Skills, scripts, scheduled jobs and other programs report progress by writing one small JSON file per bar. [docs/INTEGRATING.md](docs/INTEGRATING.md) covers the file format, which mechanism fits which job, recipes for skills and background runs, and troubleshooting. Drop-in helpers with no dependencies are in [`examples/`](examples) for Python, Node, PowerShell and bash:

```python
from status_bar import StatusBar
with StatusBar("transcode videos", total=len(videos)) as bar:
    for v in videos:
        transcode(v)
        bar.step(detail=v.name)
```

## Install

At the prompt of a terminal session:

```
/plugin install turn-progress --marketplace leedoty/turn-progress
```

Answer `y` to add the marketplace, then pick a scope.

From a shell:

```
claude plugin install turn-progress --marketplace leedoty/turn-progress
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `leedoty/turn-progress`, then Add plugin.

Plugins load when a session starts, so restart Claude Code after installing or updating. A session that was already open keeps the version it started with.

If the install is refused because a marketplace named `turn-progress` already exists with a different source (for example a local copy you registered earlier), remove that one first with `claude plugin marketplace remove turn-progress`, then install again.

Run only one progress-bar mod at a time. Two mods drawing above the prompt stack two boxes, and two copies of this one (an installed copy plus a development copy, say) draw everything twice.

## Limits

- Claude's stated estimates are found by pattern matching, so a stray "about 5 minutes" in prose can set the ETA.
- `claude-progress` counts are seen only when called directly in a Bash or PowerShell command, and only where something defines `CLAUDE_PROGRESS_SH`/`CLAUDE_PROGRESS_PS1`; stock Claude Code does not. Write a status file instead (see [docs/INTEGRATING.md](docs/INTEGRATING.md)).
- Step counts come from the task list in the desktop app's Code tab. The terminal CLI's own to-do tool is not read, so there the bar shows tool activity instead of steps.
- When the compaction point can't be read from the context breakdown, the usage line falls back to `ctx 18% (183K max 1M)`: measured against the full window, without "to compact".
- Per-subagent cost is the session's cost shared out by each stream's token weight, so it is an estimate.
