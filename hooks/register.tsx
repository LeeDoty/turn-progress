import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Count, PlanItem, Run } from '../types'

const runA = atom({ plugin: 'turn-progress', key: 'run' } as const, null)
const nowA = atom({ plugin: 'turn-progress', key: 'now' } as const, 0)

const STALL_MS = 60_000
const PLAN_TOOL = 'mcp__ccd_turn__update_plan'

const fmt = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}
const k = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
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
    // past the stated estimate: show estimate vs actual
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

const tokensOf = (u: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }) =>
  u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens

export const register: Register = on => {
  let ticker: { cancel: () => void } | null = null
  let lastUsd: number | null = null

  on('session.start', async ($, e, next) => {
    const xs = ratiosOf(await $.store.get(CALIB_KEY).catch(() => null))
    factor = xs.length >= 3 ? median(xs) : null
    return next(e)
  })

  on('agent.report', async ($, e, next) => {
    const failed = e.status !== 'completed'
    await update($, runA, r =>
      r
        ? {
            ...r,
            agentsDone: r.agentsDone + 1,
            agentsFailed: r.agentsFailed + (failed ? 1 : 0),
            lastEventAt: Math.max(r.lastEventAt, Date.now()),
          }
        : r,
    ).catch(() => undefined)
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const usd = e.cost?.usd
    if (usd !== undefined) {
      lastUsd = usd
      await update($, runA, r => (r ? { ...r, usd, usd0: r.usd0 ?? usd } : r))
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const now = await $.clock.now()
    const run: Run = {
      startedAt: now, lastEventAt: now, tools: 0, fails: 0, failedStep: null,
      step: 'thinking', plan: [], count: null, claimEndsAt: null, claimMs: null, claimAt: null,
      agentsSpawned: 0, agentsDone: 0, agentsFailed: 0,
      tokens: 0, usd0: lastUsd, usd: lastUsd,
    }
    await update($, runA, () => run)
    await update($, nowA, () => now)
    ticker?.cancel()
    ticker = $.clock.every(1000, () => {
      void $.clock.now().then(t => update($, nowA, () => t))
    })
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const main = e.agentId === undefined
    let text = ''
    const stream = next(e)
    while (true) {
      const it = await stream.next()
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
        const n = tokensOf(c.usage)
        const now = await $.clock.now()
        await update($, runA, r => (r ? { ...r, tokens: r.tokens + n, lastEventAt: now } : r))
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
      const agentsSpawned = r.agentsSpawned + (isMain && e.tool === 'Agent' ? 1 : 0)
      return { ...r, plan, count, step, agentsSpawned, tools: r.tools + 1, lastEventAt: t0 }
    }).catch(() => undefined)

    const res = await next(e)
    const failed = res.deny !== undefined || res.isError === true
    const t1 = await $.clock.now().catch(() => 0)
    await update($, runA, r =>
      r
        ? {
            ...r,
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
    ticker?.cancel()
    ticker = null
    const r = await read($, runA)
    if (r) {
      const mark = e.isAborted ? '■' : e.reason === 'error' || e.reason === 'refusal' ? '✗' : '✓'
      const parts = [`${mark} ${fmt(e.durationMs)}`, `${r.tools} tools`]
      const tok = e.usage ? tokensOf(e.usage) : r.tokens
      if (tok) parts.push(`${k(tok)} tok`)
      if (r.usd !== null && r.usd0 !== null && r.usd > r.usd0) parts.push(`$${(r.usd - r.usd0).toFixed(2)}`)
      if (r.fails) parts.push(`${r.fails} ✗`)
      // estimate vs actual, and record it for calibration
      if (r.claimMs !== null && r.claimAt !== null && !e.isAborted) {
        const actual = (await $.clock.now()) - r.claimAt
        const ratio = actual / r.claimMs
        parts.push(`est ${fmt(r.claimMs)} → ${fmt(actual)} (×${ratio.toFixed(1)})`)
        if (ratio > 0.05 && ratio < 20) {
          const xs = [...ratiosOf(await $.store.get(CALIB_KEY).catch(() => null)), ratio].slice(-CALIB_MAX)
          await $.store.set(CALIB_KEY, xs).catch(() => undefined)
          factor = xs.length >= 3 ? median(xs) : null
        }
      }
      if (r.agentsSpawned) parts.push(`agents ${Math.min(r.agentsDone, r.agentsSpawned)}/${r.agentsSpawned}`)
      // stays until clicked
      $.ui.toast(parts.join(' · '), { timeoutMs: 24 * 3_600_000 })
    }
    await update($, runA, () => null)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const r = await read($, runA)
    if (!r) return next(e)
    const now = Math.max(await read($, nowA), r.lastEventAt)
    const { Box, Text } = $.ui.resolve(e)

    const stalled = now - r.lastEventAt >= STALL_MS
    const color = r.failedStep ? 'red' : stalled ? 'yellow' : 'cyan'
    const glyph = r.failedStep ? '✗' : stalled ? '⏸' : '⟳'

    const done = r.plan.filter(p => p.status === 'completed').length
    const c = r.count
    const frac = c && c.total > 0 ? Math.min(1, c.done / c.total) : r.plan.length ? done / r.plan.length : null
    const filled = frac === null ? 0 : Math.round(frac * 10)
    const bar = frac === null ? '' : `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} `

    const bits = [fmt(now - r.startedAt)]
    const left = eta(r, now)
    if (left) bits.push(`${left} left`)
    if (r.failedStep) bits.push(`✗ ${r.failedStep}`)
    else if (stalled) bits.push(`${fmt(now - r.lastEventAt)} idle`)
    bits.push(clip(r.step, 56))
    if (c && c.total > 0) bits.push(`${c.name} ${k(c.done)}/${k(c.total)}`)
    else if (r.plan.length) bits.push(`${done}/${r.plan.length}`)
    if (r.agentsSpawned) {
      const fin = Math.min(r.agentsDone, r.agentsSpawned)
      bits.push(`agents ${fin}/${r.agentsSpawned}${r.agentsFailed ? ` (${r.agentsFailed}✗)` : ''}`)
    }
    if (r.tokens) bits.push(`${k(r.tokens)} tok`)
    if (r.usd !== null && r.usd0 !== null && r.usd > r.usd0) bits.push(`$${(r.usd - r.usd0).toFixed(2)}`)

    return (
      <Box borderStyle="round" borderColor={color} paddingX={1}>
        <Text color={color} bold>{glyph} </Text>
        <Text color={color}>{bar}</Text>
        <Text tabular wrap="truncate-end">{bits.join(' · ')}</Text>
      </Box>
    )
  })
}
