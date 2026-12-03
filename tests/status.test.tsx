import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// bars a script reports through status files (tools/progress.py in the writing project)
const DIR = 'C:/status'
const T0 = 1_700_000_000_000
const BAND = {
  plugin: 'turn-progress',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const

// the engine hands a hook the path in the host's own spelling (C:\status on Windows)
const norm = (p: string) => p.replace(/\\/g, '/')
const files = (on: On, map: Record<string, unknown>) => {
  on('fs.list', (_, e) => ({
    value:
      norm(e.path) === DIR
        ? Object.keys(map).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: T0, isLink: false }))
        : [],
  }))
  on('fs.read', (_, e) => {
    const v = map[norm(e.path).slice(DIR.length + 1)]
    if (v === undefined) throw new Error('ENOENT')
    return { value: typeof v === 'string' ? v : JSON.stringify(v) }
  })
}

const bar = (over: Record<string, unknown>) => ({
  name: 'blind-reader Hollow', done: 4, total: 10, detail: 'Ava: ch 4', state: 'running',
  startedAt: T0 - 40_000, updatedAt: T0, paceDone: 0, paceAt: T0 - 40_000, ...over,
})

const start = async ($: Engine, on: On, map: Record<string, unknown>, env?: Record<string, string>) => {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, env ?? { CLAUDE_STATUS_DIR: DIR })
  files(on, map)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: 'C:/w', surface: 'terminal', isInteractive: true })
  await clock.advance(2000)
  return clock
}

test('a running bar shows its count, detail and ETA from its pace', async ($, on) => {
  await start($, on, { 'blind-reader-hollow.json': bar({}) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'toggle' })
  const row = await ui.find({ type: 'Text', text: /blind-reader Hollow · 4\/10 · Ava: ch 4 · ~1m0[0-9]s left/ })
  expect(row).toBeDefined()
  await ui.unmount()
})

test('a waiting bar shows when its limit resets', async ($, on) => {
  await start($, on, { 'r.json': bar({ state: 'waiting', resetAt: T0 + 2 * 3_600_000 }) })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /waiting · resets \d\d:\d\d \(in 1\d\dm\d\ds\)/ })).toBeDefined()
  await ui.unmount()
})

test('a stale running bar, a long-done bar and junk files are not drawn', async ($, on) => {
  await start($, on, {
    'old.json': bar({ name: 'old', updatedAt: T0 - 11 * 60_000 }),
    'fin.json': bar({ name: 'fin', state: 'done', updatedAt: T0 - 3 * 60_000 }),
    'junk.json': '{not json',
    'odd.json': { state: 'exploded' },
  })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /old|fin/ })).toBeUndefined()
  await ui.unmount()
})

test("a bar stamped with another session's id stays in that session's box", async ($, on) => {
  on('session.id', () => ({ value: 'aaaa1111-mine' }))
  await start($, on, {
    'mine.aaaa1111.json': bar({ name: 'tests mine', session: 'aaaa1111-mine' }),
    'theirs.bbbb2222.json': bar({ name: 'tests theirs', session: 'bbbb2222-other' }),
    'shared.json': bar({ name: 'export pdfs' }),
  })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /tests mine/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /export pdfs/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tests theirs/ })).toBeUndefined()
  await ui.unmount()
})

test('between turns the box starts folded to its ctx line, with nothing to open when nothing ran', async ($, on) => {
  await start($, on, { 'r.json': bar({ name: 'refresh Hollow' }) })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeUndefined()
  expect(await ui.find({ key: 'toggle' })).toBeDefined()
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeDefined()
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeUndefined()
  await ui.unmount()
})

test('a turn opens the box; its end folds it, and ▾ reopens the last interaction until the next turn', async ($, on) => {
  const map: Record<string, unknown> = {}
  const clock = await start($, on, map)
  const ui = await $.ui.mount(BAND)
  await $.turn.start({ text: 'go', turnId: 't1' })
  // the box is open during the turn: a script bar appears under the turn row
  map['r.json'] = bar({ name: 'refresh Hollow', state: 'running', startedAt: T0, paceAt: T0, updatedAt: T0 + 2000, done: 3, total: 6 })
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /refresh Hollow · 3\/6/ })).toBeDefined()
  map['r.json'] = bar({ name: 'refresh Hollow', state: 'done', startedAt: T0, updatedAt: T0 + 4000, done: 6, total: 6 })
  await clock.advance(2000)
  await $.turn.complete({ answer: '', durationMs: 5000, isAborted: false, turnId: 't1', reason: 'answer' })
  // folded: only the ctx line and its toggle
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeUndefined()
  // long after the done bar would have expired, ▾ still brings back the whole interaction
  delete map['r.json']
  await clock.advance(10 * 60_000)
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ type: 'Text', text: /refresh Hollow · 6\/6 · done in 4s/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5s · \d+ tools/ })).toBeDefined()
  // the next turn starts open and forgets it
  await $.turn.start({ text: 'again', turnId: 't2' })
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeUndefined()
  await ui.unmount()
})

test('collapsing mid-turn leaves only the ctx line', async ($, on) => {
  const clock = await start($, on, { 'r.json': bar({ name: 'refresh Hollow' }) })
  const ui = await $.ui.mount(BAND)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await clock.advance(1000)
  expect(await ui.find({ key: 'bar' })).toBeDefined()
  await ui.press({ key: 'toggle' })
  expect(await ui.find({ key: 'bar' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /refresh Hollow/ })).toBeUndefined()
  expect(await ui.find({ key: 'toggle' })).toBeDefined()
  await ui.unmount()
})

test('a new failure opens the folded box and is drawn red; one already there at start does not', async ($, on) => {
  const map: Record<string, unknown> = { 'old.json': bar({ name: 'old run', state: 'fail', detail: 'stale' }) }
  const clock = await start($, on, map)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /old run/ })).toBeUndefined()
  // a running bar changing does not open it
  map['p.json'] = bar({ name: 'tests publish', updatedAt: T0 + 2000 })
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /tests publish/ })).toBeUndefined()
  // its failure does
  map['p.json'] = bar({ name: 'tests publish', state: 'fail', detail: '1 failure', updatedAt: T0 + 4000 })
  await clock.advance(2000)
  const row = await ui.find({ type: 'Text', text: /^tests publish · 4\/10 · failed: 1 failure$/ })
  expect(row).toBeDefined()
  expect(row!.props.color).toBe('red')
  expect(row!.props.bold).toBe(true)
  await ui.unmount()
})

test('CLAUDE_STATUS_DIR=off draws nothing', async ($, on) => {
  await start($, on, { 'r.json': bar({}) }, { CLAUDE_STATUS_DIR: 'off' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /blind-reader/ })).toBeUndefined()
  await ui.unmount()
})
