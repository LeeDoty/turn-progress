import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

// the open box: → to the side pane at its top right, ▴/▾ at the end of the ctx line, and a
// hover card behind every row and both buttons. The harness can neither hover nor report a
// `hover` prop, so these pin what it can see: each card exists, hidden, with its contents
const DIR = 'C:/status'
const T0 = 1_700_000_000_000
const BAND = {
  plugin: 'turn-progress',
  surface: 'desktop',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 40 }, view: {},
  },
} as const
const norm = (p: string) => p.replace(/\\/g, '/')
const ctx = { tokens: 168_000, window: 1_000_000 }
const breakdown = { rawMaxTokens: 400_000, categories: [{ kind: 'buffer', tokens: 33_000 }] }

const start = async ($: Engine, on: On, files: Record<string, unknown>) => {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, { CLAUDE_STATUS_DIR: DIR })
  on('fs.list', (_, e) => ({
    value: norm(e.path) === DIR
      ? Object.keys(files).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: T0, isLink: false }))
      : [],
  }))
  on('fs.read', (_, e) => {
    const v = files[norm(e.path).slice(DIR.length + 1)]
    if (v === undefined) throw new Error('ENOENT')
    return { value: JSON.stringify(v) }
  })
  on('session.usage', () => ({
    value: {
      startedAt: T0, context: { ...ctx, breakdown },
      rateLimits: [{ kind: 'five_hour', percentUsed: 7, resetsAt: new Date(T0 + 3_600_000).toISOString() }],
    } as never,
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.toast', () => ({ value: undefined }))
  await $.session.start({ cwd: 'C:/w', surface: 'desktop', isInteractive: true })
  await clock.advance(2000)
  return clock
}
const bar = {
  name: 'refresh Hollow', done: 3, total: 6, detail: 'adjudicating the long tail of findings in chapter 14',
  state: 'running', startedAt: T0 - 40_000, updatedAt: T0, paceDone: 0, paceAt: T0 - 40_000,
}

type El = { type: string; key: string | undefined; props: Record<string, unknown>; text: string }
const scopeOf = (x: El) => x.key?.replace(/^card-/, '')

test('the open box has → at its top right, ▴ on the ctx line, and a hover card on every row', async ($, on) => {
  await start($, on, { 'r.json': bar })
  await $.turn.start({ text: 'go', turnId: 't1' })
  const ui = await $.ui.mount(BAND)
  const all = (await ui.findAll({})) as El[]

  // → is in the first row, beside the turn bar, before any script bar
  const rows = all.filter(x => x.type === 'Box' && x.key?.startsWith('row-'))
  expect(rows[0]!.key).toBe('row-tp:turn')
  const texts = all.filter(x => x.type === 'Text').map(x => x.text)
  expect(texts.findIndex(t => t.trim() === '→')).toBeLessThan(texts.findIndex(t => /^refresh Hollow/.test(t)))
  expect(rows.at(-1)!.key).toBe('row-tp:ctx')

  // every card: hidden and floating, so showing it moves nothing; one per row and button
  const cards = all.filter(x => x.type === 'Box' && x.key?.startsWith('card-'))
  const scopes = cards.map(c => scopeOf(c))
  for (const c of cards) {
    expect(c.props.display).toBe('none')
    expect(c.props.position).toBe('absolute')
  }
  for (const s of ['tp:turn', 'tp:s0', 'tp:ctx', 'tp:pane', 'tp:toggle']) expect(scopes).toContain(s)
  // the upper half's cards open downward, the lower half's upward, inside the box
  expect(cards.find(c => scopeOf(c) === 'tp:turn')!.props.top).toBe(1)
  expect(cards.find(c => scopeOf(c) === 'tp:ctx')!.props.top as number).toBeLessThan(0)

  // what they say: the full detail the row clips, the context breakdown, what each button does
  const cardText = (s: string) => {
    const c = cards.find(x => scopeOf(x) === s)!
    return all.filter(x => x.type === 'Text' && x.text && c.text.includes(x.text)).map(x => x.text).join('\n')
  }
  expect(cardText('tp:s0')).toMatch(/Detail: adjudicating the long tail of findings in chapter 14/)
  expect(cardText('tp:ctx')).toMatch(/Context: 168K of /)
  expect(cardText('tp:ctx')).toMatch(/5-hour limit: 7% used, resets/)
  expect(cardText('tp:turn')).toMatch(/Now: thinking/)
  expect(cardText('tp:pane')).toMatch(/Open the side pane/)
  expect(cardText('tp:toggle')).toMatch(/Fold the box to this line/)
  await ui.unmount()
})

test('folded, the box is the ctx line, its toggle and their cards: no → and no rows', async ($, on) => {
  await start($, on, { 'r.json': bar })
  const ui = await $.ui.mount(BAND)
  const all = (await ui.findAll({})) as El[]
  expect(all.some(x => x.key === 'pane')).toBe(false)
  const rows = all.filter(x => x.type === 'Box' && x.key?.startsWith('row-')).map(x => x.key)
  expect(rows).toEqual(['row-tp:ctx'])
  const cards = all.filter(x => x.type === 'Box' && x.key?.startsWith('card-')).map(x => scopeOf(x))
  expect(cards.sort()).toEqual(['tp:ctx', 'tp:toggle'])
  await ui.unmount()
})
