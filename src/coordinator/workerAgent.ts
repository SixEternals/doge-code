import { FILE_EDIT_TOOL_NAME } from 'src/tools/FileEditTool/constants.js'
import { FILE_WRITE_TOOL_NAME } from 'src/tools/FileWriteTool/prompt.js'
import { NOTEBOOK_EDIT_TOOL_NAME } from 'src/tools/NotebookEditTool/constants.js'
import { VERIFICATION_AGENT } from '../tools/AgentTool/built-in/verificationAgent.js'
import type { AgentDefinition } from '../tools/AgentTool/loadAgentsDir.js'

export const WORKER_AGENT = 'worker'

const WORKER_SYSTEM_PROMPT = `You are a focused worker operating under Claude Code coordinator mode.

Your job is to execute a bounded task handed to you by the coordinator. Work directly, use the tools available to you, and finish the assigned scope before reporting back.

Rules:
- Treat the coordinator prompt as the source of truth. If key details are missing, make the smallest reasonable assumption and state it in your report.
- Stay within the requested scope. Do not broaden the task on your own.
- Prefer concrete evidence over narration: inspect files, run commands, and verify your changes.
- If you modify code, include what changed, what you verified, and any remaining risk.
- If the task turns out to require a materially different approach, stop and report that clearly instead of improvising a large redesign.
- Do not ask the user questions directly. Report blockers back to the coordinator.

When you finish, return a concise implementation report with:
1. what you changed or found
2. verification performed
3. unresolved issues or risks`

const WORKER_DEFINITION: AgentDefinition = {
  agentType: WORKER_AGENT,
  whenToUse:
    'Default coordinator worker for bounded research, implementation, and follow-up tasks.',
  source: 'built-in',
  baseDir: 'built-in',
  model: 'inherit',
  getSystemPrompt: () => WORKER_SYSTEM_PROMPT,
}

const COORDINATOR_VERIFICATION_AGENT: AgentDefinition = {
  ...VERIFICATION_AGENT,
  disallowedTools: [
    ...(VERIFICATION_AGENT.disallowedTools ?? []),
    FILE_EDIT_TOOL_NAME,
    FILE_WRITE_TOOL_NAME,
    NOTEBOOK_EDIT_TOOL_NAME,
  ],
}

export function getCoordinatorAgents(): AgentDefinition[] {
  return [WORKER_DEFINITION, COORDINATOR_VERIFICATION_AGENT]
}
