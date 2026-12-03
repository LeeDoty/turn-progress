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
- **Usage line** (dim, the last line of the box; alone and borderless between turns): `ctx 46% to compact (183K / 400K max 1.0M) · 5h 36% → 1:30 PM · warm 52m`. Context is measured against the compaction point; the weekly limit appears only past 80%; cache warmth counts down from the last response's cache lifetime. Figures turn amber at 80% and red at 95%, and the first crossing of 90% raises one toast.
- **Subagents**: click the bar to open a list of helpers in place: each one's status, duration, tokens and approximate cost, plus a "Whole job" total. **Open in pane ⇥** moves that list to the side pane, where it stays after the turn ends. Per-helper cost is the session's cost shared out by each stream's token weight, so it is an estimate.
- **States**: cyan `⟳` running; amber `⏸` after 60 s with no event; red `✗ <step>` when a tool call fails (clears on the next success). A tool still running counts as work, not silence: past a minute the bar says `Bash running 3m08s` and stays cyan, turning amber only once that one call passes 10 minutes.
- **Script bars**: any script or program can put its own named bar in the box by writing a small JSON status file. They show between turns too, so a detached overnight run stays visible. See [Integrating your own work](#integrating-your-own-work).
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

## Limits

- Claude's stated estimates are found by pattern matching, so a stray "about 5 minutes" in prose can set the ETA.
- `claude-progress` counts are seen only when called directly in a Bash or PowerShell command; from inside a script, write a status file instead (see [docs/INTEGRATING.md](docs/INTEGRATING.md)).
