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
