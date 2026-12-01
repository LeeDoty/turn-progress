export type Count = { name: string; done: number; total: number; startedAt: number }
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

declare module 'claude-code' {
  interface PluginState {
    'turn-progress': {
      run: Shaped<Run | null>
      now: number
      agents: Shaped<AgentRow[]>
      job: Shaped<Job | null>
      expanded: boolean
    }
  }
}
