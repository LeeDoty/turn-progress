import { expect, mock, test } from 'claude-code/testing'

// a long tool call is work, not a stall: cyan with "<tool> running", amber only past 10 minutes
const T0 = 1_700_000_000_000
const BAND = {
  plugin: 'turn-progress',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 160,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

test('a tool running 3 minutes stays cyan; 11 minutes turns amber; a quiet model still stalls', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_STATUS_DIR: 'off' })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  // the suite answers 11.5 minutes after it starts
  on('tool.run', { tool: 'Bash' }, async () => {
    await clock.sleep(11.5 * 60_000)
    return { result: 'ok' }
  })
  await $.session.start({ cwd: 'C:/w', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't1' })

  const call = $.tool.call({ tool: 'Bash', command: 'run suite', description: 'Run the suite' } as never)
  await clock.advance(3 * 60_000)
  let ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Bash running 3m/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /idle/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '⏸ ' })).toBeUndefined()
  await ui.unmount()

  await clock.advance(8 * 60_000)
  ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: '⏸ ' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bash running 11m/ })).toBeDefined()
  await ui.unmount()

  await clock.advance(2.5 * 60_000)
  await call
  ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /2m\S* idle/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /running/ })).toBeUndefined()
  await ui.unmount()
})
