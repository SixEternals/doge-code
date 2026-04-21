import { z } from 'zod/v4'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import type { SetAppState } from '../../Task.js'
import type { Tool, ToolUseContext } from '../../Tool.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { isLocalAgentTask, registerAsyncAgent } from '../../tasks/LocalAgentTask/LocalAgentTask.js'
import type { AppState } from '../../state/AppStateStore.js'
import { assembleToolPool } from '../../tools.js'
import { runAsyncAgentLifecycle } from '../../tools/AgentTool/agentToolUtils.js'
import { VERIFICATION_AGENT } from '../../tools/AgentTool/built-in/verificationAgent.js'
import { isBuiltInAgent, type AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js'
import { runAgent } from '../../tools/AgentTool/runAgent.js'
import { runWithAgentContext } from '../../utils/agentContext.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { extractTextContent, createUserMessage } from '../../utils/messages.js'
import { isHumanTurn } from '../../utils/messagePredicates.js'
import { getAgentModel } from '../../utils/model/agent.js'
import { getQuerySourceForAgent } from '../../utils/promptCategory.js'
import { getPlanFilePath } from '../../utils/plans.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import { getParentSessionId } from '../../utils/teammate.js'
import { createAgentId } from '../../utils/uuid.js'
import { VERIFY_PLAN_EXECUTION_TOOL_NAME } from './constants.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z
      .enum(['start', 'complete'])
      .default('start')
      .describe(
        'Use "start" when beginning verification work and "complete" after verification is finished.',
      ),
    verdict: z
      .enum(['pass', 'fail', 'partial'])
      .optional()
      .describe('Required when action is "complete".'),
    summary: z
      .string()
      .optional()
      .describe('Concise summary of what verification covered or found.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    message: z.string(),
    plan: z.string().optional(),
    verification_started: z.boolean(),
    verification_completed: z.boolean(),
    verifier_task_id: z.string().optional(),
    verifier_status: z
      .enum(['pending', 'running', 'completed', 'failed', 'killed'])
      .optional(),
    verdict: z.enum(['pass', 'fail', 'partial']).optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
type Output = z.infer<OutputSchema>

function extractVerdict(
  text: string | undefined,
): 'pass' | 'fail' | 'partial' | undefined {
  if (!text) return undefined
  const match = text.match(/VERDICT:\s*(PASS|FAIL|PARTIAL)\b/i)
  if (!match) return undefined
  return match[1]!.toLowerCase() as 'pass' | 'fail' | 'partial'
}

function getLatestHumanRequest(
  messages: typeof import('../../types/message.js').Message[],
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || !isHumanTurn(message)) continue
    return extractTextContent(message.message.content, '\n').trim() || undefined
  }
  return undefined
}

function buildVerificationPrompt(params: {
  originalRequest?: string
  plan: string
  planFilePath: string
}): string {
  const sections = [
    'Verify whether the approved plan was actually implemented correctly.',
  ]

  if (params.originalRequest) {
    sections.push(`Original user request:\n${params.originalRequest}`)
  }

  sections.push(`Plan file path: ${params.planFilePath}`)
  sections.push(`Approved plan:\n${params.plan}`)
  sections.push(
    'Use the repository state, diffs, tests, and any relevant runtime checks to verify the work independently.',
  )

  return sections.join('\n\n')
}

function resolveVerificationAgent(
  agents: AgentDefinition[],
): AgentDefinition {
  return (
    agents.find(agent => agent.agentType === VERIFICATION_AGENT.agentType) ??
    VERIFICATION_AGENT
  )
}

function syncVerificationStateFromTask(params: {
  taskId: string
  getAppState: () => AppState
  setAppState: SetAppState
}): void {
  const task = params.getAppState().tasks[params.taskId]
  if (!isLocalAgentTask(task)) return

  const taskText =
    task.result ? extractTextContent(task.result.content, '\n') : task.error
  const verdict = extractVerdict(taskText)
  const verificationCompleted = task.status === 'completed' && verdict !== undefined

  params.setAppState(prev => {
    const pending = prev.pendingPlanVerification
    if (!pending || pending.verifierTaskId !== params.taskId) {
      return prev
    }

    return {
      ...prev,
      pendingPlanVerification: {
        ...pending,
        verificationCompleted,
        verifierStatus: task.status,
        verifierVerdict: verdict,
        verifierSummary: taskText?.trim() || pending.verifierSummary,
      },
    }
  })
}

async function startVerificationAgent(params: {
  context: ToolUseContext
  canUseTool: CanUseToolFn
  plan: string
}): Promise<{
  taskId: string
  status: 'pending' | 'running'
}> {
  const { context, canUseTool, plan } = params
  const appState = context.getAppState()
  const selectedAgent = resolveVerificationAgent(
    context.options.agentDefinitions.activeAgents,
  )
  const workerPermissionContext = {
    ...appState.toolPermissionContext,
    mode: selectedAgent.permissionMode ?? 'acceptEdits',
  }
  const workerTools = assembleToolPool(workerPermissionContext, appState.mcp.tools)
  const prompt = buildVerificationPrompt({
    originalRequest: getLatestHumanRequest(context.messages),
    plan,
    planFilePath: getPlanFilePath(context.agentId),
  })
  const agentId = createAgentId()
  const rootSetAppState = context.setAppStateForTasks ?? context.setAppState
  const startTime = Date.now()
  const task = registerAsyncAgent({
    agentId,
    description: 'Verify plan execution',
    prompt,
    selectedAgent,
    setAppState: rootSetAppState,
    toolUseId: context.toolUseId,
  })

  rootSetAppState(prev => ({
    ...prev,
    pendingPlanVerification: prev.pendingPlanVerification
      ? {
          ...prev.pendingPlanVerification,
          verificationStarted: true,
          verificationCompleted: false,
          verifierTaskId: task.agentId,
          verifierStatus: 'running',
          verifierVerdict: undefined,
          verifierSummary: undefined,
        }
      : prev.pendingPlanVerification,
  }))

  const metadata = {
    prompt,
    resolvedAgentModel: getAgentModel(
      selectedAgent.model,
      context.options.mainLoopModel,
      undefined,
      appState.toolPermissionContext.mode,
    ),
    isBuiltInAgent: isBuiltInAgent(selectedAgent),
    startTime,
    agentType: selectedAgent.agentType,
    isAsync: true,
  }

  const asyncAgentContext = {
    agentId,
    parentSessionId: getParentSessionId(),
    agentType: 'subagent' as const,
    subagentName: selectedAgent.agentType,
    isBuiltIn: isBuiltInAgent(selectedAgent),
    invocationKind: 'spawn' as const,
    invocationEmitted: false,
  }

  void runWithAgentContext(asyncAgentContext, async () => {
    await runAsyncAgentLifecycle({
      taskId: task.agentId,
      abortController: task.abortController!,
      makeStream: onCacheSafeParams =>
        runAgent({
          agentDefinition: selectedAgent,
          promptMessages: [createUserMessage({ content: prompt })],
          toolUseContext: context,
          canUseTool,
          isAsync: true,
          querySource:
            context.options.querySource ??
            getQuerySourceForAgent(
              selectedAgent.agentType,
              isBuiltInAgent(selectedAgent),
            ),
          availableTools: workerTools,
          description: 'Verify plan execution',
          onCacheSafeParams,
        }),
      metadata,
      description: 'Verify plan execution',
      toolUseContext: context,
      rootSetAppState,
      agentIdForCleanup: agentId,
      enableSummarization: false,
      getWorktreeResult: async () => ({}),
    })

    syncVerificationStateFromTask({
      taskId: task.agentId,
      getAppState: context.getAppState,
      setAppState: rootSetAppState,
    })
  })

  return {
    taskId: task.agentId,
    status: 'running',
  }
}

export const VerifyPlanExecutionTool: Tool<InputSchema, Output> = buildTool({
  name: VERIFY_PLAN_EXECUTION_TOOL_NAME,
  searchHint: 'track plan verification status',
  maxResultSizeChars: 100_000,
  async description() {
    return 'Track the start and completion of plan verification for work that exited plan mode.'
  },
  async prompt() {
    return `Use this tool after implementation work that came out of plan mode.

- Call it with action="start" when independent verification begins.
- Call it again with action="complete" and a verdict once verification is done.
- This tool tracks the hard verification gate for the current planned change.`
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'VerifyPlanExecution'
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return false
  },
  toAutoClassifierInput(input) {
    return input.action
  },
  renderToolUseMessage() {
    return null
  },
  async validateInput(input, { getAppState }) {
    const pending = getAppState().pendingPlanVerification
    if (!pending) {
      return {
        result: false,
        message: 'There is no pending plan awaiting verification.',
        errorCode: 1,
      }
    }

    if (input.action === 'complete' && !input.verdict) {
      return {
        result: false,
        message: 'verdict is required when action is "complete".',
        errorCode: 2,
      }
    }

    return { result: true }
  },
  async call(input, context, canUseTool) {
    const pending = context.getAppState().pendingPlanVerification
    if (!pending) {
      throw new Error('There is no pending plan awaiting verification.')
    }

    if (input.action === 'start') {
      const existingTask =
        pending.verifierTaskId && context.getAppState().tasks[pending.verifierTaskId]
      if (
        pending.verifierTaskId &&
        existingTask &&
        isLocalAgentTask(existingTask) &&
        (existingTask.status === 'running' || existingTask.status === 'pending')
      ) {
        context.setAppState(prev => ({
          ...prev,
          pendingPlanVerification: prev.pendingPlanVerification
            ? {
                ...prev.pendingPlanVerification,
                verificationStarted: true,
                verifierStatus: existingTask.status,
              }
            : prev.pendingPlanVerification,
        }))

        return {
          data: {
            message:
              'Verification is already running in the background. Wait for that verifier task or stop it before launching another.',
            plan: pending.plan,
            verification_started: true,
            verification_completed: pending.verificationCompleted,
            verifier_task_id: pending.verifierTaskId,
            verifier_status: existingTask.status,
            verdict: pending.verifierVerdict,
          },
        }
      }

      if (!canUseTool) {
        throw new Error('VerifyPlanExecution requires canUseTool to launch the verifier agent.')
      }

      const launched = await startVerificationAgent({
        context,
        canUseTool,
        plan: pending.plan,
      })

      return {
        data: {
          message:
            'Verification started. An independent verifier agent is now running in the background.',
          plan: pending.plan,
          verification_started: true,
          verification_completed: pending.verificationCompleted,
          verifier_task_id: launched.taskId,
          verifier_status: launched.status,
          verdict: pending.verifierVerdict,
        },
      }
    }

    context.setAppState(prev => ({
      ...prev,
      pendingPlanVerification: prev.pendingPlanVerification
          ? {
              ...prev.pendingPlanVerification,
              verificationStarted: true,
              verificationCompleted: true,
              verifierStatus: prev.pendingPlanVerification.verifierStatus ?? 'completed',
              verifierVerdict: input.verdict,
              verifierSummary:
                input.summary?.trim() ||
                prev.pendingPlanVerification.verifierSummary,
            }
        : prev.pendingPlanVerification,
    }))

    return {
      data: {
        message:
          input.summary?.trim() ||
          `Verification completed with verdict: ${input.verdict}.`,
        plan: pending.plan,
        verification_started: true,
        verification_completed: true,
        verifier_task_id: pending.verifierTaskId,
        verifier_status: pending.verifierStatus,
        verdict: input.verdict,
      },
    }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: jsonStringify(output),
    }
  },
} satisfies ToolDef<InputSchema, Output>)
