# Putting your own work on the turn-progress bar

turn-progress draws a live box above the prompt. Most of what it shows it works out on its own: elapsed time, tool calls, tokens, cost, subagents, usage. To show progress *inside* your own work (a 40-minute import script, a skill that processes 300 files, an overnight batch job), something has to tell the mod how far along it is.

This guide covers every way to do that.

## Which mechanism to use

| You have | Use | Work needed |
|---|---|---|
| A script, program or skill that loops over items | [Status files](#status-files) | Write a small JSON file as you go. Helpers for Python, Node, PowerShell and bash are in [`examples/`](../examples). |
| A job running outside Claude (a scheduled task, a server, a CI runner on the same machine) | [Status files](#status-files) | Same as above. These bars also show between turns. |
| Claude delegating to subagents | Nothing | They are tracked automatically. Click the bar to see them. |
| A turn whose length you want predicted | [Stated estimates](#estimates-from-claude) | One line in `CLAUDE.md` or your skill. |
| A multi-step turn in the desktop app | [The task list](#the-task-list) | Nothing. The app's task list already drives the bar. |

If you only read one section, read [Status files](#status-files).

---

## Status files

### Try it in 30 seconds

Write this file to `~/.claude/turn-progress/status/demo.json` (on Windows, `%USERPROFILE%\.claude\turn-progress\status\demo.json`), with `startedAt` and `updatedAt` replaced by the current time in milliseconds (a stale `updatedAt` is ignored as expired):

```json
{"name": "demo", "state": "running", "done": 3, "total": 10, "detail": "hello", "startedAt": 1764600000000, "updatedAt": 1764600060000}
```

Or let the Python helper do it:

```
python examples/status_bar.py demo 3/10 hello
```

Within two seconds a row appears in the box: `⟳ ███░░░░░░░ demo · 3/10 · hello`. Run `python examples/status_bar.py demo done` and it turns green, then disappears two minutes later.

### How it works

- Each bar is one file: `<status dir>/<slug>.json`, or `<slug>.<first 8 characters of the session id>.json` when written from inside a Claude Code session (see [Which session sees a bar](#which-session-sees-a-bar)).
- The mod lists that folder every 2 seconds and draws every valid, current file it finds, oldest bar first.
- It never writes your files. Your program owns its file, and nothing is shared. The mod's one write is its own `sessions/` subfolder, where each open session describes itself for the other sessions' panes; don't write there.
- The bars show during turns and between them. Between turns the box is folded to its usage line, so click `▾` to look; a bar turning `fail` opens it by itself and draws that row in bold red. A bar that was already failed when the session started does not.
- A file not modified for 6 hours is skipped whatever its `state` says, so an abandoned bar can never linger for days.

**The status directory** is `$CLAUDE_STATUS_DIR` if that is set, else `~/.claude/turn-progress/status`.

- On Windows, `~` is `%USERPROFILE%`.
- Set `CLAUDE_STATUS_DIR=off` to hide all status bars. Do this in your test runs so tests don't draw bars on your screen.
- If you set `CLAUDE_STATUS_DIR`, set it where both Claude Code and your program can see it. The `env` block of `~/.claude/settings.json` reaches Claude Code and every command Claude runs. A program started elsewhere, such as Task Scheduler or cron, needs the same value set for itself.

### The file format

| Field | Type | Required | Meaning |
|---|---|---|---|
| `state` | string | **yes** | `running`, `waiting`, `done` or `fail`. A file with any other value is ignored. |
| `updatedAt` | epoch ms | **yes** | When you last wrote the file. Drives staleness and expiry. |
| `name` | string | no | The label shown. Defaults to the file name. |
| `done` | number | no | Items finished. |
| `total` | number | no | Items in all. With `total` > 0 the row gets a bar and an ETA. Without it the row shows just the count. |
| `detail` | string | no | Short text after the count: the current file, a phase, an error. Clipped to about 48 characters. |
| `startedAt` | epoch ms | no | When the work began. Defaults to `updatedAt`. |
| `paceDone`, `paceAt` | number, epoch ms | no | Where the current stretch of work began. The ETA uses the pace since then. See [Pausing and resuming](#pausing-and-resuming). |
| `resetAt` | epoch ms | no | For `waiting`: when the wait ends. Shown as `resets 14:30 (in 12m)`. |
| `session` | string | no | The Claude Code session the bar belongs to (`CLAUDE_CODE_SESSION_ID`). A stamped bar shows only in that session's box; without it the bar shows in every session. |

All times are **milliseconds** since the Unix epoch, not seconds. Seconds put every bar in 1970, so it expires at once and nothing is drawn.

### Which session sees a bar

Claude Code gives every command it runs the variable `CLAUDE_CODE_SESSION_ID`. A writer that finds it should:

- stamp the bar's `session` field with it, so the bar shows only in the box of the session that started the work, and
- put the id's first 8 characters (lowercase letters and digits only) in the file name, so two sessions running a bar of the same name, say `tests publish`, never overwrite each other's file.

A program started outside Claude Code, such as a scheduled task or a command you type in your own terminal, has no session id. Its bar is unstamped and shows in every open session. All four helpers do this for you.

Every bar, stamped or not, is listed in the side pane (`→` at the top right of the open box) under the session that wrote it, or under **Outside Claude Code**. From there **Pin to box** brings another session's bar into this session's box.

### How each state is drawn

| State | Row | When the row disappears |
|---|---|---|
| `running` | cyan `⟳`, bar, `done/total`, detail, ETA, elapsed | 10 min after the last update |
| `running`, no update for 60 s | amber `⏸`, plus `Nm since update` | as above |
| `waiting` | amber `⏸`, `waiting · resets 14:30 (in 12m)` | 15 min after `resetAt`, or 6 h if there is none |
| `done` | green `✓`, `done in 4m10s`, detail | 2 min after `updatedAt` |
| `fail` | red `✗`, `failed: <detail>` | 10 min after `updatedAt` |

Between turns, when only status bars are showing, the box border reflects the most serious one: red if any bar failed, then cyan if any is running, then amber if any is waiting, then green.

### Rules for writers

1. **Write atomically.** Write to a temporary file in the same folder, then rename it over the real one. If you write the file in place, the mod can catch it half-written. The mod skips files whose names start with `.` or don't end in `.json`, so `.<name>.json.<pid>.tmp` is a safe temporary name. Every helper does this.
2. **One file per bar, one writer per file.** If four workers process one queue, either give each worker its own bar or have one coordinator write a single bar. Two processes updating one file overwrite each other's counts.
3. **Write UTF-8 without a byte-order mark.** Windows PowerShell 5.1's `Set-Content` and `Out-File` add one, and a BOM makes the file unparseable. The PowerShell helper uses `[IO.File]::WriteAllText` with a BOM-less encoding.
4. **Don't write on every item of a fast loop.** Twice a second is plenty, because the mod reads only every 2 s. The Python and Node helpers coalesce running updates to one write per 0.5 s; state changes are always written at once.
5. **Never let the bar break the job.** Swallow write errors. A full disk or a locked folder should cost you a progress bar, not the import.
6. **Always finish with `done` or `fail`.** If you don't, the bar sits amber for 10 minutes. Wrap the work so an exception writes `fail` (the Python helper's `with` block does this).
7. **Use stable, readable names.** The name is the bar's identity: writing the same name again updates the same bar. The file name is the name lowercased, with anything other than `a-z 0-9 . _ -` turned into `-`. Every helper uses the same mapping.

### Pausing and resuming

A job that stops for a rate limit, a quota reset or a human must not count the pause as slow progress, or the ETA balloons.

- When you pause, write `state: "waiting"` with `resetAt` if you know when it ends.
- When you resume, set `paceDone` to the current `done` and `paceAt` to now. The ETA then uses only the work done since the restart.

The Python and Node helpers do this when you call `wait()` and then `update()` or `step()`. So does the PowerShell helper when you go from `-State waiting` back to `-State running`. The bash helper stays minimal and does not reset the pace; if a bash job pauses for long, write `paceDone`/`paceAt` yourself or use the Python command.

### The helpers

All four are standalone files with no dependencies. Copy the one you need into your project.

**Python** ([`examples/status_bar.py`](../examples/status_bar.py)), as a module:

```python
from status_bar import StatusBar

with StatusBar("transcode videos", total=len(videos)) as bar:
    for v in videos:
        transcode(v)
        bar.step(detail=v.name)
# done on success, fail (with the exception text) on error
```

Python as a command, which works from any language that can start a process:

```
python status_bar.py "transcode videos" start 48
python status_bar.py "transcode videos" +1 clip-07.mov
python status_bar.py "transcode videos" waiting "API quota" --reset-in 900
python status_bar.py "transcode videos" done "48 files, 3.1 GB"
```

**Node** ([`examples/status-bar.mjs`](../examples/status-bar.mjs)):

```js
import { StatusBar } from './status-bar.mjs'
const bar = new StatusBar('crawl docs', { total: urls.length })
try {
  for (const u of urls) { await fetchPage(u); bar.step({ detail: new URL(u).pathname }) }
  bar.done()
} catch (e) { bar.fail(String(e)); throw e }
```

**PowerShell** ([`examples/StatusBar.ps1`](../examples/StatusBar.ps1)), Windows PowerShell 5.1 or PowerShell 7:

```powershell
. .\StatusBar.ps1
Set-StatusBar -Name 'backup photos' -Total $files.Count
foreach ($f in $files) { Copy-Item $f.FullName $dest; Set-StatusBar -Name 'backup photos' -Step -Detail $f.Name }
Set-StatusBar -Name 'backup photos' -State done
```

**bash** ([`examples/status_bar.sh`](../examples/status_bar.sh)), for macOS, Linux and Git Bash:

```bash
source status_bar.sh
n=0; total=$(ls *.flac | wc -l)
for f in *.flac; do ffmpeg -i "$f" "${f%.flac}.mp3"; n=$((n+1)); status_bar "convert audio" running $n $total "$f"; done
status_bar "convert audio" done $n $total
```

---

## Recipes

### A skill that runs a long script

Put the progress reporting in the **script**, not in instructions for Claude to update a bar step by step. A script reports its own counts precisely and for free. A model asked to report progress costs a tool call per update and still loses count.

In the skill's `SKILL.md`, say how to run the script and what Claude should do while it runs:

```markdown
## Running the import

Run `python scripts/import.py <folder>` in the foreground. It reports its own
progress bar named "import <folder>", so do not poll it or narrate progress.
A run of 1,000 files takes about 6 minutes; say so before you start it.
```

The last line does two jobs. It tells the user what to expect, and it gives the bar a [stated estimate](#estimates-from-claude) for the whole turn.

While the script runs, the turn's own bar stays cyan. After a minute it says `Bash running 1m12s`, and it turns amber only if that one command passes 10 minutes. The script's bar beneath it gives the real count and ETA.

### A program Claude doesn't start

Anything on the same machine can write a status file: a scheduled backup, a local build server, a game-asset pipeline, a long training run. With no session id to stamp, its bar appears in every open Claude Code session within 2 seconds (between turns, inside the folded box; a failure opens it) and goes away on its own after the job ends.

For a program on another machine, have it write to a folder that syncs to this one and point `CLAUDE_STATUS_DIR` at that folder. Note that sync delay adds to the 2-second poll.

### Background commands and detached runs

A command Claude starts in the background, or a process you `nohup` / `Start-Process` and walk away from, should write a status file. The turn's own box knows nothing about a process after its tool call returns. The status file is how such a process stays visible, and the bar outlives the turn.

### Parallel workers

Give each worker its own bar, named for what it does (`render shard 1`, `render shard 2`, ...). Each worker then reports its own pace and ETA, and a failure shows on the right row. If you want one combined bar instead, have a coordinator collect the counts and be its only writer.

### Test suites

Set `CLAUDE_STATUS_DIR=off` in the test environment so tests that exercise your reporting don't draw bars on your screen. If you want to test the reporting itself, point `CLAUDE_STATUS_DIR` at a temporary folder and read the JSON back.

### Subagents

Nothing to do. Subagents are tracked as they start and finish. The main bar shows `agents 2/3`. Clicking the bar lists each helper with its status, duration, tokens and approximate cost. `→`, at the top right of the open box, shows the same list in the side pane, where it stays after the turn ends.

---

## Estimates from Claude

When Claude says how long something will take, the bar uses that as its ETA. It shows `~3m left`, and once the time runs out it switches to `est 3m · +39% over`. Phrasings it recognizes include:

- `~3 min`, `about 2 minutes`, `roughly 90s`, `around 1 hour`
- `takes 5 min`, `ETA 4m`, `under 10 minutes`, `within 2 hours`
- `3 min left`, `5 minutes remaining`

The most recent estimate in Claude's own text (not a subagent's) wins.

Each turn's estimate is compared with how long the turn really took. The last 30 ratios are kept across sessions. Once there are three, the ETA adds a corrected figure: `~2m (×1.6 → ~3m12s)`.

To get estimates on long turns, add a line like this to `CLAUDE.md` or to a skill:

```markdown
Before starting work you expect to take more than a minute, say roughly how long, e.g. "about 4 minutes".
```

Matching is by pattern, so a stray "about 5 minutes" in unrelated prose can set the ETA. That is another reason to give long scripts a status file, which reports real counts.

## The task list

In the Claude desktop app's Code tab, the task list Claude keeps under its message drives the turn's bar. It supplies the step count (`3/7`), the current step name and a pace-based ETA. Clicking the bar lists the steps.

The terminal CLI's own to-do tool is not read yet, so in the terminal the turn's bar shows tool activity instead of step counts.

## Commands that name `claude-progress`

The mod also reads progress straight from the text of a Bash or PowerShell command that references `$CLAUDE_PROGRESS_SH` or `$env:CLAUDE_PROGRESS_PS1`. It understands `-n NAME 17/240`, `+1`, `40%`, `-t 240`, `done` and `fail`. This only helps where something in your environment defines those variables, and stock Claude Code does not. Status files work everywhere, from any program, so prefer them.

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| No row appears | Wrong folder. Print where your program writes and compare it with the status directory above. **WSL**: Linux `~` is not Windows `%USERPROFILE%`, so set `CLAUDE_STATUS_DIR=/mnt/c/Users/<you>/.claude/turn-progress/status` inside WSL. |
| No row appears, folder is right | `state` missing or misspelled; times in seconds rather than milliseconds; a byte-order mark at the start of the file; or `CLAUDE_STATUS_DIR=off` is set somewhere. |
| Row appears, then vanishes while the job runs | No update for 10 minutes. Write at least every few minutes, even if only `detail` changes. |
| Row amber with `since update` | The job hasn't written for 60 s. That's either a real stall or a long single step. Update `detail` at the start of slow steps. |
| ETA is wildly long after a pause | The pause is counted as slow progress. Reset `paceDone`/`paceAt` when you resume (see [Pausing and resuming](#pausing-and-resuming)). |
| Count jumps backwards and forwards | Two processes are writing one bar. Give each its own name. |
| One session's bars show in another session's box | The writer doesn't stamp `session`. Use a helper, or copy `CLAUDE_CODE_SESSION_ID` into the field yourself (see [Which session sees a bar](#which-session-sees-a-bar)). |
| A bar you expect is missing, other sessions' bars show fine | It is stamped with a different session id: written by another session, or by this one before a `/clear` or resume (both start a new id). Or the box is folded: click `▾` at the end of the usage line. |
| Bar finished but sits amber for 10 min | The job exited without writing `done` or `fail`. |
| No bars show at all, and no usage line either | The mod isn't loaded in this session. Plugins load at session start, so restart after installing or updating. |
| A session shows old behavior after an update | That session started before the update and keeps the version it loaded. Restart it. |
| Two boxes, or every row twice | Two progress mods are loaded, or two copies of this one (an installed copy and a development copy). Keep one. |
| A `running` or `waiting` bar vanished after hours | Files not modified for 6 hours are skipped. A long wait should rewrite its file now and then. |
