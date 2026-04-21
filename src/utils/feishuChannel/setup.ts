import { fileURLToPath } from 'url'
import { buildMcpToolName } from '../../services/mcp/mcpStringUtils.js'
import type { ScopedMcpServerConfig } from '../../services/mcp/types.js'
import { isInBundledMode, isRunningWithBun } from '../bundledMode.js'

export const FEISHU_CHANNEL_MCP_SERVER_NAME = 'feishu'
export const FEISHU_SEND_TOOL_NAME = 'feishu_send_message'
export const DOGE_FEISHU_APP_ID_ENV = 'DOGE_FEISHU_APP_ID'
export const DOGE_FEISHU_APP_SECRET_ENV = 'DOGE_FEISHU_APP_SECRET'
export const DOGE_FEISHU_DOMAIN_ENV = 'DOGE_FEISHU_DOMAIN'
export const DOGE_FEISHU_DEBUG_ENV = 'DOGE_FEISHU_DEBUG'
export const DOGE_ENABLE_CHANNELS_ENV = 'DOGE_ENABLE_CHANNELS'

const FORWARDED_ENV_KEYS = [
  DOGE_FEISHU_APP_ID_ENV,
  DOGE_FEISHU_APP_SECRET_ENV,
  DOGE_FEISHU_DOMAIN_ENV,
  DOGE_FEISHU_DEBUG_ENV,
] as const

export function hasFeishuChannelCredentials(): boolean {
  return Boolean(
    process.env[DOGE_FEISHU_APP_ID_ENV] &&
      process.env[DOGE_FEISHU_APP_SECRET_ENV],
  )
}

export function isDogeChannelSupportEnabled(): boolean {
  return (
    process.env[DOGE_ENABLE_CHANNELS_ENV] === '1' ||
    hasFeishuChannelCredentials()
  )
}

export function shouldEnableFeishuChannelMCP(): boolean {
  return hasFeishuChannelCredentials()
}

export function setupFeishuChannelMCP(): {
  mcpConfig: Record<string, ScopedMcpServerConfig>
  allowedTools: string[]
} {
  if (!hasFeishuChannelCredentials()) {
    throw new Error(
      `${DOGE_FEISHU_APP_ID_ENV} and ${DOGE_FEISHU_APP_SECRET_ENV} are required`,
    )
  }

  const allowedTools = [
    buildMcpToolName(FEISHU_CHANNEL_MCP_SERVER_NAME, FEISHU_SEND_TOOL_NAME),
  ]

  const env = Object.fromEntries(
    FORWARDED_ENV_KEYS.flatMap(key =>
      process.env[key] ? [[key, process.env[key]!]] : [],
    ),
  )

  if (isInBundledMode()) {
    return {
      allowedTools,
      mcpConfig: {
        [FEISHU_CHANNEL_MCP_SERVER_NAME]: {
          type: 'stdio',
          command: process.execPath,
          args: ['--feishu-channel-mcp'],
          scope: 'dynamic',
          env,
        },
      },
    }
  }

  const bootstrapEntryPath = fileURLToPath(
    new URL('../../bootstrap-entry.ts', import.meta.url),
  )

  return {
    allowedTools,
    mcpConfig: {
      [FEISHU_CHANNEL_MCP_SERVER_NAME]: {
        type: 'stdio',
        command: isRunningWithBun() ? process.execPath : 'bun',
        args: [bootstrapEntryPath, '--feishu-channel-mcp'],
        scope: 'dynamic',
        env,
      },
    },
  }
}
