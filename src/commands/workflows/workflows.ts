import type { LocalJSXCommandContext } from '../../commands.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: LocalJSXCommandContext,
  _args: string,
): Promise<null> {
  onDone(
    'Use /workflow <task> to start the built-in supervisor-style workflow. File-backed workflow scripts placed under a workflows directory load as their own slash commands when WORKFLOW_SCRIPTS is enabled.',
    { display: 'system' },
  )
  return null
}
