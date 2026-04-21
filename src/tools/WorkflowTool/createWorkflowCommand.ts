import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.js'
import memoize from 'lodash-es/memoize.js'
import { basename, dirname, relative, sep } from 'path'
import type { Command } from '../../commands.js'
import {
  extractDescriptionFromMarkdown,
  loadMarkdownFilesForSubdir,
  parseSlashCommandToolsFromFrontmatter,
} from '../../utils/markdownConfigLoader.js'

type WorkflowCommandOptions = {
  name: string
  description: string
  markdownContent: string
  source: Command['source']
  allowedTools?: string[]
  whenToUse?: string
}

function buildWorkflowPrompt(
  markdownContent: string,
  args: string,
): ContentBlockParam[] {
  const parts = [
    'Run this workflow as a spec-first execution flow.',
    '',
    markdownContent.trim(),
  ]

  if (args.trim()) {
    parts.push('', `User input: ${args.trim()}`)
  }

  return [{ type: 'text', text: parts.join('\n') }]
}

export function createWorkflowCommand({
  name,
  description,
  markdownContent,
  source,
  allowedTools,
  whenToUse,
}: WorkflowCommandOptions): Command {
  return {
    type: 'prompt',
    name,
    description,
    progressMessage: `running workflow ${name}`,
    contentLength: markdownContent.length,
    source,
    kind: 'workflow',
    whenToUse,
    allowedTools,
    async getPromptForCommand(args): Promise<ContentBlockParam[]> {
      return buildWorkflowPrompt(markdownContent, args)
    },
  }
}

function getWorkflowCommandName(filePath: string, baseDir: string): string {
  const rel = relative(baseDir, filePath).replace(/\.md$/, '')
  return rel.split(sep).join(':')
}

export const getWorkflowCommands = memoize(
  async (cwd: string): Promise<Command[]> => {
    const markdownFiles = await loadMarkdownFilesForSubdir('workflows', cwd)

    return markdownFiles.map(file =>
      createWorkflowCommand({
        name: getWorkflowCommandName(file.filePath, file.baseDir),
        description:
          (typeof file.frontmatter.description === 'string' &&
          file.frontmatter.description.trim()
            ? file.frontmatter.description.trim()
            : extractDescriptionFromMarkdown(
                file.content,
                `Workflow ${basename(dirname(file.filePath))}`,
              )) || 'Workflow command',
        markdownContent: file.content,
        source: file.source,
        allowedTools: parseSlashCommandToolsFromFrontmatter(
          file.frontmatter['allowed-tools'] ?? file.frontmatter.tools,
        ),
        whenToUse:
          typeof file.frontmatter.whenToUse === 'string'
            ? file.frontmatter.whenToUse
            : undefined,
      }),
    )
  },
)
