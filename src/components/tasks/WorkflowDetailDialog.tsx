import * as React from 'react'
import type { DeepImmutable } from 'src/types/utils.js'
import type { CommandResultDisplay } from '../../commands.js'
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js'
import { Box, Text } from '../../ink.js'
import { useKeybindings } from '../../keybindings/useKeybinding.js'
import type { LocalWorkflowTaskState } from '../../tasks/LocalWorkflowTask/LocalWorkflowTask.js'
import { Byline } from '../design-system/Byline.js'
import { Dialog } from '../design-system/Dialog.js'
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js'

type Props = {
  workflow: DeepImmutable<LocalWorkflowTaskState>
  onDone: (result?: string, options?: { display?: CommandResultDisplay }) => void
  onKill?: () => void
  onSkipAgent?: (agentId: string) => void
  onRetryAgent?: (agentId: string) => void
  onBack?: () => void
}

function renderList(title: string, items: readonly string[]): React.ReactNode {
  if (items.length === 0) return null
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{title}:</Text>
      {items.map(item => (
        <Text key={`${title}-${item}`}>- {item}</Text>
      ))}
    </Box>
  )
}

export function WorkflowDetailDialog({
  workflow,
  onDone,
  onKill,
  onSkipAgent,
  onRetryAgent,
  onBack,
}: Props): React.ReactNode {
  const handleClose = React.useCallback(() => {
    onDone('Workflow details dismissed', { display: 'system' })
  }, [onDone])

  useKeybindings(
    {
      'confirm:yes': handleClose,
    },
    {
      context: 'Confirmation',
    },
  )

  const handleKeyDown = React.useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'left' && onBack) {
        event.preventDefault()
        onBack()
        return
      }

      if (event.key === 'x' && workflow.status === 'running' && onKill) {
        event.preventDefault()
        onKill()
        return
      }

      if (
        event.key === 'r' &&
        workflow.status === 'running' &&
        onRetryAgent &&
        workflow.agents.length > 0
      ) {
        event.preventDefault()
        const failedAgent = workflow.agents.find(
          agent => agent.status === 'failed' || agent.status === 'killed',
        )
        if (failedAgent) {
          onRetryAgent(failedAgent.id)
        }
        return
      }

      if (
        event.key === 's' &&
        workflow.status === 'running' &&
        onSkipAgent &&
        workflow.agents.length > 0
      ) {
        event.preventDefault()
        const runningAgent = workflow.agents.find(
          agent => agent.status === 'running' || agent.status === 'pending',
        )
        if (runningAgent) {
          onSkipAgent(runningAgent.id)
        }
      }
    },
    [onBack, onKill, onRetryAgent, onSkipAgent, workflow],
  )

  return (
    <Dialog
      title={`Workflow: ${workflow.workflowName}`}
      onExit={handleClose}
      onKeyDown={handleKeyDown}
      footer={({ exitState }) =>
        exitState.pending ? (
          <Text>Press {exitState.keyName} again to exit</Text>
        ) : (
          <Byline>
            {onBack && <KeyboardShortcutHint shortcut="←" action="go back" />}
            <KeyboardShortcutHint shortcut="Esc/Enter/Space" action="close" />
            {workflow.status === 'running' && onKill && (
              <KeyboardShortcutHint shortcut="x" action="stop workflow" />
            )}
            {workflow.status === 'running' && onSkipAgent && workflow.agents.length > 0 && (
              <KeyboardShortcutHint shortcut="s" action="skip agent" />
            )}
            {workflow.status === 'running' && onRetryAgent && workflow.agents.length > 0 && (
              <KeyboardShortcutHint shortcut="r" action="retry agent" />
            )}
          </Byline>
        )
      }
    >
      <Box flexDirection="column">
        <Text>
          <Text bold>Status:</Text> {workflow.status}
        </Text>
        <Text>
          <Text bold>Phase:</Text> {workflow.currentPhase}
        </Text>
        <Text>
          <Text bold>Goal:</Text> {workflow.description}
        </Text>

        {workflow.spec && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Spec:</Text>
            <Text>{workflow.spec}</Text>
          </Box>
        )}

        {workflow.plan && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Plan:</Text>
            <Text>{workflow.plan}</Text>
          </Box>
        )}

        {renderList('Workstreams', workflow.workstreams)}
        {renderList('Acceptance criteria', workflow.acceptanceCriteria)}
        {renderList('Verification plan', workflow.verificationPlan)}

        {workflow.notes && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Notes:</Text>
            <Text>{workflow.notes}</Text>
          </Box>
        )}

        {workflow.agents.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Agents:</Text>
            {workflow.agents.map(agent => (
              <Text key={agent.id}>
                - {agent.id} [{agent.status}] {agent.description}
                {agent.summary ? ` - ${agent.summary}` : ''}
                {agent.retryCount > 0 ? ` (retries: ${agent.retryCount})` : ''}
              </Text>
            ))}
          </Box>
        )}
      </Box>
    </Dialog>
  )
}
