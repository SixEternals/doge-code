import {
  OUTPUT_FILE_TAG,
  STATUS_TAG,
  SUMMARY_TAG,
  TASK_ID_TAG,
  TASK_NOTIFICATION_TAG,
  TASK_TYPE_TAG,
  TOOL_USE_ID_TAG,
} from '../../constants/xml.js'
import type { SetAppState, Task, TaskStateBase, TaskStatus } from '../../Task.js'
import { enqueuePendingNotification } from '../../utils/messageQueueManager.js'
import { getTaskOutputPath } from '../../utils/task/diskOutput.js'
import { updateTaskState } from '../../utils/task/framework.js'

export type WorkflowPhase =
  | 'spec'
  | 'planning'
  | 'implementation'
  | 'verification'
  | 'completed'

export type WorkflowAgentStatus = Extract<
  TaskStatus,
  'pending' | 'running' | 'completed' | 'failed' | 'killed'
>

export type WorkflowAgentState = {
  id: string
  role?: string
  description: string
  status: WorkflowAgentStatus
  summary?: string
  error?: string
  retryCount: number
}

export type LocalWorkflowTaskState = TaskStateBase & {
  type: 'local_workflow'
  workflowName: string
  currentPhase: WorkflowPhase
  spec?: string
  plan?: string
  workstreams: string[]
  acceptanceCriteria: string[]
  verificationPlan: string[]
  notes?: string
  agents: WorkflowAgentState[]
}

export function isLocalWorkflowTask(
  value: unknown,
): value is LocalWorkflowTaskState {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'local_workflow'
  )
}

function markWorkflowKilled(
  taskId: string,
  setAppState: SetAppState,
  status: Extract<TaskStatus, 'killed' | 'completed' | 'failed'> = 'killed',
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    status,
    currentPhase: status === 'completed' ? 'completed' : task.currentPhase,
    endTime: Date.now(),
  }))
}

function getWorkflowSummary(
  workflowName: string,
  status: Extract<TaskStatus, 'completed' | 'failed' | 'killed'>,
): string {
  switch (status) {
    case 'completed':
      return `Workflow "${workflowName}" completed`
    case 'failed':
      return `Workflow "${workflowName}" failed`
    case 'killed':
      return `Workflow "${workflowName}" was stopped`
  }
}

export function enqueueWorkflowNotification(
  taskId: string,
  setAppState: SetAppState,
  status: Extract<TaskStatus, 'completed' | 'failed' | 'killed'>,
): void {
  let shouldEnqueue = false
  let workflowName = 'workflow'
  let toolUseId: string | undefined

  setAppState(prev => {
    const task = prev.tasks?.[taskId]
    if (!isLocalWorkflowTask(task) || task.notified) {
      return prev
    }

    shouldEnqueue = true
    workflowName = task.workflowName
    toolUseId = task.toolUseId

    return {
      ...prev,
      tasks: {
        ...prev.tasks,
        [taskId]: {
          ...task,
          notified: true,
        },
      },
    }
  })

  if (!shouldEnqueue) return

  const toolUseIdLine = toolUseId
    ? `\n<${TOOL_USE_ID_TAG}>${toolUseId}</${TOOL_USE_ID_TAG}>`
    : ''
  const outputPath = getTaskOutputPath(taskId)
  const summary = getWorkflowSummary(workflowName, status)
  const message = `<${TASK_NOTIFICATION_TAG}>
<${TASK_ID_TAG}>${taskId}</${TASK_ID_TAG}>${toolUseIdLine}
<${TASK_TYPE_TAG}>local_workflow</${TASK_TYPE_TAG}>
<${OUTPUT_FILE_TAG}>${outputPath}</${OUTPUT_FILE_TAG}>
<${STATUS_TAG}>${status}</${STATUS_TAG}>
<${SUMMARY_TAG}>${summary}</${SUMMARY_TAG}>
</${TASK_NOTIFICATION_TAG}>`

  enqueuePendingNotification({
    value: message,
    mode: 'task-notification',
  })
}

export const LocalWorkflowTask: Task = {
  name: 'LocalWorkflowTask',
  type: 'local_workflow',
  async kill(taskId, setAppState) {
    markWorkflowKilled(taskId, setAppState, 'killed')
    enqueueWorkflowNotification(taskId, setAppState, 'killed')
  },
}

export function killWorkflowTask(
  taskId: string,
  setAppState: SetAppState,
): void {
  markWorkflowKilled(taskId, setAppState, 'killed')
  enqueueWorkflowNotification(taskId, setAppState, 'killed')
}

export function skipWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    agents: task.agents.map(agent =>
      agent.id === agentId
        ? {
            ...agent,
            status: 'killed',
            summary: agent.summary ?? 'Skipped by user',
          }
        : agent,
    ),
  }))
}

export function retryWorkflowAgent(
  taskId: string,
  agentId: string,
  setAppState: SetAppState,
): void {
  updateTaskState<LocalWorkflowTaskState>(taskId, setAppState, task => ({
    ...task,
    agents: task.agents.map(agent =>
      agent.id === agentId
        ? {
            ...agent,
            status: 'pending',
            error: undefined,
            retryCount: agent.retryCount + 1,
          }
        : agent,
    ),
  }))
}
