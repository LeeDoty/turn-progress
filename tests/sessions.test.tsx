import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// every session publishes <status dir>/sessions/<id>.json; the pane lists them all,
// this session first and open; Pin to box brings another session's row into this box
const DIR = 'C:/status'
const T0 = 1_700_000_000_000
const ME = 'aaaa1111-mine'
const THEM = 'bbbb2222-other'
const TRANSCRIPT = 'C:/t/mine.jsonl'
const BAND = {
  plugin: 'turn-progress',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const
const PANE = {
  plugin: 'turn-progress',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'turn-progress-agents',
  props: {},
} as const

const norm = (p: string) => p.replace(/\\/g, '/')
const bar = (over: Record<string, unknown>) => ({
  name: 'tests publish', done: 4, total: 10, detail: '', state: 'running',
  startedAt: T0 - 40_000, updatedAt: T0, paceDone: 0, paceAt: T0 - 40_000, ...over,
})
const peer = (over: Record<string, unknown>) => ({
  session: THEM, title: 'Retire Cowork compatibility', cwd: 'E:/claude/writing', ended: false,
  turn: { glyph: '⟳', color: 'cyan', bar: '███░░░░░░░ ', text: '2m10s · Run the suites', startedAt: T0 - 130_000 },
  plan: [{ content: 'Run the suites', status: 'in_progress' }], updatedAt: T0, ...over,
})

// a fake disk: the status folder, its sessions/ folder, and this session's transcript
const disk = (on: On, files: Record<string, unknown>, writes: Record<string, string>) => {
  on('fs.list', (_, e) => {
    const p = norm(e.path)
    const names = Object.keys(files)
      .filter(f => f.startsWith(`${p}/`) && !f.slice(p.length + 1).includes('/'))
      .map(f => f.slice(p.length + 1))
    return { value: names.map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: T0, isLink: false })) }
  })
  on('fs.read', (_, e) => {
    const v = files[norm(e.path)]
    if (v === undefined) throw new Error('ENOENT')
    return { value: typeof v === 'string' ? v : JSON.stringify(v) }
  })
  on('fs.stat', (_, e) => {
    const v = files[norm(e.path)]
    if (v === undefined) throw new Error('ENOENT')
    const size = (typeof v === 'string' ? v : JSON.stringify(v)).length
    return { value: { kind: 'file' as const, size, mtimeMs: T0, isLink: false } }
  })
  on('fs.write', (_, e) => {
    writes[norm(e.path)] = e.text
    return { value: undefined }
  })
}

const start = async ($: Engine, on: On, files: Record<string, unknown>, writes: Record<string, string> = {}) => {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_STATUS_DIR: DIR })
  disk(on, files, writes)
  on('session.id', () => ({ value: ME }))
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT } as never }))
  on('session.cwd', () => ({ value: 'E:/claude/writing' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.session.start({ cwd: 'E:/claude/writing', surface: 'terminal', isInteractive: true })
  await clock.advance(2000)
  return clock
}

const transcript =
  '{"type":"user","message":"hi"}\n' +
  '{"type":"custom-title","customTitle":"Old name","sessionId":"aaaa1111-mine"}\n' +
  '{"type":"custom-title","customTitle":"Refresh \\"hollow\\"","sessionId":"aaaa1111-mine"}\n'

test('a session publishes its title (from its transcript) and its turn row', async ($, on) => {
  const writes: Record<string, string> = {}
  const clock = await start($, on, { [TRANSCRIPT]: transcript }, writes)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await clock.advance(2000)
  const raw = writes[`${DIR}/sessions/${ME}.json`]
  expect(raw).toBeDefined()
  const o = JSON.parse(raw!)
  expect(o.title).toBe('Refresh "hollow"')
  expect(o.session).toBe(ME)
  expect(o.ended).toBe(false)
  expect(o.turn.text).toMatch(/thinking/)
})

test('the pane lists this session first and open, others closed with a summary', async ($, on) => {
  await start($, on, {
    [TRANSCRIPT]: transcript,
    [`${DIR}/sessions/${THEM}.json`]: peer({}),
    [`${DIR}/mine.aaaa1111.json`]: bar({ name: 'refresh Hollow', session: ME }),
    [`${DIR}/theirs.bbbb2222.json`]: bar({ name: 'tests refresh', session: THEM, state: 'fail', detail: '1 failure' }),
    [`${DIR}/export.json`]: bar({ name: 'export pdfs' }),
  })
  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const at = (re: RegExp) => texts.findIndex(t => re.test(t))
  expect(at(/▾ Refresh "hollow" \(this session\)/)).toBeGreaterThanOrEqual(0)
  expect(at(/▸ Retire Cowork compatibility/)).toBeGreaterThan(at(/this session/))
  expect(at(/working 2m1\ds · 1 failed/)).toBeGreaterThan(0)
  expect(at(/refresh Hollow/)).toBeGreaterThan(at(/this session/))
  // closed: the other session's rows are not drawn yet
  expect(at(/tests refresh/)).toBe(-1)
  expect(at(/▸ Outside Claude Code/)).toBeGreaterThan(at(/Retire Cowork/))
  await ui.press({ key: `h-${THEM}` })
  const after = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(after.some(t => /tests refresh/.test(t))).toBe(true)
  expect(after.some(t => /2m10s · Run the suites/.test(t))).toBe(true)
  await ui.unmount()
})

test("Pin to box puts another session's bar and turn in this box; Unpin takes them out", async ($, on) => {
  await start($, on, {
    [TRANSCRIPT]: transcript,
    [`${DIR}/sessions/${THEM}.json`]: peer({}),
    [`${DIR}/theirs.bbbb2222.json`]: bar({ name: 'tests refresh', session: THEM }),
  })
  const box = await $.ui.mount(BAND)
  await box.press({ key: 'toggle' })
  expect(await box.find({ type: 'Text', text: /tests refresh/ })).toBeUndefined()
  expect(await box.find({ type: 'Text', text: /1 other session working/ })).toBeDefined()

  const pane = await $.ui.mount(PANE)
  await pane.press({ key: `h-${THEM}` })
  await pane.press({ key: 'pin-bar:theirs.bbbb2222.json' })
  await pane.press({ key: `pin-turn:${THEM}` })
  expect(await box.find({ type: 'Text', text: /tests refresh/ })).toBeDefined()
  expect(await box.find({ type: 'Text', text: /Run the suites/ })).toBeDefined()
  expect(await box.find({ type: 'Text', text: /Retire Cowork compatibility ›/ })).toBeDefined()

  await pane.press({ key: 'pin-bar:theirs.bbbb2222.json' })
  expect(await box.find({ type: 'Text', text: /tests refresh/ })).toBeUndefined()
  expect(await box.find({ type: 'Text', text: /Run the suites/ })).toBeDefined()
  await pane.unmount()
  await box.unmount()
})

test('an ended or silent session loses its turn row but keeps its title', async ($, on) => {
  await start($, on, {
    [TRANSCRIPT]: transcript,
    [`${DIR}/sessions/${THEM}.json`]: peer({ ended: true }),
    [`${DIR}/theirs.bbbb2222.json`]: bar({ name: 'tests refresh', session: THEM }),
  })
  const box = await $.ui.mount(BAND)
  // nothing of this session's to open, and no live session working: no toggle at all
  expect(await box.find({ key: 'toggle' })).toBeUndefined()
  const pane = await $.ui.mount(PANE)
  expect(await pane.find({ type: 'Text', text: /▸ Retire Cowork compatibility/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /working/ })).toBeUndefined()
  await pane.unmount()
  await box.unmount()
})
