import type { Command } from '../../commands.js'

const workflow = {
  type: 'local-jsx',
  name: 'workflow',
  description:
    'Enter a supervisor-style planning workflow for a task and generate a spec-first plan',
  argumentHint: '<description>',
  load: () => import('./workflow.js'),
} satisfies Command

export default workflow
