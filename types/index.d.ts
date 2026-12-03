export type Count = { name: string; done: number; total: number; startedAt: number }
export type InFlight = { key: number; tool: string; since: number }
export type PlanItem = { content: string; status: string }
export type Run = {
  startedAt: number
  lastEventAt: number
  tools: number
  fails: number
  failedStep: string | null
  step: string
  plan: PlanItem[]
  count: Count | null
  claimEndsAt: number | null
  claimMs: number | null
  claimAt: number | null
  tokens: number
  usd0: number | null
  usd: number | null
  // tool calls started and not yet returned
  inFlight: InFlight[]
}
export type AgentStatus = 'running' | 'completed' | 'failed' | 'stopped'
export type AgentRow = {
  id: string
  name: string
  type: string
  status: AgentStatus
  startedAt: number
  endedAt: number | null
  tokens: number
  usd: number
}
export type Job = { startedAt: number; endedAt: number | null }
// one status file written by a script (tools/progress.py): <status dir>/<slug>.json
export type StatusState = 'running' | 'waiting' | 'done' | 'fail'
export type StatusBar = {
  file: string
  name: string
  done: number
  total: number
  detail: string
  state: StatusState
  startedAt: number
  updatedAt: number
  paceDone: number
  paceAt: number
  resetAt: number | null
  // the Claude Code session that wrote it (CLAUDE_CODE_SESSION_ID); null = every session's
  session: string | null
}

// one rate-limit window as the last response reported it
export type RateRow = { kind: string; percent: number; resetsAt: number | null }
// what the usage line draws: context, compaction point, limits, cache warmth
export type UsageInfo = {
  ctxTokens: number | null
  window: number
  compactAt: number | null
  rates: RateRow[]
  lastResponseAt: number | null
  cacheTtlMs: number
  alerted: string[]
}

// a rendered progress row: what the box draws for a turn or a script bar
export type Line = { glyph: string; color: 'cyan' | 'yellow' | 'green' | 'red'; bar: string; text: string }

// what each interactive session publishes to <status dir>/sessions/<id>.json,
// so every other session's pane can list it
export type Peer = {
  session: string
  title: string
  cwd: string
  updatedAt: number
  ended: boolean
  // null between turns
  turn: (Line & { startedAt: number }) | null
  plan: PlanItem[]
}

// a finished turn as the box keeps it: its summary row, task list and script bars
export type Last = { line: Line; plan: PlanItem[]; bars: StatusBar[]; startedAt: number; endedAt: number }

declare module 'claude-code' {
  interface PluginState {
    'turn-progress': {
      usage: Shaped<UsageInfo | null>
      run: Shaped<Run | null>
      now: number
      agents: Shaped<AgentRow[]>
      job: Shaped<Job | null>
      expanded: boolean
      status: Shaped<StatusBar[]>
      // the box's one toggle
      open: boolean
      // the last finished turn, shown when the box is reopened between turns
      last: Shaped<Last | null>
      // this session's id, as status files are stamped with it
      me: string | null
      // other sessions, from their published files
      peers: Shaped<Peer[]>
      // pane sections the person opened or closed: session id ('' = outside) -> open
      paneOpen: Record<string, boolean>
      // other sessions' rows pinned into this box: 'bar:<file>' or 'turn:<session id>'
      pins: string[]
    }
  }
}
