import { z } from 'zod/v4'
import {
  createTaskStateBase,
  generateTaskId,
  isTerminalTaskStatus,
} from '../../Task.js'
import type { Tool } from '../../Tool.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { enqueueWorkflowNotification } from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { registerTask, updateTaskState } from '../../utils/task/framework.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import type {
  LocalWorkflowTaskState,
  WorkflowAgentState,
  WorkflowPhase,
} from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { WORKFLOW_TOOL_NAME } from './constants.js'

const workflowAgentSchema = z.strictObject({
  id: z.string(),
  role: z.string().optional(),
  description: z.string(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'killed']),
  summary: z.string().optional(),
  error: z.string().optional(),
  retry_count: z.number().int().nonnegative().optional(),
})

const inputSchema = lazySchema(() =>
  z.strictObject({
    action: z
      .enum(['start', 'update', 'complete', 'fail'])
      .describe('Create, update, or close a tracked workflow session.'),
    workflow_id: z
      .string()
      .optional()
      .describe('Existing workflow ID. Required for update/complete/fail.'),
    name: z
      .string()
      .optional()
      .describe('Short workflow name shown in the background task UI.'),
    description: z
      .string()
      .optional()
      .describe('User-facing workflow goal or current summary.'),
    current_phase: z
      .enum(['spec', 'planning', 'implementation', 'verification', 'completed'])
      .optional()
      .describe('Current workflow phase.'),
    spec: z.string().optional().describe('Current workflow spec.'),
    plan: z.string().optional().describe('Current implementation plan.'),
    workstreams: z
      .array(z.string())
      .optional()
      .describe('Bounded workstreams owned by different agents or steps.'),
    acceptance_criteria: z
      .array(z.string())
      .optional()
      .describe('Conditions that must be true before the workflow is done.'),
    verification_plan: z
      .array(z.string())
      .optional()
      .describe('How this workflow will be independently verified.'),
    notes: z.string().optional().describe('Additional execution notes.'),
    agents: z
      .array(workflowAgentSchema)
      .optional()
      .describe('Tracked workflow workers and their current statuses.'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.object({
    workflow_id: z.string(),
    status: z.enum(['running', 'completed', 'failed']),
    current_phase: z.enum([
      'spec',
      'planning',
      'implementation',
      'verification',
      'completed',
    ]),
    message: z.string(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>
type Output = z.infer<OutputSchema>

function normalizeAgents(
  agents: z.infer<typeof workflowAgentSchema>[] | undefined,
): WorkflowAgentState[] {
  return (agents ?? []).map(agent => ({
    id: agent.id,
    role: agent.role,
    description: agent.description,
    status: agent.status,
    summary: agent.summary,
    error: agent.error,
    retryCount: agent.retry_count ?? 0,
  }))
}

function resolvePhase(
  action: z.infer<InputSchema>['action'],
  phase: WorkflowPhase | undefined,
): WorkflowPhase {
  if (action === 'complete') return 'completed'
  if (phase) return phase
  return action === 'start' ? 'spec' : 'implementation'
}

export const WorkflowTool: Tool<InputSchema, Output> = buildTool({
  name: WORKFLOW_TOOL_NAME,
  searchHint: 'track a spec-driven workflow session',
  maxResultSizeChars: 100_000,
  async description() {
    return 'Create or update a tracked workflow session with spec, plan, workstreams, and verification state.'
  },
  async prompt() {
    return `Use this tool to keep a workflow session in structured state instead of leaving it only in free-form messages.

- action="start": create a workflow session once you have a concrete goal or spec
- action="update": refresh the current phase, workstreams, plan, or agent statuses
- action="complete"/"fail": close the workflow with a terminal status

Keep the workflow state aligned with the actual execution lifecycle: spec -> planning -> implementation -> verification -> completed.`
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  userFacingName() {
    return 'Workflow'
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return false
  },
  toAutoClassifierInput(input) {
    return `${input.action}:${input.workflow_id ?? input.name ?? ''}`
  },
  renderToolUseMessage() {
    return null
  },
  async validateInput(input, { getAppState }) {
    if (input.action !== 'start' && !input.workflow_id) {
      return {
        result: false,
        message: 'workflow_id is required unless action is "start".',
        errorCode: 1,
      }
    }

    if (input.action === 'start' && !input.description && !input.name) {
      return {
        result: false,
        message: 'start requires at least a name or description.',
        errorCode: 2,
      }
    }

    if (input.workflow_id) {
      const existing = getAppState().tasks[input.workflow_id]
      if (!existing || existing.type !== 'local_workflow') {
        return {
          result: false,
          message: `No workflow found with ID: ${input.workflow_id}`,
          errorCode: 3,
        }
      }

      if (input.action === 'update' && isTerminalTaskStatus(existing.status)) {
        return {
          result: false,
          message: `Workflow ${input.workflow_id} is already terminal (status: ${existing.status}) and cannot be updated.`,
          errorCode: 4,
        }
      }
    }

    return { result: true }
  },
  async call(input, context) {
    const phase = resolvePhase(input.action, input.current_phase)
    const agents = normalizeAgents(input.agents)

    if (input.action === 'start') {
      const workflowId = generateTaskId('local_workflow')
      const description = input.description?.trim() || input.name?.trim() || workflowId
      const workflowName = input.name?.trim() || description
      const taskState: LocalWorkflowTaskState = {
        ...createTaskStateBase(
          workflowId,
          'local_workflow',
          description,
          context.toolUseId,
        ),
        type: 'local_workflow',
        status: 'running',
        workflowName,
        currentPhase: phase,
        spec: input.spec,
        plan: input.plan,
        workstreams: input.workstreams ?? [],
        acceptanceCriteria: input.acceptance_criteria ?? [],
        verificationPlan: input.verification_plan ?? [],
        notes: input.notes,
        agents,
      }

      registerTask(taskState, context.setAppState)

      return {
        data: {
          workflow_id: workflowId,
          status: 'running',
          current_phase: phase,
          message: `Started workflow "${workflowName}".`,
        },
      }
    }

    const workflowId = input.workflow_id!
    const existingWorkflow = context.getAppState().tasks[workflowId]
    if (
      input.action === 'update' &&
      existingWorkflow?.type === 'local_workflow' &&
      isTerminalTaskStatus(existingWorkflow.status)
    ) {
      throw new Error(
        `Workflow ${workflowId} is already terminal (status: ${existingWorkflow.status}) and cannot be updated.`,
      )
    }

    updateTaskState<LocalWorkflowTaskState>(workflowId, context.setAppState, task => ({
      ...task,
      description: input.description?.trim() || task.description,
      workflowName: input.name?.trim() || task.workflowName,
      currentPhase: phase,
      spec: input.spec ?? task.spec,
      plan: input.plan ?? task.plan,
      workstreams: input.workstreams ?? task.workstreams,
      acceptanceCriteria: input.acceptance_criteria ?? task.acceptanceCriteria,
      verificationPlan: input.verification_plan ?? task.verificationPlan,
      notes: input.notes ?? task.notes,
      agents: input.agents ? agents : task.agents,
      status:
        input.action === 'complete'
          ? 'completed'
          : input.action === 'fail'
            ? 'failed'
            : 'running',
      endTime:
        input.action === 'complete' || input.action === 'fail'
          ? Date.now()
          : task.endTime,
    }))

    if (input.action === 'complete' || input.action === 'fail') {
      enqueueWorkflowNotification(
        workflowId,
        context.setAppState,
        input.action === 'complete' ? 'completed' : 'failed',
      )
    }

    return {
      data: {
        workflow_id: workflowId,
        status:
          input.action === 'complete'
            ? 'completed'
            : input.action === 'fail'
              ? 'failed'
              : 'running',
        current_phase: phase,
        message:
          input.action === 'update'
            ? `Updated workflow ${workflowId}.`
            : input.action === 'complete'
              ? `Completed workflow ${workflowId}.`
              : `Marked workflow ${workflowId} as failed.`,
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
