import { handlePlanModeTransition } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import { applyPermissionUpdate } from '../../utils/permissions/PermissionUpdate.js'
import { prepareContextForPlanMode } from '../../utils/permissions/permissionSetup.js'

function buildWorkflowPrompt(description: string): string {
  return [
    'Use a supervisor-style workflow for this task.',
    'First produce a concise spec in your own words.',
    'Then identify bounded workstreams, likely file boundaries, acceptance criteria, and a verification plan.',
    'For non-trivial work, prefer task decomposition and independent verification before implementation is reported complete.',
    '',
    `User request: ${description}`,
  ].join('\n')
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: LocalJSXCommandContext,
  args: string,
): Promise<null> {
  const description = args.trim()

  if (!description) {
    onDone(
      'Usage: /workflow <task>\n\nEnables plan mode and submits a supervisor-style planning prompt that asks for a spec, workstreams, acceptance criteria, and verification plan.',
      { display: 'system' },
    )
    return null
  }

  const { getAppState, setAppState } = context
  const appState = getAppState()
  const currentMode = appState.toolPermissionContext.mode

  if (currentMode !== 'plan') {
    handlePlanModeTransition(currentMode, 'plan')
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: applyPermissionUpdate(
        prepareContextForPlanMode(prev.toolPermissionContext),
        {
          type: 'setMode',
          mode: 'plan',
          destination: 'session',
        },
      ),
    }))
  }

  onDone('Enabled workflow mode', {
    display: 'system',
    nextInput: buildWorkflowPrompt(description),
    submitNextInput: true,
  })
  return null
}
