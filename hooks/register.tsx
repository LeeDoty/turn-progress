import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, Register } from 'claude-code'

import type { AgentRow, Count, Job, PlanItem, RateRow, Run, StatusBar, StatusState, UsageInfo } from '../types'

// shape tags: bump when a stored value's fields change, so an older one is declined
const runA = atom({ plugin: 'turn-progress', key: 'run' } as const, null, { shape: 'run-3' })
const nowA = atom({ plugin: 'turn-progress', key: 'now' } as const, 0)
const agentsA = atom({ plugin: 'turn-progress', key: 'agents' } as const, [], { shape: 'agents-1' })
const jobA = atom({ plugin: 'turn-progress', key: 'job' } as const, null, { shape: 'job-1' })
const expandedA = atom({ plugin: 'turn-progress', key: 'expanded' } as const, false)
const statusA = atom({ plugin: 'turn-progress', key: 'status' } as const, [], { shape: 'status-1' })
const usageA = atom({ plugin: 'turn-progress', key: 'usage' } as const, null, { shape: 'usage-1' })

// ---- usage (context, compaction point, rate limits, cache warmth) ----
const WARN = 80
const ALARM = 95
const ALERT_AT = 90
const WEEK_SHOW = 80
const usageTone = (pct: number): 'yellow' | 'red' | undefined =>
  pct >= ALARM ? 'red' : pct >= WARN ? 'yellow' : undefined
const tok = (n: number): string =>
  n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)
const clock12 = (ms: number): string => {
  const d = new Date(ms)
  const h = d.getHours()
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
const ctxPercent = (u: UsageInfo): number | null =>
  u.ctxTokens === null ? null : Math.round((u.ctxTokens / (u.compactAt ?? u.window)) * 100)
// the compaction point: the window measured against, less the compaction reserve
const compactAtOf = (b: { rawMaxTokens: number; categories: { kind: string; tokens: number }[] } | undefined): number | null => {
  if (!b) return null
  const reserve = b.categories.filter(c => c.kind === 'buffer').reduce((s, c) => s + c.tokens, 0)
  return b.rawMaxTokens - reserve > 0 ? b.rawMaxTokens - reserve : null
}
const ratesOf = (xs: readonly { kind: string; percentUsed: number; resetsAt?: string }[]): RateRow[] =>
  xs.map(x => ({
    kind: x.kind,
    percent: x.percentUsed,
    resetsAt: x.resetsAt ? Date.parse(x.resetsAt) || null : null,
  }))
const freshUsage = (): UsageInfo => ({
  ctxTokens: null, window: 0, compactAt: null, rates: [], lastResponseAt: null, cacheTtlMs: 300_000, alerted: [],
})

// figures that cross ALERT_AT for the first time (re-armed once they fall below WARN)
const alertsFor = (u: UsageInfo): { fire: string[]; alerted: string[] } => {
  const level: Record<string, number | null> = { ctx: ctxPercent(u) }
  for (const r of u.rates) level[r.kind] = r.percent
  const fire: string[] = []
  let alerted = u.alerted.filter(k => (level[k] ?? 0) >= WARN)
  for (const [k, v] of Object.entries(level)) {
    if (v !== null && v >= ALERT_AT && !alerted.includes(k)) {
      fire.push(k)
      alerted = [...alerted, k]
    }
  }
  return { fire, alerted }
}
const alertText = (k: string, u: UsageInfo): string => {
  if (k === 'ctx') return `Context at ${ctxPercent(u)}% of the compaction point`
  const r = u.rates.find(x => x.kind === k)
  const name = k === 'five_hour' ? '5-hour limit' : k === 'seven_day' ? 'Weekly limit' : `${k} limit`
  return `${name} at ${Math.round(r?.percent ?? 0)}%${r?.resetsAt ? `, resets ${clock12(r.resetsAt)}` : ''}`
}

type Seg = { text: string; color?: 'yellow' | 'red' }
const usageSegs = (u: UsageInfo, now: number): Seg[] => {
  const segs: Seg[] = []
  const pct = ctxPercent(u)
  if (pct !== null && u.ctxTokens !== null) {
    const nums = u.compactAt
      ? `(${tok(u.ctxTokens)} / ${tok(u.compactAt)} max ${tok(u.window)})`
      : `(${tok(u.ctxTokens)} max ${tok(u.window)})`
    segs.push({ text: `ctx ${pct}%${u.compactAt ? ' to compact' : ''} ${nums}`, color: usageTone(pct) })
  }
  const five = u.rates.find(r => r.kind === 'five_hour')
  if (five) {
    segs.push({
      text: `5h ${Math.round(five.percent)}%${five.resetsAt ? ` → ${clock12(five.resetsAt)}` : ''}`,
      color: usageTone(five.percent),
    })
  }
  const week = u.rates.find(r => r.kind === 'seven_day')
  if (week && week.percent >= WEEK_SHOW) segs.push({ text: `wk ${Math.round(week.percent)}%`, color: usageTone(week.percent) })
  for (const r of u.rates) {
    if (r.kind !== 'five_hour' && r.kind !== 'seven_day') {
      segs.push({ text: `${r.kind} ${Math.round(r.percent)}%`, color: usageTone(r.percent) })
    }
  }
  if (u.lastResponseAt !== null) {
    const left = u.cacheTtlMs - (now - u.lastResponseAt)
    segs.push(left > 0 ? { text: `warm ${left >= 60_000 ? `${Math.floor(left / 60_000)}m` : `${Math.ceil(left / 1000)}s`}` } : { text: 'cold' })
  }
  return segs
}

const STALL_MS = 60_000
// a tool still running is work, not a stall, until it has run this long
const TOOL_STALL_MS = 10 * 60_000
let callSeq = 0
const PLAN_TOOL = 'mcp__ccd_turn__update_plan'
const PANE = 'turn-progress-agents'

const fmt = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}
const k = (n: number): string =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n)
const usdOf = (n: number): string => `$${n.toFixed(2)}`
const clip = (t: string, n = 48): string => {
  const one = t.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

// Claude's own estimate in its text: "~3 min", "about 2 minutes", "takes 90s", "4 min left"
const CLAIM =
  /(?:~|about|roughly|around|takes?|ETA|under|within)\s*~?\s*(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)\b|(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?)\s+(?:left|remaining)/i
const claimMs = (text: string): number | null => {
  const m = CLAIM.exec(text)
  if (!m) return null
  const v = Number(m[1] ?? m[3])
  const u = (m[2] ?? m[4] ?? 's').toLowerCase()
  return v * (u.startsWith('h') ? 3_600_000 : u.startsWith('m') ? 60_000 : 1000)
}

// claude-progress calls: bash "$CLAUDE_PROGRESS_SH" -n NAME 17/240   |   & $env:CLAUDE_PROGRESS_PS1 -n NAME '+1'
// undefined = not a progress call; null = that bar ended
const progressOf = (cmd: string, prev: Count | null, now: number): Count | null | undefined => {
  if (!/CLAUDE_PROGRESS_(SH|PS1)/.test(cmd)) return undefined
  const name = /-n\s+['"]?([^\s'"]+)/.exec(cmd)?.[1] ?? 'progress'
  const base: Count = prev && prev.name === name ? prev : { name, done: 0, total: 0, startedAt: now }
  const t = /-t\s+['"]?(\d+)/.exec(cmd)
  if (t) return { ...base, total: Number(t[1]) }
  const rest = cmd.replace(/^[\s\S]*?-n\s+['"]?[^\s'"]+['"]?\s*/, '')
  const v = /^['"]?([^\s'"]+)/.exec(rest)?.[1] ?? ''
  if (v === 'done' || v === 'fail') return null
  let m: RegExpExecArray | null
  if ((m = /^\+(\d+)$/.exec(v))) return { ...base, done: base.done + Number(m[1]) }
  if ((m = /^(\d+(?:\.\d+)?)%$/.exec(v))) return { ...base, done: Number(m[1]), total: 100 }
  if ((m = /^([\d.]+)[A-Za-z]?\/([\d.]+)[A-Za-z]?$/.exec(v))) return { ...base, done: Number(m[1]), total: Number(m[2]) }
  return base
}

// Calibration: how long turns actually ran against Claude's stated estimates,
// kept across sessions in $.store. factor = median(actual / stated).
const CALIB_KEY = 'calibration'
const CALIB_MAX = 30
let factor: number | null = null
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  const hi = s[m] ?? 1
  return s.length % 2 ? hi : ((s[m - 1] ?? hi) + hi) / 2
}
const ratiosOf = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && isFinite(x) && x > 0) : []

// best available: Claude's stated estimate > progress counts > task-list pace
const eta = (r: Run, now: number): string | null => {
  if (r.claimMs !== null && r.claimAt !== null) {
    const ran = now - r.claimAt
    if (ran <= r.claimMs) {
      const left = `~${fmt(r.claimMs - ran)}`
      if (factor !== null && Math.abs(factor - 1) >= 0.1 && (factor > 1 || ran < r.claimMs * factor)) {
        const corrected = Math.max(0, r.claimMs * factor - ran)
        return `${left} (×${factor.toFixed(1)} → ~${fmt(corrected)})`
      }
      return left
    }
    return `est ${fmt(r.claimMs)} · +${Math.round((ran / r.claimMs - 1) * 100)}% over`
  }
  const c = r.count
  if (c && c.total > 0 && c.done > 0 && c.done < c.total) {
    return `~${fmt(((now - c.startedAt) / c.done) * (c.total - c.done))}`
  }
  const done = r.plan.filter(p => p.status === 'completed').length
  const left = r.plan.length - done
  if (done > 0 && left > 0) return `~${fmt(((now - r.startedAt) / done) * left)}`
  return null
}

const applyPlan = (plan: PlanItem[], args: Record<string, unknown>): PlanItem[] => {
  if (Array.isArray(args.items)) {
    plan = (args.items as PlanItem[]).map(i => ({ content: String(i.content), status: String(i.status) }))
  }
  if (args.advance === true) {
    const i = plan.findIndex(p => p.status === 'in_progress')
    plan = plan.map((p, j) => (j === i ? { ...p, status: 'completed' } : p))
    const n = plan.findIndex(p => p.status === 'pending')
    if (n >= 0) plan = plan.map((p, j) => (j === n ? { ...p, status: 'in_progress' } : p))
  }
  const done = Array.isArray(args.done) ? (args.done as number[]) : []
  const start = typeof args.start === 'number' ? args.start : null
  if (done.length || start !== null) {
    plan = plan.map((p, j) =>
      done.includes(j + 1) ? { ...p, status: 'completed' }
      : j + 1 === start ? { ...p, status: 'in_progress' }
      : p,
    )
  }
  return plan
}

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }
const tokensOf = (u: Usage) =>
  u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
// relative price weight of a response's tokens (list-price ratios shared by Claude models)
const weightOf = (u: Usage) =>
  u.input_tokens + 5 * u.output_tokens + 0.1 * u.cache_read_input_tokens + 1.25 * u.cache_creation_input_tokens

const MAIN = '~main'

// one-second redraw clock while a turn or a helper is running
let ticker: { cancel: () => void } | null = null
function startTicker($: EngineInterface): void {
  if (ticker) return
  ticker = $.clock.every(1000, () => {
    void $.clock.now().then(t => update($, nowA, () => t))
  })
}
function stopTicker(): void {
  ticker?.cancel()
  ticker = null
}

// ---- status files: bars a SCRIPT reports (tools/progress.py) ----
// Each named bar is one JSON file, <CLAUDE_STATUS_DIR or ~/.claude/turn-progress/status>/<slug>.json,
// replaced atomically by its writer; polled every 2 s. CLAUDE_STATUS_DIR=off turns it off.
const POLL_MS = 2000
const RUN_FRESH_MS = 10 * 60_000 // a running bar not updated for this long is gone
const DONE_SHOW_MS = 2 * 60_000
const FAIL_SHOW_MS = 10 * 60_000
const WAIT_GRACE_MS = 15 * 60_000 // a waiting bar outlives its reset by this much
const WAIT_MAX_MS = 6 * 3_600_000 // a waiting bar with no reset time
const STATES: StatusState[] = ['running', 'waiting', 'done', 'fail']

const num = (v: unknown, d = 0): number => (typeof v === 'number' && isFinite(v) ? v : d)
const barOf = (file: string, v: unknown): StatusBar | null => {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const state = STATES.find(x => x === o.state)
  if (!state) return null
  const updatedAt = num(o.updatedAt)
  const startedAt = num(o.startedAt, updatedAt)
  return {
    file,
    name: typeof o.name === 'string' ? o.name : file.replace(/\.json$/, ''),
    done: num(o.done),
    total: num(o.total),
    detail: typeof o.detail === 'string' ? o.detail : '',
    state,
    startedAt,
    updatedAt,
    paceDone: num(o.paceDone),
    paceAt: num(o.paceAt, startedAt),
    resetAt: typeof o.resetAt === 'number' ? o.resetAt : null,
  }
}
const isShown = (b: StatusBar, now: number): boolean => {
  const age = now - b.updatedAt
  switch (b.state) {
    case 'running': return age < RUN_FRESH_MS
    case 'waiting': return b.resetAt !== null ? now < b.resetAt + WAIT_GRACE_MS : age < WAIT_MAX_MS
    case 'done': return age < DONE_SHOW_MS
    case 'fail': return age < FAIL_SHOW_MS
  }
}
const clockOf = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const statusEta = (b: StatusBar, now: number): string | null => {
  const did = b.done - b.paceDone
  if (b.total <= 0 || did <= 0 || b.done >= b.total) return null
  return `~${fmt(((now - b.paceAt) / did) * (b.total - b.done))} left`
}
type Tone = 'cyan' | 'yellow' | 'green' | 'red'
const statusLine = (b: StatusBar, now: number): { glyph: string; color: Tone; bar: string; text: string } => {
  const frac = b.total > 0 ? Math.min(1, b.done / b.total) : null
  const filled = frac === null ? 0 : Math.round(frac * 10)
  const bar = frac === null ? '' : `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} `
  const bits = [b.name]
  if (b.total > 0) bits.push(`${k(b.done)}/${k(b.total)}`)
  else if (b.done > 0) bits.push(String(b.done))
  if (b.state === 'waiting') {
    bits.push(b.resetAt !== null ? `waiting · resets ${clockOf(b.resetAt)} (in ${fmt(b.resetAt - now)})` : 'waiting')
    if (b.detail) bits.push(clip(b.detail, 40))
    return { glyph: '⏸', color: 'yellow', bar, text: bits.join(' · ') }
  }
  if (b.state === 'done') {
    bits.push(`done in ${fmt(b.updatedAt - b.startedAt)}`)
    if (b.detail) bits.push(clip(b.detail, 40))
    return { glyph: '✓', color: 'green', bar, text: bits.join(' · ') }
  }
  if (b.state === 'fail') {
    bits.push(`failed${b.detail ? `: ${clip(b.detail, 48)}` : ''}`)
    return { glyph: '✗', color: 'red', bar, text: bits.join(' · ') }
  }
  if (b.detail) bits.push(clip(b.detail, 48))
  const left = statusEta(b, now)
  if (left) bits.push(left)
  bits.push(fmt(now - b.startedAt))
  const idle = now - b.updatedAt
  const stalled = idle >= STALL_MS
  if (stalled) bits.push(`${fmt(idle)} since update`)
  return { glyph: stalled ? '⏸' : '⟳', color: stalled ? 'yellow' : 'cyan', bar, text: bits.join(' · ') }
}

let poller: { cancel: () => void } | null = null
let polling = false
let lastSeen = '[]'
async function statusDir($: EngineInterface): Promise<string | null> {
  const set = (await $.env.get('CLAUDE_STATUS_DIR').catch(() => undefined))?.trim()
  if (set && set.toLowerCase() === 'off') return null
  if (set) return set
  // Python's ~ on Windows is USERPROFILE, elsewhere HOME: match the writer
  const home =
    (await $.env.get('USERPROFILE').catch(() => undefined)) ?? (await $.env.get('HOME').catch(() => undefined))
  return home ? `${home.replace(/[\\/]+$/, '')}/.claude/turn-progress/status` : null
}
async function pollStatus($: EngineInterface): Promise<void> {
  if (polling) return
  polling = true
  try {
    const dir = await statusDir($)
    const now = await $.clock.now()
    const entries = dir ? await $.fs.list(dir).catch(() => []) : []
    const bars: StatusBar[] = []
    for (const f of entries) {
      if (f.kind !== 'file' || !f.name.endsWith('.json') || f.name.startsWith('.')) continue
      if (f.mtimeMs && now - f.mtimeMs > WAIT_MAX_MS) continue
      const text = await $.fs.read(`${dir}/${f.name}`).catch(() => null)
      if (typeof text !== 'string') continue
      let parsed: unknown = null
      try {
        parsed = JSON.parse(text)
      } catch {
        continue
      }
      const b = barOf(f.name, parsed)
      if (b && isShown(b, now)) bars.push(b)
    }
    bars.sort((a, b) => a.startedAt - b.startedAt || a.file.localeCompare(b.file))
    const seen = JSON.stringify(bars)
    if (seen !== lastSeen) {
      lastSeen = seen
      await update($, statusA, () => bars)
    }
    if (bars.length) await update($, nowA, () => now)
  } catch {
    // a status bar is decoration: never let it throw into the engine
  } finally {
    polling = false
  }
}
function startPoller($: EngineInterface): void {
  if (poller) return
  void pollStatus($)
  poller = $.clock.every(POLL_MS, () => void pollStatus($))
}

export const register: Register = on => {
  let lastUsd: number | null = null
  // price weight accrued per stream (main loop or agentId) since the last cost reading;
  // each cost increase is shared out across streams by weight, so agent costs are ≈
  let pending = new Map<string, number>()

  on('session.start', async ($, e, next) => {
    const xs = ratiosOf(await $.store.get(CALIB_KEY).catch(() => null))
    factor = xs.length >= 3 ? median(xs) : null
    startPoller($)
    // a slow clock so the idle usage line's cache countdown moves between turns
    $.clock.every(30_000, () => {
      if (!ticker) void $.clock.now().then(t => update($, nowA, () => t))
    })
    const first = await $.session.usage().catch(() => null)
    if (first) {
      await update($, usageA, u => ({
        ...(u ?? freshUsage()),
        ctxTokens: first.context.tokens ?? u?.ctxTokens ?? null,
        window: first.context.window,
        rates: ratesOf(first.rateLimits),
      })).catch(() => undefined)
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    // usage line: context, compaction point, limits; alerts on first crossing
    const needBreakdown = e.changed.includes('context') || (await read($, usageA))?.compactAt == null
    const b = needBreakdown
      ? (await $.session.usage({ breakdown: 'summary' }).catch(() => null))?.context.breakdown
      : undefined
    const u0 = (await read($, usageA)) ?? freshUsage()
    const u1: UsageInfo = {
      ...u0,
      ctxTokens: e.context.tokens ?? u0.ctxTokens,
      window: e.context.window,
      compactAt: compactAtOf(b) ?? u0.compactAt,
      rates: e.rateLimits.length ? ratesOf(e.rateLimits) : u0.rates,
    }
    const { fire, alerted } = alertsFor(u1)
    await update($, usageA, () => ({ ...u1, alerted })).catch(() => undefined)
    for (const k of fire) $.ui.toast(alertText(k, u1), { timeoutMs: 30_000 })

    const usd = e.cost?.usd
    if (usd !== undefined) {
      const delta = lastUsd !== null ? usd - lastUsd : 0
      lastUsd = usd
      if (delta > 0) {
        const total = [...pending.values()].reduce((a, b) => a + b, 0)
        if (total > 0) {
          const share = pending
          await update($, agentsA, list =>
            list.map(a => {
              const w = share.get(a.id)
              return w ? { ...a, usd: a.usd + (delta * w) / total } : a
            }),
          ).catch(() => undefined)
        }
      }
      pending = new Map()
      await update($, runA, r => (r ? { ...r, usd, usd0: r.usd0 ?? usd } : r))
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const res = await next(e)
    if (res.agentId) {
      const now = await $.clock.now().catch(() => Date.now())
      const row: AgentRow = {
        id: res.agentId,
        name: clip(e.description || e.subagentType, 60),
        type: e.subagentType,
        status: 'running',
        startedAt: now,
        endedAt: null,
        tokens: 0,
        usd: 0,
      }
      await update($, agentsA, list => [...list.filter(a => a.id !== row.id), row].slice(-50)).catch(() => undefined)
      await update($, jobA, j => (j && j.endedAt === null ? j : { startedAt: now, endedAt: null })).catch(() => undefined)
      startTicker($)
    }
    return res
  })

  on('agent.report', async ($, e, next) => {
    const now = await $.clock.now().catch(() => Date.now())
    const list = await update($, agentsA, l =>
      l.map(a => (a.id === e.agentId ? { ...a, status: e.status, endedAt: now } : a)),
    ).catch(() => null)
    const rows = list ?? (await read($, agentsA))
    if (!rows.some(a => a.status === 'running')) {
      const run = await read($, runA)
      if (!run) {
        await update($, jobA, j => (j ? { ...j, endedAt: j.endedAt ?? now } : j)).catch(() => undefined)
        stopTicker()
      }
    }
    await update($, runA, r => (r ? { ...r, lastEventAt: now } : r)).catch(() => undefined)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const now = await $.clock.now()
    const run: Run = {
      startedAt: now, lastEventAt: now, tools: 0, fails: 0, failedStep: null,
      step: 'thinking', plan: [], count: null, claimEndsAt: null, claimMs: null, claimAt: null,
      tokens: 0, usd0: lastUsd, usd: lastUsd, inFlight: [],
    }
    await update($, runA, () => run)
    await update($, nowA, () => now)
    // a new job starts unless helpers from the last one are still working
    const agents = await read($, agentsA)
    if (!agents.some(a => a.status === 'running')) {
      await update($, agentsA, () => [])
      await update($, jobA, () => ({ startedAt: now, endedAt: null }))
    }
    stopTicker()
    startTicker($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const main = e.agentId === undefined
    const stream = e.agentId ?? MAIN
    let text = ''
    const it0 = next(e)
    while (true) {
      const it = await it0.next()
      if (it.done) return it.value
      const c = it.value
      if (c.kind === 'text' && main) {
        text += c.text
        const ms = claimMs(text)
        if (ms !== null) {
          text = ''
          const now = await $.clock.now()
          await update($, runA, r => (r ? { ...r, claimEndsAt: now + ms, claimMs: ms, claimAt: now, lastEventAt: now } : r))
        } else if (text.length > 400) {
          text = text.slice(-120)
        }
      } else if (c.kind === 'stop' && c.usage) {
        const u = c.usage
        const n = tokensOf(u)
        pending.set(stream, (pending.get(stream) ?? 0) + weightOf(u))
        const now = await $.clock.now()
        if (main) {
          // cache warmth: the lifetime this response wrote its cache under
          const ttl = (u.ephemeral_1h_input_tokens ?? 0) > 0 ? 3_600_000
            : (u.ephemeral_5m_input_tokens ?? 0) > 0 ? 300_000
            : null
          await update($, usageA, x => {
            const base = x ?? freshUsage()
            return { ...base, lastResponseAt: now, cacheTtlMs: ttl ?? base.cacheTtlMs }
          }).catch(() => undefined)
          await update($, runA, r => (r ? { ...r, tokens: r.tokens + n, lastEventAt: now } : r))
        } else {
          await update($, agentsA, l => l.map(a => (a.id === stream ? { ...a, tokens: a.tokens + n } : a))).catch(() => undefined)
          await update($, runA, r => (r ? { ...r, lastEventAt: now } : r)).catch(() => undefined)
        }
      }
      yield c
    }
  })

  on('tool.call', async ($, e, next) => {
    const args = e as unknown as Record<string, unknown>
    const label =
      typeof args.description === 'string' ? args.description
      : typeof args.command === 'string' ? args.command
      : e.tool.replace(/^mcp__.*__/, '')
    const isMain = e.agentId === undefined

    // bookkeeping never blocks the tool: every write is caught
    const t0 = await $.clock.now().catch(() => 0)
    const key = ++callSeq
    const tool = e.tool.replace(/^mcp__.*__/, '')
    await update($, runA, r => {
      if (!r) return r
      const plan = e.tool === PLAN_TOOL ? applyPlan(r.plan, args) : r.plan
      let count = r.count
      if ((e.tool === 'Bash' || e.tool === 'PowerShell') && typeof args.command === 'string') {
        const c = progressOf(args.command, count, t0)
        if (c !== undefined) count = c
      }
      const active = plan.find(p => p.status === 'in_progress')?.content
      const step =
        isMain && e.tool !== PLAN_TOOL ? (active ? `${active} › ${clip(label, 30)}` : clip(label))
        : active ?? r.step
      const inFlight = [...(r.inFlight ?? []), { key, tool, since: t0 }]
      return { ...r, plan, count, step, tools: r.tools + 1, lastEventAt: t0, inFlight }
    }).catch(() => undefined)

    const land = (r: Run | null) => (r ? { ...r, inFlight: (r.inFlight ?? []).filter(t => t.key !== key) } : r)
    let res: Awaited<ReturnType<typeof next>>
    try {
      res = await next(e)
    } catch (err) {
      await update($, runA, land).catch(() => undefined)
      throw err
    }
    const failed = res.deny !== undefined || res.isError === true
    const t1 = await $.clock.now().catch(() => 0)
    await update($, runA, r =>
      r
        ? {
            ...land(r)!,
            lastEventAt: t1,
            fails: r.fails + (failed ? 1 : 0),
            failedStep: failed ? clip(label, 40) : isMain ? null : r.failedStep,
          }
        : r,
    ).catch(() => undefined)
    return res
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const r = await read($, runA)
    const agents = await read($, agentsA)
    const now = await $.clock.now()
    if (r) {
      const mark = e.isAborted ? '■' : e.reason === 'error' || e.reason === 'refusal' ? '✗' : '✓'
      const parts = [`${mark} ${fmt(e.durationMs)}`, `${r.tools} tools`]
      const tok = e.usage ? tokensOf(e.usage) : r.tokens
      if (tok) parts.push(`${k(tok)} tok`)
      if (r.usd !== null && r.usd0 !== null && r.usd > r.usd0) parts.push(usdOf(r.usd - r.usd0))
      if (r.fails) parts.push(`${r.fails} ✗`)
      // estimate vs actual, and record it for calibration
      if (r.claimMs !== null && r.claimAt !== null && !e.isAborted) {
        const actual = now - r.claimAt
        const ratio = actual / r.claimMs
        parts.push(`est ${fmt(r.claimMs)} → ${fmt(actual)} (×${ratio.toFixed(1)})`)
        if (ratio > 0.05 && ratio < 20) {
          const xs = [...ratiosOf(await $.store.get(CALIB_KEY).catch(() => null)), ratio].slice(-CALIB_MAX)
          await $.store.set(CALIB_KEY, xs).catch(() => undefined)
          factor = xs.length >= 3 ? median(xs) : null
        }
      }
      if (agents.length) {
        const fin = agents.filter(a => a.status !== 'running').length
        parts.push(`agents ${fin}/${agents.length}`)
      }
      // stays until clicked
      $.ui.toast(parts.join(' · '), { timeoutMs: 24 * 3_600_000 })
    }
    await update($, runA, () => null)
    if (!agents.some(a => a.status === 'running')) {
      await update($, jobA, j => (j ? { ...j, endedAt: j.endedAt ?? now } : j))
      stopTicker()
    }
    return next(e)
  })

  // ---- drawing ----

  type El = ElementTable

  const agentRows = (el: El, agents: AgentRow[], now: number) => {
    const { Box, Text } = el
    return agents.map(a => {
      const end = a.endedAt ?? now
      const mark =
        a.status === 'running' ? { g: '⟳', c: 'cyan' as const }
        : a.status === 'completed' ? { g: '✓', c: 'green' as const }
        : a.status === 'failed' ? { g: '✗', c: 'red' as const }
        : { g: '■', c: 'yellow' as const }
      const word = a.status === 'running' ? 'running' : a.status === 'completed' ? 'done' : a.status
      const detail = [`${word} ${fmt(end - a.startedAt)}`]
      if (a.tokens) detail.push(`${k(a.tokens)} tokens`)
      if (a.usd > 0) detail.push(`≈ ${usdOf(a.usd)}`)
      return (
        <Box key={a.id} flexDirection="column">
          <Text>
            <Text color={mark.c}>{mark.g} </Text>
            {a.name}
          </Text>
          <Text dimColor>{'   '}{detail.join(' · ')}</Text>
        </Box>
      )
    })
  }

  const planRows = (el: El, plan: PlanItem[]) => {
    const { Text } = el
    return plan.map((p, i) => {
      const m =
        p.status === 'completed' ? { g: '✓', c: 'green' as const }
        : p.status === 'in_progress' ? { g: '⟳', c: 'cyan' as const }
        : { g: '·', c: undefined }
      return (
        <Text key={`plan-${i}`} dimColor={p.status === 'completed'}>
          <Text color={m.c}>{m.g} </Text>
          {p.content}
        </Text>
      )
    })
  }

  const jobLine = (agents: AgentRow[], job: Job | null, now: number): string => {
    const usd = agents.reduce((s, a) => s + a.usd, 0)
    const fin = agents.filter(a => a.status !== 'running').length
    const parts = [`${agents.length} helper${agents.length === 1 ? '' : 's'}`, `${fin} done`]
    if (usd > 0) parts.push(`≈ ${usdOf(usd)} at API prices`)
    if (job) parts.push(fmt((job.endedAt ?? now) - job.startedAt))
    return `Whole job: ${parts.join(', ')}`
  }

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const r = await read($, runA)
    const agents = await read($, agentsA)
    const status = await read($, statusA)
    const running = agents.some(a => a.status === 'running')
    const usage = await read($, usageA)
    const now = Math.max(await read($, nowA), r?.lastEventAt ?? 0)
    const segs = usage ? usageSegs(usage, now) : []
    if (!r && !running && !status.length && !segs.length) return next(e)
    const el = $.ui.resolve(e)
    const { Box, Text, Button } = el
    const expanded = await read($, expandedA)
    const job = await read($, jobA)
    const usageRow = segs.length ? (
      <Text key="usage" dimColor wrap="truncate-end">
        {segs.map((s, i) => (
          <Text key={`u-${i}`} color={s.color} dimColor={!s.color}>
            {i ? ' · ' : ''}{s.text}
          </Text>
        ))}
      </Text>
    ) : null
    // idle with nothing but usage: the slim borderless line
    if (!r && !running && !status.length) return <Box paddingX={1}>{usageRow}</Box>
    const statusRows = status.map(b => {
      const l = statusLine(b, now)
      return (
        <Text key={`status-${b.file}`} wrap="truncate-end">
          <Text color={l.color} bold>{l.glyph} </Text>
          <Text color={l.color}>{l.bar}</Text>
          <Text tabular>{l.text}</Text>
        </Text>
      )
    })
    if (!r && !running) {
      const tone: Tone = status.some(b => b.state === 'fail') ? 'red'
        : status.some(b => b.state === 'running') ? 'cyan'
        : status.some(b => b.state === 'waiting') ? 'yellow'
        : 'green'
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={tone} paddingX={1}>
          {statusRows}
          {usageRow}
        </Box>
      )
    }

    // the longest-running tool, if any: while one runs the turn is working, not stalled
    const open = r?.inFlight ?? []
    const longest = open.reduce<(typeof open)[number] | null>((a, t) => (a && a.since <= t.since ? a : t), null)
    const toolMs = longest ? now - longest.since : 0
    const stalled = r ? (longest ? toolMs >= TOOL_STALL_MS : now - r.lastEventAt >= STALL_MS) : false
    const color = r?.failedStep ? 'red' : stalled ? 'yellow' : 'cyan'
    const glyph = r?.failedStep ? '✗' : stalled ? '⏸' : '⟳'

    const bits: string[] = []
    let bar = ''
    if (r) {
      const done = r.plan.filter(p => p.status === 'completed').length
      const c = r.count
      const frac = c && c.total > 0 ? Math.min(1, c.done / c.total) : r.plan.length ? done / r.plan.length : null
      const filled = frac === null ? 0 : Math.round(frac * 10)
      bar = frac === null ? '' : `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} `
      bits.push(fmt(now - r.startedAt))
      const left = eta(r, now)
      if (left) bits.push(`${left} left`)
      if (r.failedStep) bits.push(`✗ ${r.failedStep}`)
      else if (longest && toolMs >= STALL_MS) bits.push(`${longest.tool} running ${fmt(toolMs)}`)
      else if (stalled) bits.push(`${fmt(now - r.lastEventAt)} idle`)
      bits.push(clip(r.step, 56))
      if (c && c.total > 0) bits.push(`${c.name} ${k(c.done)}/${k(c.total)}`)
      else if (r.plan.length) bits.push(`${done}/${r.plan.length}`)
    } else if (job) {
      bits.push(fmt(now - job.startedAt), 'helpers still working')
    }
    if (agents.length) {
      const fin = agents.filter(a => a.status !== 'running').length
      const failed = agents.filter(a => a.status === 'failed').length
      bits.push(`agents ${fin}/${agents.length}${failed ? ` (${failed}✗)` : ''}`)
    }
    if (r?.tokens) bits.push(`${k(r.tokens)} tok`)
    if (r && r.usd !== null && r.usd0 !== null && r.usd > r.usd0) bits.push(usdOf(r.usd - r.usd0))

    const toggle = () => update($, expandedA, x => !x)
    const openPane = async () => {
      await $.ui.open({ id: PANE, title: 'Turn progress' })
      await update($, expandedA, () => false)
    }

    return (
      <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
        <Button key="bar" plain onPress={toggle}>
          <Text color={color} bold>{glyph} </Text>
          <Text color={color}>{bar}</Text>
          <Text tabular wrap="truncate-end">{bits.join(' · ')}</Text>
          <Text dimColor> {expanded ? '▴' : '▾'}</Text>
        </Button>
        {statusRows}
        {expanded && (
          <Box key="detail" flexDirection="column" marginTop={1}>
            {planRows(el, r?.plan ?? [])}
            {agents.length > 0 ? agentRows(el, agents, now) : <Text dimColor>No subagents this turn.</Text>}
            <Box marginTop={1} justifyContent="space-between">
              <Text bold>{agents.length > 0 ? jobLine(agents, job, now) : ''}</Text>
              <Button key="pane" label="Open in pane ⇥" onPress={openPane} />
            </Box>
          </Box>
        )}
        {usageRow}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const { Box, Text } = el
    const agents = await read($, agentsA)
    const job = await read($, jobA)
    const r = await read($, runA)
    const now = Math.max(await read($, nowA), r?.lastEventAt ?? 0)
    const step = r?.plan.find(p => p.status === 'in_progress')?.content
    const done = r ? r.plan.filter(p => p.status === 'completed').length : 0
    return (
      <Box flexDirection="column" gap={1}>
        {r && r.plan.length > 0 && (
          <Box flexDirection="column">
            <Text>
              <Text color="green">{'█'.repeat(Math.round((done / r.plan.length) * 20))}</Text>
              <Text dimColor>{'░'.repeat(20 - Math.round((done / r.plan.length) * 20))}</Text>
              {` ${done} of ${r.plan.length} done`}
            </Text>
            {step && <Text dimColor>Now: {step}</Text>}
          </Box>
        )}
        {r && r.plan.length > 0 && <Box flexDirection="column">{planRows(el, r.plan)}</Box>}
        {agents.length === 0 && <Text dimColor>No subagents in this job yet.</Text>}
        {agentRows(el, agents, now)}
        {agents.length > 0 && <Text bold>{jobLine(agents, job, now)}</Text>}
      </Box>
    )
  })
}
