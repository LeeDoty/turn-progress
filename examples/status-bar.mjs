// Report a progress bar to the turn-progress mod. Node 18+, no dependencies.
//
//   import { StatusBar } from './status-bar.mjs'
//   const bar = new StatusBar('build site', { total: pages.length })
//   for (const p of pages) { await render(p); bar.step({ detail: p.slug }) }
//   bar.done('42 pages')            // or bar.fail(String(err))
//
// Each bar is one JSON file in $CLAUDE_STATUS_DIR (default
// ~/.claude/turn-progress/status), replaced atomically. Write errors are
// swallowed: a progress bar must never break the work it reports on.
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MIN_WRITE_MS = 500

export function statusDir() {
  const d = (process.env.CLAUDE_STATUS_DIR ?? '').trim()
  if (d.toLowerCase() === 'off') return null
  return d || join(homedir(), '.claude', 'turn-progress', 'status')
}

export function slug(name) {
  const s = String(name).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-{2,}/g, '-')
  return s.replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'progress'
}

// The Claude Code session this runs under, or null outside Claude Code.
// A stamped bar shows only in that session's box; an unstamped one in all.
export function session() {
  return (process.env.CLAUDE_CODE_SESSION_ID ?? '').trim() || null
}

export function write(record) {
  const dir = statusDir()
  if (!dir) return
  const sid = session()
  const tag = (sid ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8)
  const base = tag ? `${slug(record.name)}.${tag}.json` : `${slug(record.name)}.json`
  const file = join(dir, base)
  // the temp name starts with "." so the mod never reads a half-written file
  const tmp = join(dir, `.${base}.${process.pid}.tmp`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, JSON.stringify({ ...record, ...(sid && { session: sid }), updatedAt: Date.now() }), 'utf8')
    renameSync(tmp, file)
  } catch {
    try { rmSync(tmp, { force: true }) } catch {}
  }
}

export class StatusBar {
  constructor(name, { total = 0, detail = '' } = {}) {
    const t = Date.now()
    this.r = { name, done: 0, total, detail, state: 'running', startedAt: t, paceDone: 0, paceAt: t }
    this.last = 0
    write(this.r)
  }
  #put(fields, force = false) {
    Object.assign(this.r, fields)
    if (force || Date.now() - this.last >= MIN_WRITE_MS) {
      this.last = Date.now()
      write(this.r)
    }
  }
  step({ n = 1, detail } = {}) { this.update({ done: this.r.done + n, detail }) }
  update({ done, total, detail } = {}) {
    const f = Object.fromEntries(Object.entries({ done, total, detail }).filter(([, v]) => v !== undefined))
    if (this.r.state === 'waiting') {
      // resumed after a wait: restart the pace baseline so the ETA ignores the wait
      return this.#put({ ...f, state: 'running', paceDone: this.r.done, paceAt: Date.now(), resetAt: null }, true)
    }
    this.#put(f)
  }
  wait(detail = '', resetAtMs = null) { this.#put({ state: 'waiting', detail, resetAt: resetAtMs }, true) }
  done(detail) { this.#put({ state: 'done', ...(detail !== undefined && { detail }) }, true) }
  fail(detail = '') { this.#put({ state: 'fail', detail }, true) }
}
