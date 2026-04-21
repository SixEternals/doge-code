import { randomUUID } from 'crypto'
import * as Lark from '@larksuiteoapi/node-sdk'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod/v4'
import {
  CHANNEL_PERMISSION_METHOD,
  CHANNEL_PERMISSION_REQUEST_METHOD,
  type ChannelPermissionRequestParams,
} from '../../services/mcp/channelNotification.js'
import { PERMISSION_REPLY_RE } from '../../services/mcp/channelPermissions.js'
import { jsonStringify } from '../slowOperations.js'

const CHANNEL_NOTIFICATION_METHOD = 'notifications/claude/channel'
const SEND_TOOL_NAME = 'feishu_send_message'
const FEISHU_MCP_INSTRUCTIONS =
  'When receiving an inbound channel message from source="feishu", reply to the same Feishu conversation by calling feishu_send_message exactly once using the chat_id from the channel attributes. Do not leave the reply only in the local terminal. For simple greetings, keep the reply concise.'
const SEEN_MESSAGE_TTL_MS = 10 * 60 * 1000
const RECENT_CHAT_TTL_MS = 30 * 60 * 1000
const PENDING_PERMISSION_TTL_MS = 10 * 60 * 1000
const RECOVERY_LOOKBACK_MS = 2 * 60 * 1000 // 2 minutes to cover disconnect period
const RECONNECT_POLL_INTERVAL_MS = 1000
const RECOVERY_DELAY_MS = 3000 // Wait 3s after reconnect before scanning

type FeishuInboundEvent =
  Parameters<NonNullable<Lark.EventHandles['im.message.receive_v1']>>[0]

type RecentChatState = {
  observedAt: number
}

type PendingPermissionRequest = {
  chatId: string
  createdAt: number
}

type FeishuReceiveIdType =
  | 'chat_id'
  | 'open_id'
  | 'union_id'
  | 'user_id'
  | 'email'

type FeishuSendMessageInput = {
  text?: unknown
  chat_id?: unknown
  receive_id?: unknown
  receive_id_type?: unknown
}

const SEND_TOOL: Tool = {
  name: SEND_TOOL_NAME,
  description:
    'Send a plain text message to a Feishu/Lark chat. For replying to an inbound channel message, prefer reusing the chat_id attribute from the latest <channel ...> message.',
  inputSchema: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'Plain text content to send',
      },
      chat_id: {
        type: 'string',
        description:
          'Target Feishu/Lark chat_id. Use this when replying to an inbound channel message.',
      },
      receive_id: {
        type: 'string',
        description:
          'Explicit recipient ID. Use this together with receive_id_type when you are not replying with a chat_id.',
      },
      receive_id_type: {
        type: 'string',
        enum: ['chat_id', 'open_id', 'union_id', 'user_id', 'email'],
        description:
          'Recipient ID type for receive_id. Ignored when chat_id is provided.',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
}

const ChannelPermissionRequestNotificationSchema = z.object({
  method: z.literal(CHANNEL_PERMISSION_REQUEST_METHOD),
  params: z.object({
    request_id: z.string(),
    tool_name: z.string(),
    description: z.string(),
    input_preview: z.string(),
  }),
})

function resolveDomain(value: string | undefined): Lark.Domain | undefined {
  if (!value) return undefined
  return value.toLowerCase() === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu
}

function getLoggerLevel(): Lark.LoggerLevel {
  return process.env.DOGE_FEISHU_DEBUG === '1'
    ? Lark.LoggerLevel.debug
    : Lark.LoggerLevel.warn
}

function debugLog(message: string, extra?: Record<string, unknown>): void {
  if (process.env.DOGE_FEISHU_DEBUG !== '1') return

  const suffix =
    extra && Object.keys(extra).length > 0 ? ` ${jsonStringify(extra)}` : ''
  process.stderr.write(`[feishu-mcp] ${message}${suffix}\n`)
}

function getBaseConfig(): {
  appId: string
  appSecret: string
  domain?: Lark.Domain
} {
  const appId = process.env.DOGE_FEISHU_APP_ID
  const appSecret = process.env.DOGE_FEISHU_APP_SECRET

  if (!appId || !appSecret) {
    throw new Error(
      'DOGE_FEISHU_APP_ID and DOGE_FEISHU_APP_SECRET must be set before starting the Feishu MCP server',
    )
  }

  const domain = resolveDomain(process.env.DOGE_FEISHU_DOMAIN)
  return domain ? { appId, appSecret, domain } : { appId, appSecret }
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function flattenPostContent(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (Array.isArray(node)) {
    return node.flatMap(item => flattenPostContent(item))
  }
  if (!node || typeof node !== 'object') return []

  const record = node as Record<string, unknown>
  const parts: string[] = []

  if (typeof record.text === 'string') {
    parts.push(record.text)
  }
  if (record.content !== undefined) {
    parts.push(...flattenPostContent(record.content))
  }

  return parts
}

function renderInboundContent(
  messageType: string,
  content: string,
): string {
  const parsed = safeJsonParse(content)

  if (messageType === 'text') {
    const text =
      parsed && typeof parsed === 'object' && typeof parsed.text === 'string'
        ? parsed.text
        : undefined
    return text?.trim() || '[Feishu text message]'
  }

  if (messageType === 'post') {
    const body =
      parsed && typeof parsed === 'object'
        ? (Object.values(parsed as Record<string, unknown>)[0] ?? parsed)
        : parsed
    const text = flattenPostContent(body).join(' ').replace(/\s+/g, ' ').trim()
    return text || '[Feishu rich text message]'
  }

  return `[Feishu ${messageType} message]`
}

function buildMeta(
  payload: FeishuInboundEvent,
): Record<string, string> {
  const senderIds = payload.sender?.sender_id
  const sender =
    senderIds?.open_id ??
    senderIds?.user_id ??
    senderIds?.union_id ??
    payload.sender?.sender_type ??
    'unknown'

  const meta: Record<string, string> = {
    user: sender,
    chat_id: payload.message.chat_id,
    message_id: payload.message.message_id,
    chat_type: payload.message.chat_type,
    message_type: payload.message.message_type,
  }

  if (senderIds?.open_id) meta.open_id = senderIds.open_id
  if (senderIds?.user_id) meta.user_id = senderIds.user_id
  if (senderIds?.union_id) meta.union_id = senderIds.union_id
  if (payload.message.thread_id) meta.thread_id = payload.message.thread_id
  if (payload.message.root_id) meta.root_id = payload.message.root_id
  if (payload.message.parent_id) meta.parent_id = payload.message.parent_id
  if (payload.tenant_key) meta.tenant_key = payload.tenant_key

  return meta
}

function pruneSeenMessages(seenMessages: Map<string, number>, now: number): void {
  for (const [messageId, seenAt] of seenMessages.entries()) {
    if (now - seenAt > SEEN_MESSAGE_TTL_MS) {
      seenMessages.delete(messageId)
    }
  }
}

function pruneRecentChats(recentChats: Map<string, RecentChatState>, now: number): void {
  for (const [chatId, state] of recentChats.entries()) {
    if (now - state.observedAt > RECENT_CHAT_TTL_MS) {
      recentChats.delete(chatId)
    }
  }
}

function prunePendingPermissionRequests(
  pendingRequests: Map<string, PendingPermissionRequest>,
  now: number,
): void {
  for (const [requestId, request] of pendingRequests.entries()) {
    if (now - request.createdAt > PENDING_PERMISSION_TTL_MS) {
      pendingRequests.delete(requestId)
    }
  }
}

function getMostRecentChatId(
  recentChats: Map<string, RecentChatState>,
): string | null {
  let latest: { chatId: string; observedAt: number } | null = null

  for (const [chatId, state] of recentChats.entries()) {
    if (!latest || state.observedAt > latest.observedAt) {
      latest = { chatId, observedAt: state.observedAt }
    }
  }

  return latest?.chatId ?? null
}

function formatPermissionRequestMessage(
  params: ChannelPermissionRequestParams,
): string {
  return [
    `权限请求：${params.tool_name}`,
    params.description,
    `参数：${params.input_preview}`,
    `回复 yes ${params.request_id} 允许，或回复 no ${params.request_id} 拒绝。`,
  ].join('\n')
}

async function sendPermissionRequestToFeishu(params: {
  client: Lark.Client
  recentChats: Map<string, RecentChatState>
  pendingRequests: Map<string, PendingPermissionRequest>
  request: ChannelPermissionRequestParams
}): Promise<void> {
  const { client, recentChats, pendingRequests, request } = params
  const now = Date.now()
  pruneRecentChats(recentChats, now)
  prunePendingPermissionRequests(pendingRequests, now)

  const chatId = getMostRecentChatId(recentChats)
  if (!chatId) {
    debugLog('skip permission request relay: no recent chat available', {
      request_id: request.request_id,
      tool_name: request.tool_name,
    })
    return
  }

  await sendFeishuTextMessage(client, {
    chat_id: chatId,
    text: formatPermissionRequestMessage(request),
  })

  pendingRequests.set(request.request_id.toLowerCase(), {
    chatId,
    createdAt: now,
  })

  debugLog('relayed permission request to feishu', {
    request_id: request.request_id,
    chat_id: chatId,
    tool_name: request.tool_name,
  })
}

function validateSendInput(
  input: FeishuSendMessageInput,
): {
  text: string
  receiveId: string
  receiveIdType: FeishuReceiveIdType
} {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text) {
    throw new Error('text is required')
  }

  if (typeof input.chat_id === 'string' && input.chat_id.trim()) {
    return {
      text,
      receiveId: input.chat_id.trim(),
      receiveIdType: 'chat_id',
    }
  }

  const receiveId =
    typeof input.receive_id === 'string' ? input.receive_id.trim() : ''
  if (!receiveId) {
    throw new Error('chat_id or receive_id is required')
  }

  const receiveIdType =
    typeof input.receive_id_type === 'string'
      ? input.receive_id_type.trim()
      : ''
  if (
    receiveIdType !== 'chat_id' &&
    receiveIdType !== 'open_id' &&
    receiveIdType !== 'union_id' &&
    receiveIdType !== 'user_id' &&
    receiveIdType !== 'email'
  ) {
    throw new Error(
      'receive_id_type must be one of: chat_id, open_id, union_id, user_id, email',
    )
  }

  return {
    text,
    receiveId,
    receiveIdType,
  }
}

async function sendFeishuTextMessage(
  client: Lark.Client,
  input: FeishuSendMessageInput,
): Promise<Record<string, unknown>> {
  const { text, receiveId, receiveIdType } = validateSendInput(input)

  const response = await client.im.v1.message.create({
    params: {
      receive_id_type: receiveIdType,
    },
    data: {
      receive_id: receiveId,
      msg_type: 'text',
      content: JSON.stringify({ text }),
      uuid: randomUUID(),
    },
  })

  return (response as { data?: Record<string, unknown> }).data ?? {}
}

function formatToolResult(data: unknown): string {
  return typeof data === 'string' ? data : jsonStringify(data)
}

async function forwardInboundMessage(params: {
  mcpServer: Server
  seenMessages: Map<string, number>
  recentChats: Map<string, RecentChatState>
  pendingPermissionRequests: Map<string, PendingPermissionRequest>
  messageId: string
  chatId: string
  chatType: string
  messageType: string
  contentRaw: string
  meta: Record<string, string>
  source: 'event' | 'recovery'
}): Promise<void> {
  const {
    mcpServer,
    seenMessages,
    recentChats,
    pendingPermissionRequests,
    messageId,
    chatId,
    chatType,
    messageType,
    contentRaw,
    meta,
    source,
  } = params

  const now = Date.now()
  pruneSeenMessages(seenMessages, now)
  pruneRecentChats(recentChats, now)

  if (seenMessages.has(messageId)) {
    debugLog('skip duplicate inbound message', {
      source,
      message_id: messageId,
      chat_id: chatId,
    })
    return
  }

  seenMessages.set(messageId, now)
  recentChats.set(chatId, { observedAt: now })

  const content = renderInboundContent(messageType, contentRaw)
  prunePendingPermissionRequests(pendingPermissionRequests, now)

  const permissionReplyMatch = PERMISSION_REPLY_RE.exec(content)
  if (permissionReplyMatch) {
    const behavior =
      permissionReplyMatch[1]?.toLowerCase().startsWith('y') ? 'allow' : 'deny'
    const requestId = permissionReplyMatch[2]?.toLowerCase() ?? ''
    const pendingRequest = pendingPermissionRequests.get(requestId)

    if (pendingRequest && pendingRequest.chatId === chatId) {
      pendingPermissionRequests.delete(requestId)
      debugLog('received permission reply from feishu', {
        request_id: requestId,
        behavior,
        chat_id: chatId,
        message_id: messageId,
      })
      await mcpServer.notification({
        method: CHANNEL_PERMISSION_METHOD,
        params: {
          request_id: requestId,
          behavior,
        },
      })
      return
    }
  }

  debugLog('received inbound event', {
    source,
    message_id: messageId,
    chat_id: chatId,
    chat_type: chatType,
    message_type: messageType,
    content,
  })

  try {
    await mcpServer.notification({
      method: CHANNEL_NOTIFICATION_METHOD,
      params: {
        content,
        meta,
      },
    })
    debugLog('forwarded inbound event to doge', {
      source,
      message_id: messageId,
      chat_id: chatId,
    })
  } catch (error) {
    debugLog('failed forwarding inbound event to doge', {
      source,
      message_id: messageId,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}

async function recoverRecentMessages(params: {
  client: Lark.Client
  mcpServer: Server
  seenMessages: Map<string, number>
  recentChats: Map<string, RecentChatState>
  pendingPermissionRequests: Map<string, PendingPermissionRequest>
}): Promise<void> {
  const {
    client,
    mcpServer,
    seenMessages,
    recentChats,
    pendingPermissionRequests,
  } = params
  const now = Date.now()
  pruneRecentChats(recentChats, now)

  const startTime = now - RECOVERY_LOOKBACK_MS
  const endTime = now
  
  // Feishu API expects seconds, not milliseconds
  const startTimeSec = Math.floor(startTime / 1000)
  const endTimeSec = Math.floor(endTime / 1000)

  debugLog('starting recovery scan', {
    chat_count: recentChats.size,
    lookback_ms: RECOVERY_LOOKBACK_MS,
    start_time_ms: startTime,
    end_time_ms: endTime,
    start_time_sec: startTimeSec,
    end_time_sec: endTimeSec,
  })

  for (const [chatId] of recentChats.entries()) {
    try {
      const response = await client.im.v1.message.list({
        params: {
          container_id_type: 'chat',
          container_id: chatId,
          start_time: String(startTimeSec),
          end_time: String(endTimeSec),
          sort_type: 'ByCreateTimeAsc',
          page_size: 50,
        },
      })

      const items = response.data?.items ?? []
      debugLog('recovery scan complete', {
        chat_id: chatId,
        item_count: items.length,
        has_more: response.data?.has_more ?? false,
      })

      if (items.length > 0) {
        debugLog('recovery items preview', {
          chat_id: chatId,
          first_msg: items[0]?.message_id,
          last_msg: items[items.length - 1]?.message_id,
          create_times: items.slice(0, 3).map(i => i.create_time),
        })
      }

      for (const item of items) {
        const messageId = item.message_id
        const messageType = item.msg_type
        const contentRaw = item.body?.content
        const chatType = item.chat_type ?? 'unknown'

        if (!messageId || !messageType || !contentRaw || !item.chat_id) {
          debugLog('recovery item skipped: missing fields', {
            message_id: messageId,
            has_type: !!messageType,
            has_content: !!contentRaw,
            has_chat_id: !!item.chat_id,
          })
          continue
        }
        if (item.sender?.sender_type === 'app') {
          debugLog('recovery item skipped: app message', {
            message_id: messageId,
          })
          continue
        }

        await forwardInboundMessage({
          mcpServer,
          seenMessages,
          recentChats,
          pendingPermissionRequests,
          messageId,
          chatId: item.chat_id,
          chatType,
          messageType,
          contentRaw,
          meta: {
            user: item.sender?.id ?? 'unknown',
            chat_id: item.chat_id,
            message_id: messageId,
            chat_type: chatType,
            message_type: messageType,
            open_id: item.sender?.sender_id?.open_id ?? '',
            union_id: item.sender?.sender_id?.union_id ?? '',
            tenant_key: item.sender?.tenant_key ?? '',
          },
          source: 'recovery',
        })
      }
    } catch (error) {
      debugLog('recovery scan failed', {
        chat_id: chatId,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      })
    }
  }
}

export async function runFeishuChannelMcpServer(): Promise<void> {
  const baseConfig = getBaseConfig()
  const larkClient = new Lark.Client(baseConfig)
  const wsClient = new Lark.WSClient({
    ...baseConfig,
    loggerLevel: getLoggerLevel(),
  })
  const seenMessages = new Map<string, number>()
  const recentChats = new Map<string, RecentChatState>()
  const pendingPermissionRequests = new Map<string, PendingPermissionRequest>()
  let reconnectPoll: ReturnType<typeof setInterval> | undefined
  let lastConnectTime = 0
  let hasSeenFirstConnect = false

  const mcpServer = new Server(
    {
      name: 'doge-feishu-channel',
      version: MACRO.VERSION,
    },
    {
      instructions: FEISHU_MCP_INSTRUCTIONS,
      capabilities: {
        tools: {},
        experimental: {
          'claude/channel': {},
          'claude/channel/permission': {},
        },
      },
    },
  )

  mcpServer.setRequestHandler(
    ListToolsRequestSchema,
    async (): Promise<ListToolsResult> => ({
      tools: [SEND_TOOL],
    }),
  )

  mcpServer.setRequestHandler(
    CallToolRequestSchema,
    async ({ params: { name, arguments: args } }): Promise<CallToolResult> => {
      if (name !== SEND_TOOL_NAME) {
        throw new Error(`Unknown tool: ${name}`)
      }

      try {
        const result = await sendFeishuTextMessage(
          larkClient,
          (args ?? {}) as FeishuSendMessageInput,
        )

        return {
          content: [
            {
              type: 'text',
              text: formatToolResult(result),
            },
          ],
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Failed to send message'
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: message,
            },
          ],
        }
      }
    },
  )

  mcpServer.setNotificationHandler(
    ChannelPermissionRequestNotificationSchema,
    async notification => {
      await sendPermissionRequestToFeishu({
        client: larkClient,
        recentChats,
        pendingRequests: pendingPermissionRequests,
        request: notification.params,
      })
    },
  )

  const transport = new StdioServerTransport()
  await mcpServer.connect(transport)
  debugLog('mcp stdio connected', {
    appId: baseConfig.appId,
    domain: baseConfig.domain ?? 'feishu',
  })

  const eventDispatcher = new Lark.EventDispatcher({}).register({
    'im.message.receive_v1': async data => {
      await forwardInboundMessage({
        mcpServer,
        seenMessages,
        recentChats,
        pendingPermissionRequests,
        messageId: data.message.message_id,
        chatId: data.message.chat_id,
        chatType: data.message.chat_type,
        messageType: data.message.message_type,
        contentRaw: data.message.content,
        meta: buildMeta(data),
        source: 'event',
      })
    },
  })

  wsClient.start({ eventDispatcher })
  debugLog('ws client start requested')

  reconnectPoll = setInterval(() => {
    const reconnectInfo = wsClient.getReconnectInfo()
    if (!reconnectInfo.lastConnectTime) return
    if (reconnectInfo.lastConnectTime === lastConnectTime) return

    const previousConnectTime = lastConnectTime
    lastConnectTime = reconnectInfo.lastConnectTime

    if (!hasSeenFirstConnect) {
      hasSeenFirstConnect = true
      debugLog('ws first connect observed', {
        last_connect_time: reconnectInfo.lastConnectTime,
      })
      return
    }

    debugLog('ws reconnect observed, scheduling recovery scan', {
      previous_connect_time: previousConnectTime,
      last_connect_time: reconnectInfo.lastConnectTime,
      delay_ms: RECOVERY_DELAY_MS,
    })
    
    // Delay recovery scan to let messages propagate
    setTimeout(() => {
      debugLog('executing delayed recovery scan')
      void recoverRecentMessages({
        client: larkClient,
        mcpServer,
        seenMessages,
        recentChats,
        pendingPermissionRequests,
      })
    }, RECOVERY_DELAY_MS)
  }, RECONNECT_POLL_INTERVAL_MS)

  const close = async () => {
    try {
      if (reconnectPoll) {
        clearInterval(reconnectPoll)
        reconnectPoll = undefined
      }
      wsClient.close({ force: true })
    } finally {
      await mcpServer.close()
    }
  }

  process.once('SIGINT', () => {
    void close().finally(() => process.exit(0))
  })
  process.once('SIGTERM', () => {
    void close().finally(() => process.exit(0))
  })
}
