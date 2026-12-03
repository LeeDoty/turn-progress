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
    }
  }
}
