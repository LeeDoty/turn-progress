import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// the usage line: context against the compaction point, limits, alerts
const T0 = 1_700_000_000_000
const BAND = {
  plugin: 'turn-progress',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 160,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

const rate = (kind: string, percentUsed: number) => ({ kind, percentUsed, resetsAt: new Date(T0 + 3_600_000).toISOString() })
const ctx = { tokens: 183_000, window: 1_000_000, percent: 18 }
// compaction point = 433K window measured against, less a 33K reserve = 400K
const breakdown = {
  categories: [
    { name: 'Messages', tokens: 183_000, color: 'x', isDeferred: false, kind: 'used' as const },
    { name: 'Autocompact buffer', tokens: 33_000, color: 'x', isDeferred: false, kind: 'buffer' as const },
  ],
  totalTokens: 183_000, maxTokens: 433_000, rawMaxTokens: 433_000, percentage: 42,
}

const start = async ($: Engine, on: On, rates: ReturnType<typeof rate>[]) => {
  mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_STATUS_DIR: 'off' })
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('session.usage', (_, e) => ({
    value: { startedAt: T0, context: e.breakdown ? { ...ctx, breakdown } : ctx, rateLimits: rates } as never,
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start({ cwd: 'C:/w', surface: 'terminal', isInteractive: true })
  const measure = (rs: ReturnType<typeof rate>[]) =>
    $.session.measure({ context: ctx, rateLimits: rs, changed: ['context', 'rateLimits'] } as never)
  await measure(rates)
  return { toasts, measure }
}

test('idle: one slim line with context to compaction, the 5-hour limit, no weekly below 80%', async ($, on) => {
  await start($, on, [rate('five_hour', 36), rate('seven_day', 39)])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /ctx 46% to compact \(183K \/ 400K max 1M\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5h 36% → \d+:\d\d (AM|PM)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /wk / })).toBeUndefined()
  await ui.unmount()
})

test('a limit past 90% shows, colours, and toasts exactly once', async ($, on) => {
  const { toasts, measure } = await start($, on, [rate('five_hour', 36), rate('seven_day', 91)])
  await measure([rate('five_hour', 36), rate('seven_day', 92)])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /wk 92%/ })).toBeDefined()
  expect(toasts.filter(t => /Weekly limit at 9\d%/.test(t)).length).toBe(1)
  await ui.unmount()
})

test('during a turn the usage line is the last row, below script bars and the expanded detail', async ($, on) => {
  const DIR = 'C:/status'
  on('fs.list', (_, e) => ({
    value: e.path.replace(/\\/g, '/') === DIR
      ? [{ name: 'suite.json', kind: 'file' as const, size: 1, mtimeMs: T0, isLink: false }]
      : [],
  }))
  on('fs.read', () => ({
    value: JSON.stringify({
      name: 'tests publish', done: 124, total: 124, detail: '14 failures', state: 'fail',
      startedAt: T0 - 60_000, updatedAt: T0, paceDone: 0, paceAt: T0 - 60_000,
    }),
  }))
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_STATUS_DIR: DIR })
  on('ui.toast', () => ({ value: undefined }))
  on('session.usage', () => ({ value: { startedAt: T0, context: ctx, rateLimits: [rate('five_hour', 3)] } as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: 'C:/w', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await clock.advance(2000)

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, isWorking: true } })
  await ui.press({ key: 'bar' })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (re: RegExp) => texts.findIndex(t => re.test(t))
  const usage = at(/^ctx \d+%/)
  expect(usage).toBeGreaterThan(-1)
  expect(usage).toBeGreaterThan(at(/tests publish/))
  expect(usage).toBeGreaterThan(at(/No subagents this turn/))
  await ui.unmount()
})
