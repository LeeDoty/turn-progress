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
  await $.session.start({ cwd: 'C:/w', surface: 'terminal', isInteractive: true })
  await clock.advance(2000)
  return clock
}

test('a running bar shows its count, detail and ETA from its pace', async ($, on) => {
  await start($, on, { 'blind-reader-hollow.json': bar({}) })
  const ui = await $.ui.mount(BAND)
  const row = await ui.find({ type: 'Text', text: /blind-reader Hollow · 4\/10 · Ava: ch 4 · ~1m0[0-9]s left/ })
  expect(row).toBeDefined()
  await ui.unmount()
})

test('a waiting bar shows when its limit resets', async ($, on) => {
  await start($, on, { 'r.json': bar({ state: 'waiting', resetAt: T0 + 2 * 3_600_000 }) })
  const ui = await $.ui.mount(BAND)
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
  expect(await ui.find({ type: 'Text', text: /tests mine/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /export pdfs/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tests theirs/ })).toBeUndefined()
  await ui.unmount()
})

test('✕ hides a bar through its updates, and its next run shows it again', async ($, on) => {
  const map: Record<string, unknown> = {
    'p.json': bar({ name: 'tests publish', state: 'fail', detail: '1 failure' }),
    'k.json': bar({ name: 'keep me' }),
  }
  const clock = await start($, on, map)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /tests publish/ })).toBeDefined()
  await ui.press({ key: 'x-status-p.json' })
  expect(await ui.find({ type: 'Text', text: /tests publish/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /keep me/ })).toBeDefined()
  // the same run updating again stays hidden
  map['p.json'] = bar({ name: 'tests publish', state: 'fail', detail: 'still', updatedAt: T0 + 2000 })
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /tests publish/ })).toBeUndefined()
  // a new run (a new startedAt) is drawn again
  map['p.json'] = bar({ name: 'tests publish', done: 1, startedAt: T0 + 3000, paceAt: T0 + 3000, updatedAt: T0 + 4000 })
  await clock.advance(2000)
  expect(await ui.find({ type: 'Text', text: /tests publish · 1\/10/ })).toBeDefined()
  await ui.unmount()
})

test('CLAUDE_STATUS_DIR=off draws nothing', async ($, on) => {
  await start($, on, { 'r.json': bar({}) }, { CLAUDE_STATUS_DIR: 'off' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /blind-reader/ })).toBeUndefined()
  await ui.unmount()
})
