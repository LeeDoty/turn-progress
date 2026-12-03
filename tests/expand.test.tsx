import { expect, mock, test } from 'claude-code/testing'

// clicking the bar must expand it on any turn, with or without subagents
const T0 = 1_700_000_000_000
const BAND = {
  plugin: 'turn-progress',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: pressing the bar with no subagents expands it; the pane button follows the box toggle`, async ($, on) => {
    mock.clock(on, { now: T0 })
    mock.env(on, { CLAUDE_STATUS_DIR: 'off' })
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('ui.toast', () => ({ value: undefined }))
    await $.session.start({ cwd: 'C:/w', surface, isInteractive: true })
    await $.turn.start({ text: 'go', turnId: 't1' })

    const ui = await $.ui.mount({ ...BAND, surface })
    // open during the turn: the pane button is there before any detail is opened
    expect(await ui.find({ key: 'pane' })).toBeDefined()
    await ui.press({ key: 'bar' })
    expect(await ui.find({ type: 'Text', text: /No subagents this turn/ })).toBeDefined()
    await ui.press({ key: 'bar' })
    expect(await ui.find({ type: 'Text', text: /No subagents this turn/ })).toBeUndefined()
    // folded: never
    await ui.press({ key: 'toggle' })
    expect(await ui.find({ key: 'pane' })).toBeUndefined()
    await ui.press({ key: 'toggle' })
    expect(await ui.find({ key: 'pane' })).toBeDefined()
    // between turns: folded on finish, so no button until it is reopened
    await $.turn.complete({ answer: '', durationMs: 5000, isAborted: false, turnId: 't1', reason: 'answer' })
    expect(await ui.find({ key: 'pane' })).toBeUndefined()
    await ui.press({ key: 'toggle' })
    expect(await ui.find({ key: 'pane' })).toBeDefined()
    await ui.unmount()
  })
}
