# turn-progress

A Claude Code mod that shows a live, terse progress bar for every turn while Claude works, and leaves a one-line summary toast when the turn ends.

```
⟳ ███░░░░░░░ 1m42s · ~3m left · Write the mod › fanout editions · 3/7 · 84k tok · $0.41
```

- **Elapsed** wall clock for the turn.
- **ETA**, best source available: an estimate Claude states in its own text ("~3 min", "takes 90s"), then `claude-progress` counts, then task-list pace. Omitted when there is none.
- **Step**: the active task-list item plus the current tool's description.
- **Counts**: `claude-progress` count, else task-list steps done.
- **Tokens and cost** for the turn.
- **States**: cyan `⟳` running; amber `⏸` after 60 s with no event; red `✗ <step>` when a tool call fails (clears on the next success).
- **On finish**: a toast such as `✓ 3m12s · 41 tools · 180k tok · $0.92 · 2 ✗` that stays until clicked.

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
- `claude-progress` counts are seen only when called directly in a Bash or PowerShell command, not from inside a script.
