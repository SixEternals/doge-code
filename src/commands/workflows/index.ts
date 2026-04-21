import type { Command } from '../../commands.js'

const workflows: Command = {
  type: 'local-jsx',
  name: 'workflows',
  description:
    'Show help for workflow scripts and the supervisor-style workflow entrypoint',
  load: () => import('./workflows.js'),
}

export default workflows
