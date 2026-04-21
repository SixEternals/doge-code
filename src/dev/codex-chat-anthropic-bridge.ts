import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

type AnthropicContentBlock = {
  type?: string
  text?: string
  name?: string
  id?: string
  input?: unknown
  content?: unknown
  tool_use_id?: string
  is_error?: boolean
}

type AnthropicMessage = {
  role: 'user' | 'assistant'
  content: string | AnthropicContentBlock[]
}

type AnthropicTool = {
  name?: string
  description?: string
  input_schema?: unknown
}

type AnthropicToolChoice = {
  type?: 'auto' | 'any' | 'none' | 'tool'
  name?: string
}

type AnthropicMessagesRequest = {
  model?: string
  system?: string | Array<{ type?: string; text?: string }>
  messages: AnthropicMessage[]
  max_tokens?: number
  temperature?: number
  top_p?: number
  stop_sequences?: string[]
  stream?: boolean
  tools?: AnthropicTool[]
  tool_choice?: AnthropicToolChoice
}

type ChatCompletionToolCall = {
  id?: string
  type?: 'function'
  function?: {
    name?: string
    arguments?: string
  }
}

type ChatCompletionMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: null | string
  tool_call_id?: string
  tool_calls?: ChatCompletionToolCall[]
}

type ChatCompletionChunk = {
  choices?: Array<{
    finish_reason?: null | string
    delta?: {
      content?: unknown
      tool_calls?: Array<{
        index?: number
        id?: string
        type?: 'function'
        function?: {
          name?: string
          arguments?: string
        }
      }>
    }
  }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
  }
}

type UpstreamModel = {
  id: string
}

type UpstreamTool = {
  type: 'function'
  function: {
    name: string
    description?: string
    parameters?: unknown
  }
}

type ToolCallState = {
  contentIndex: number
  id: string
  name: string
  argsBuffer: string
  sentArgsLength: number
  opened: boolean
}

type CodexProviderConfig = {
  base_url?: string
  wire_api?: string
  requires_openai_auth?: boolean
}

type CodexConfig = {
  model_provider?: string
  model?: string
  model_providers?: Record<string, CodexProviderConfig>
}

const PORT = Number(process.env.CODEX_BRIDGE_PORT || process.env.GH_BRIDGE_PORT || 8787)
const HOST = process.env.CODEX_BRIDGE_HOST || process.env.GH_BRIDGE_HOST || '127.0.0.1'
const CODEX_CONFIG_PATH =
  process.env.CODEX_CONFIG_PATH || join(homedir(), '.codex', 'config.toml')
const CODEX_AUTH_PATH =
  process.env.CODEX_AUTH_PATH || join(homedir(), '.codex', 'auth.json')
const CODEX_CONFIG = readCodexConfig()
const PROVIDER_NAME = process.env.CODEX_PROVIDER?.trim() || CODEX_CONFIG?.model_provider?.trim() || 'default'
const PROVIDER_CONFIG = CODEX_CONFIG?.model_providers?.[PROVIDER_NAME] || null
const CODEX_BASE_URL = (
  process.env.CODEX_BASE_URL?.trim() ||
  PROVIDER_CONFIG?.base_url?.trim() ||
  'https://api.openai.com/v1'
).replace(/\/+$/, '')
const DEFAULT_MODEL =
  process.env.CODEX_MODEL?.trim() || 'gpt-5.3-codex'
const REQUIRES_OPENAI_AUTH = resolveRequiresAuth()
const CODEX_API_KEY = readConfiguredApiKey()
const STARTUP_WARNINGS = getStartupWarnings()

if (REQUIRES_OPENAI_AUTH && !CODEX_API_KEY) {
  // biome-ignore lint/suspicious/noConsole: startup hint
  console.error(
    `[codex-bridge] Missing CODEX_API_KEY/OPENAI_API_KEY and no usable key found in ${CODEX_AUTH_PATH}. Aborting startup.`,
  )
  process.exit(1)
}

for (const warning of STARTUP_WARNINGS) {
  // biome-ignore lint/suspicious/noConsole: startup hint
  console.warn(`[codex-bridge] Warning: ${warning}`)
}

function readCodexConfig(): CodexConfig | null {
  if (!existsSync(CODEX_CONFIG_PATH)) return null

  try {
    const raw = readFileSync(CODEX_CONFIG_PATH, 'utf8')
    return Bun.TOML.parse(raw) as CodexConfig
  } catch {
    return null
  }
}

function readCodexAuthKey(): string {
  if (!existsSync(CODEX_AUTH_PATH)) return ''

  try {
    const parsed = JSON.parse(readFileSync(CODEX_AUTH_PATH, 'utf8')) as Record<
      string,
      unknown
    >
    return typeof parsed.OPENAI_API_KEY === 'string'
      ? parsed.OPENAI_API_KEY.trim()
      : ''
  } catch {
    return ''
  }
}

function readConfiguredApiKey(): string {
  const envKey =
    process.env.CODEX_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || ''

  if (envKey) return envKey
  return readCodexAuthKey()
}

function resolveRequiresAuth(): boolean {
  const override = process.env.CODEX_REQUIRE_AUTH?.trim().toLowerCase()

  if (override === '1' || override === 'true') {
    return true
  }

  if (override === '0' || override === 'false') {
    return false
  }

  return PROVIDER_CONFIG?.requires_openai_auth === true
}

function getStartupWarnings(): string[] {
  const warnings: string[] = []
  const proxyVars = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'http_proxy',
    'https_proxy',
  ].filter(name => !!process.env[name]?.trim())
  const noProxy = `${process.env.NO_PROXY || ''},${process.env.no_proxy || ''}`

  if (
    proxyVars.length > 0 &&
    !noProxy.includes('127.0.0.1') &&
    !noProxy.includes('localhost')
  ) {
    warnings.push(
      `${proxyVars.join(
        ', ',
      )} is set but NO_PROXY/no_proxy does not include 127.0.0.1,localhost`,
    )
  }

  if (PROVIDER_CONFIG?.wire_api && PROVIDER_CONFIG.wire_api !== 'responses') {
    warnings.push(
      `Configured wire_api=${PROVIDER_CONFIG.wire_api}; bridge uses chat/completions because this provider only answered correctly in streaming chat mode.`,
    )
  }

  if (!PROVIDER_CONFIG?.base_url && !process.env.CODEX_BASE_URL?.trim()) {
    warnings.push(
      `No provider base_url found in ${CODEX_CONFIG_PATH}; falling back to ${CODEX_BASE_URL}`,
    )
  }

  return warnings
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function normalizeUnknownContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(item => {
        if (typeof item === 'string') return item
        if (isRecord(item) && typeof item.text === 'string') return item.text
        return JSON.stringify(item)
      })
      .join('\n')
  }
  if (isRecord(content) && typeof content.text === 'string') {
    return content.text
  }
  return JSON.stringify(content ?? '')
}

function anthropicBlockToText(block: AnthropicContentBlock): string {
  const type = block.type ?? 'text'

  if (type === 'text') {
    return block.text ?? ''
  }

  if (type === 'thinking' || type === 'redacted_thinking') {
    return ''
  }

  if (type === 'tool_result') {
    return normalizeUnknownContent(block.content)
  }

  if (typeof block.text === 'string') {
    return block.text
  }

  return `[${type} omitted]`
}

function normalizeSystemText(
  system: AnthropicMessagesRequest['system'],
): string {
  if (!system) return ''

  if (typeof system === 'string') {
    return system.trim()
  }

  return system
    .filter(block => (block.type ?? 'text') === 'text')
    .map(block => block.text ?? '')
    .join('\n')
    .trim()
}

function normalizeSystem(
  system: AnthropicMessagesRequest['system'],
): ChatCompletionMessage[] {
  const text = normalizeSystemText(system)
  return text ? [{ role: 'system', content: text }] : []
}

function extractTextFragments(content: unknown): string[] {
  if (typeof content === 'string') return content ? [content] : []

  if (Array.isArray(content)) {
    return content.flatMap(item => extractTextFragments(item))
  }

  if (isRecord(content)) {
    if (typeof content.text === 'string') return content.text ? [content.text] : []
    if (typeof content.value === 'string') return content.value ? [content.value] : []
    if (isRecord(content.text) && typeof content.text.value === 'string') {
      return content.text.value ? [content.text.value] : []
    }
  }

  return []
}

function toAssistantMessage(
  content: AnthropicContentBlock[],
): ChatCompletionMessage | null {
  const text = content
    .filter(block => (block.type ?? 'text') === 'text')
    .map(block => block.text ?? '')
    .join('\n\n')
    .trim()

  const toolCalls = content
    .filter(block => block.type === 'tool_use' && typeof block.name === 'string')
    .map(block => ({
      id: block.id || `toolu_${crypto.randomUUID()}`,
      type: 'function' as const,
      function: {
        name: block.name!,
        arguments:
          typeof block.input === 'string'
            ? block.input
            : JSON.stringify(block.input ?? {}),
      },
    }))

  if (!text && toolCalls.length === 0) return null

  return {
    role: 'assistant',
    content: text || null,
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
  }
}

function toUserAndToolMessages(
  content: AnthropicContentBlock[],
): ChatCompletionMessage[] {
  const messages: ChatCompletionMessage[] = []
  let textParts: string[] = []

  const flushUserText = () => {
    const content = textParts.join('\n\n').trim()
    if (content) {
      messages.push({
        role: 'user',
        content,
      })
    }
    textParts = []
  }

  for (const block of content) {
    const type = block.type ?? 'text'

    if (type === 'tool_result') {
      flushUserText()
      messages.push({
        role: 'tool',
        tool_call_id: block.tool_use_id || `toolu_${crypto.randomUUID()}`,
        content: normalizeUnknownContent(block.content),
      })
      continue
    }

    const text = anthropicBlockToText(block)
    if (text) {
      textParts.push(text)
    }
  }

  flushUserText()
  return messages
}

function toChatMessages(req: AnthropicMessagesRequest): ChatCompletionMessage[] {
  const systemMessages = normalizeSystem(req.system)
  const bodyMessages = req.messages.flatMap(message => {
    if (typeof message.content === 'string') {
      return [
        {
          role: message.role,
          content: message.content,
        } satisfies ChatCompletionMessage,
      ]
    }

    if (message.role === 'assistant') {
      const assistantMessage = toAssistantMessage(message.content)
      return assistantMessage ? [assistantMessage] : []
    }

    return toUserAndToolMessages(message.content)
  })

  return [...systemMessages, ...bodyMessages]
}

function mapRequestedModel(model: string | undefined): string {
  const configured = DEFAULT_MODEL.trim()

  if (!model?.trim()) return configured

  const normalized = model.trim()

  if (normalized.startsWith('openai/')) {
    return normalized.slice('openai/'.length)
  }

  if (normalized.startsWith('github-copilot/')) {
    return normalized.slice('github-copilot/'.length)
  }

  return normalized
}

function toUpstreamTools(tools: AnthropicTool[] | undefined): UpstreamTool[] {
  if (!Array.isArray(tools)) return []

  return tools
    .filter(tool => typeof tool?.name === 'string')
    .map(tool => ({
      type: 'function',
      function: {
        name: tool.name!,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.input_schema ? { parameters: tool.input_schema } : {}),
      },
    }))
}

function toUpstreamToolChoice(
  toolChoice: AnthropicToolChoice | undefined,
  hasTools: boolean,
): 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } } | undefined {
  if (!hasTools || !toolChoice?.type) return undefined

  if (toolChoice.type === 'none') return 'none'
  if (toolChoice.type === 'auto') return 'auto'
  if (toolChoice.type === 'any') return 'required'
  if (toolChoice.type === 'tool' && toolChoice.name) {
    return {
      type: 'function',
      function: { name: toolChoice.name },
    }
  }

  return undefined
}

function buildUpstreamPayload(req: AnthropicMessagesRequest): Record<string, unknown> {
  const tools = toUpstreamTools(req.tools)
  const toolChoice = toUpstreamToolChoice(req.tool_choice, tools.length > 0)

  return {
    model: mapRequestedModel(req.model),
    messages: toChatMessages(req),
    stream: true,
    ...(typeof req.temperature === 'number'
      ? { temperature: req.temperature }
      : {}),
    ...(typeof req.max_tokens === 'number' ? { max_tokens: req.max_tokens } : {}),
    ...(typeof req.top_p === 'number' ? { top_p: req.top_p } : {}),
    ...(Array.isArray(req.stop_sequences) && req.stop_sequences.length > 0
      ? { stop: req.stop_sequences }
      : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(toolChoice ? { tool_choice: toolChoice } : {}),
  }
}

function buildUpstreamHeaders(): HeadersInit {
  return {
    'content-type': 'application/json',
    accept: 'text/event-stream, application/json',
    ...(CODEX_API_KEY
      ? { authorization: `Bearer ${CODEX_API_KEY}` }
      : {}),
  }
}

function buildAnthropicUsage(inputTokens: number, outputTokens: number) {
  return {
    cache_creation: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    inference_geo: null,
    input_tokens: inputTokens,
    iterations: null,
    output_tokens: outputTokens,
    server_tool_use: null,
    service_tier: null,
    speed: null,
  }
}

function buildAnthropicDeltaUsage(inputTokens: number, outputTokens: number) {
  return {
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    input_tokens: inputTokens,
    iterations: null,
    output_tokens: outputTokens,
    server_tool_use: null,
  }
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  })
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse(
    { error: { type: 'invalid_request_error', message } },
    status,
  )
}

function getUpstreamErrorMessage(status: number, raw: string): string {
  const parsed = safeJsonParse(raw)
  if (isRecord(parsed)) {
    const error = parsed.error
    if (isRecord(error) && typeof error.message === 'string') {
      return error.message
    }
    if (typeof parsed.detail === 'string') {
      return parsed.detail
    }
    if (typeof parsed.message === 'string') {
      return parsed.message
    }
  }

  return `Codex upstream ${status}: ${raw || 'empty response'}`
}

function mapFinishReason(
  finishReason: null | string | undefined,
  hasToolCalls: boolean,
): 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use' {
  if (hasToolCalls || finishReason === 'tool_calls') return 'tool_use'
  if (finishReason === 'length') return 'max_tokens'
  if (finishReason === 'content_filter') return 'refusal'
  return 'end_turn'
}

function parseToolArguments(raw: string | undefined): unknown {
  if (!raw || raw.trim() === '') return {}
  return safeJsonParse(raw) ?? raw
}

function toAnthropicToolBlocks(
  toolCalls: ChatCompletionToolCall[],
): AnthropicContentBlock[] {
  return toolCalls.map(toolCall => ({
    type: 'tool_use',
    id: toolCall.id || `toolu_${crypto.randomUUID()}`,
    name: toolCall.function?.name || 'unknown',
    input: parseToolArguments(toolCall.function?.arguments),
  }))
}

async function fetchModelCatalog(): Promise<Response> {
  const upstream = await fetch(`${CODEX_BASE_URL}/models`, {
    method: 'GET',
    headers: buildUpstreamHeaders(),
  })
  const raw = await upstream.text()

  if (!upstream.ok) {
    return jsonResponse(
      {
        error: {
          type: 'api_error',
          message: getUpstreamErrorMessage(upstream.status, raw),
        },
      },
      upstream.status,
    )
  }

  const parsed = safeJsonParse(raw)
  const models = isRecord(parsed) && Array.isArray(parsed.data)
    ? (parsed.data as UpstreamModel[])
    : []

  return jsonResponse({
    data: models.map(model => ({
      id: model.id,
      type: 'model',
    })),
  })
}

function createSSEHeaders(requestId: string): Record<string, string> {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'request-id': requestId,
  }
}

function writeSSE(
  controller: ReadableStreamDefaultController<string>,
  event: string,
  payload: unknown,
): void {
  controller.enqueue(`event: ${event}\n`)
  controller.enqueue(`data: ${JSON.stringify(payload)}\n\n`)
}

function writeSSEError(
  controller: ReadableStreamDefaultController<string>,
  message: string,
): void {
  writeSSE(controller, 'error', {
    type: 'error',
    error: {
      type: 'api_error',
      message,
    },
  })
}

function isClosedControllerError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    error.message.includes('Controller is already closed')
  )
}

function findSSEBoundary(buffer: string): { index: number; length: number } | null {
  const lf = buffer.indexOf('\n\n')
  const crlf = buffer.indexOf('\r\n\r\n')

  if (lf === -1 && crlf === -1) return null
  if (lf === -1) return { index: crlf, length: 4 }
  if (crlf === -1) return { index: lf, length: 2 }

  return lf < crlf ? { index: lf, length: 2 } : { index: crlf, length: 4 }
}

function parseSSEFrame(frame: string): null | string {
  const dataLines: string[] = []

  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }

  return dataLines.length > 0 ? dataLines.join('\n') : null
}

async function* iterateSSEData(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, void> {
  const decoder = new TextDecoder()
  let buffer = ''

  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })

    while (true) {
      const boundary = findSSEBoundary(buffer)
      if (!boundary) break

      const frame = buffer.slice(0, boundary.index)
      buffer = buffer.slice(boundary.index + boundary.length)
      const data = parseSSEFrame(frame)

      if (data !== null) {
        yield data
      }
    }
  }

  buffer += decoder.decode()
  if (buffer.trim()) {
    const data = parseSSEFrame(buffer)
    if (data !== null) {
      yield data
    }
  }
}

async function* iterateSSEDataFromNode(
  readable: NodeJS.ReadableStream,
): AsyncGenerator<string, void, void> {
  const decoder = new TextDecoder()
  let buffer = ''

  for await (const chunk of readable as AsyncIterable<Buffer | Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true })

    while (true) {
      const boundary = findSSEBoundary(buffer)
      if (!boundary) break

      const frame = buffer.slice(0, boundary.index)
      buffer = buffer.slice(boundary.index + boundary.length)
      const data = parseSSEFrame(frame)

      if (data !== null) {
        yield data
      }
    }
  }

  buffer += decoder.decode()
  if (buffer.trim()) {
    const data = parseSSEFrame(buffer)
    if (data !== null) {
      yield data
    }
  }
}

function ensureMessageStart(
  controller: ReadableStreamDefaultController<string>,
  state: {
    started: boolean
    requestId: string
    model: string
    inputTokens: number
  },
): void {
  if (state.started) return

  state.started = true
  writeSSE(controller, 'message_start', {
    type: 'message_start',
    message: {
      id: state.requestId,
      type: 'message',
      role: 'assistant',
      model: state.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      container: null,
      context_management: null,
      usage: buildAnthropicUsage(state.inputTokens, 0),
    },
  })
}

async function openUpstreamStream(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  return fetch(`${CODEX_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: buildUpstreamHeaders(),
    body: JSON.stringify(buildUpstreamPayload(body)),
  })
}

type CurlUpstreamStream = {
  requestId: string
  data: AsyncGenerator<string, void, void>
  getErrorOutput: () => string
  waitForExit: () => Promise<number>
}

function openUpstreamCurlStream(
  body: AnthropicMessagesRequest,
): CurlUpstreamStream {
  const payload = JSON.stringify(buildUpstreamPayload(body))
  const args = [
    '--noproxy',
    '*',
    '--silent',
    '--show-error',
    '--no-buffer',
    '--http1.1',
    '-X',
    'POST',
    `${CODEX_BASE_URL}/chat/completions`,
    '-H',
    'content-type: application/json',
    '-H',
    'accept: text/event-stream, application/json',
  ]

  if (CODEX_API_KEY) {
    args.push('-H', `authorization: Bearer ${CODEX_API_KEY}`)
  }

  args.push('--data-binary', '@-')

  const child = spawn('curl', args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NO_PROXY: `${process.env.NO_PROXY ? `${process.env.NO_PROXY},` : ''}127.0.0.1,localhost,::1`,
      no_proxy: `${process.env.no_proxy ? `${process.env.no_proxy},` : ''}127.0.0.1,localhost,::1`,
    },
  })

  child.stdin.end(payload)

  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    stderr += chunk
  })

  return {
    requestId: `msg_${crypto.randomUUID()}`,
    data: iterateSSEDataFromNode(child.stdout),
    getErrorOutput: () => stderr.trim(),
    waitForExit: () =>
      new Promise<number>(resolve => {
        child.on('close', code => resolve(code ?? 1))
      }),
  }
}

async function handleNonStreamingMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const upstream = openUpstreamCurlStream(body)

  let inputTokens = 0
  let outputTokens = 0
  let text = ''
  let finishReason: null | string = null
  const toolCalls = new Map<number, ChatCompletionToolCall>()

  for await (const data of upstream.data) {
    if (data === '[DONE]') break

    const chunk = safeJsonParse(data) as ChatCompletionChunk | null
    if (!chunk) continue

    inputTokens = chunk.usage?.prompt_tokens ?? inputTokens
    outputTokens = chunk.usage?.completion_tokens ?? outputTokens

    const choice = chunk.choices?.[0]
    const delta = choice?.delta

    text += extractTextFragments(delta?.content).join('')

    for (const toolDelta of delta?.tool_calls || []) {
      const streamIndex = toolDelta.index ?? toolCalls.size
      const existing = toolCalls.get(streamIndex) || {
        id: toolDelta.id,
        type: 'function' as const,
        function: {
          name: toolDelta.function?.name,
          arguments: '',
        },
      }

      if (toolDelta.id) existing.id = toolDelta.id
      if (toolDelta.function?.name) {
        existing.function = {
          ...existing.function,
          name: toolDelta.function.name,
        }
      }
      if (toolDelta.function?.arguments) {
        existing.function = {
          ...existing.function,
          arguments:
            (existing.function?.arguments || '') + toolDelta.function.arguments,
        }
      }

      toolCalls.set(streamIndex, existing)
    }

    if (choice?.finish_reason) {
      finishReason = choice.finish_reason
    }
  }

  const exitCode = await upstream.waitForExit()
  if (exitCode !== 0) {
    return jsonResponse(
      {
        error: {
          type: 'api_error',
          message:
            upstream.getErrorOutput() ||
            `curl exited with code ${exitCode} while contacting Codex upstream`,
        },
      },
      502,
    )
  }

  const requestId = upstream.requestId
  const content = [
    ...(text ? [{ type: 'text', text }] : []),
    ...toAnthropicToolBlocks([...toolCalls.values()]),
  ] as AnthropicContentBlock[]

  return jsonResponse(
    {
      id: requestId,
      type: 'message',
      role: 'assistant',
      model: mapRequestedModel(body.model),
      content,
      stop_reason: mapFinishReason(finishReason, toolCalls.size > 0),
      stop_sequence: null,
      container: null,
      context_management: null,
      usage: buildAnthropicUsage(inputTokens, outputTokens),
    },
    200,
    {
      'request-id': requestId,
    },
  )
}

async function handleStreamingMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const upstream = openUpstreamCurlStream(body)
  const requestId = upstream.requestId
  const model = mapRequestedModel(body.model)

  const stream = new ReadableStream<string>({
    async start(controller) {
      let inputTokens = 0
      let outputTokens = 0
      let stopReason: 'end_turn' | 'max_tokens' | 'refusal' | 'tool_use' =
        'end_turn'
      const messageState = {
        started: false,
        requestId,
        model,
        inputTokens,
      }
      const nextIndexRef = { value: 0 }
      let textIndex: number | null = null
      const toolCalls = new Map<number, ToolCallState>()
      let closed = false

      const safeClose = () => {
        if (closed) return
        closed = true
        try {
          controller.close()
        } catch (error) {
          if (!isClosedControllerError(error)) {
            throw error
          }
        }
      }

      const safeError = (message: string) => {
        if (closed) return
        try {
          writeSSEError(controller, message)
        } catch (error) {
          if (isClosedControllerError(error)) {
            closed = true
            return
          }
          throw error
        }
      }

      try {
        ensureMessageStart(controller, messageState)

        for await (const data of upstream.data) {
          if (data === '[DONE]') break

          const chunk = safeJsonParse(data) as ChatCompletionChunk | null
          if (!chunk) continue

          inputTokens = chunk.usage?.prompt_tokens ?? inputTokens
          outputTokens = chunk.usage?.completion_tokens ?? outputTokens
          messageState.inputTokens = inputTokens

          const choice = chunk.choices?.[0]
          const delta = choice?.delta

          for (const text of extractTextFragments(delta?.content)) {
            ensureMessageStart(controller, messageState)
            if (textIndex === null) {
              textIndex = nextIndexRef.value++
              writeSSE(controller, 'content_block_start', {
                type: 'content_block_start',
                index: textIndex,
                content_block: {
                  type: 'text',
                  text: '',
                  citations: null,
                },
              })
            }
            writeSSE(controller, 'content_block_delta', {
              type: 'content_block_delta',
              index: textIndex,
              delta: {
                type: 'text_delta',
                text,
              },
            })
          }

          for (const toolDelta of delta?.tool_calls || []) {
            const streamIndex = toolDelta.index ?? toolCalls.size
            const existing = toolCalls.get(streamIndex) || {
              contentIndex: nextIndexRef.value++,
              id: toolDelta.id || `toolu_${crypto.randomUUID()}`,
              name: toolDelta.function?.name || '',
              argsBuffer: '',
              sentArgsLength: 0,
              opened: false,
            }

            if (toolDelta.id) existing.id = toolDelta.id
            if (toolDelta.function?.name) existing.name = toolDelta.function.name
            if (toolDelta.function?.arguments) {
              existing.argsBuffer += toolDelta.function.arguments
            }

            if (!existing.opened && existing.name) {
              writeSSE(controller, 'content_block_start', {
                type: 'content_block_start',
                index: existing.contentIndex,
                content_block: {
                  type: 'tool_use',
                  id: existing.id,
                  name: existing.name,
                  input: {},
                },
              })
              existing.opened = true
            }

            const unsent = existing.argsBuffer.slice(existing.sentArgsLength)
            if (existing.opened && unsent) {
              writeSSE(controller, 'content_block_delta', {
                type: 'content_block_delta',
                index: existing.contentIndex,
                delta: {
                  type: 'input_json_delta',
                  partial_json: unsent,
                },
              })
              existing.sentArgsLength = existing.argsBuffer.length
            }

            toolCalls.set(streamIndex, existing)
          }

          if (choice?.finish_reason) {
            stopReason = mapFinishReason(choice.finish_reason, toolCalls.size > 0)
          }
        }

        const exitCode = await upstream.waitForExit()
        if (exitCode !== 0) {
          safeError(
            upstream.getErrorOutput() ||
              `curl exited with code ${exitCode} while contacting Codex upstream`,
          )
          return
        }

        if (textIndex !== null) {
          writeSSE(controller, 'content_block_stop', {
            type: 'content_block_stop',
            index: textIndex,
          })
        }

        for (const toolState of toolCalls.values()) {
          if (!toolState.opened) {
            writeSSE(controller, 'content_block_start', {
              type: 'content_block_start',
              index: toolState.contentIndex,
              content_block: {
                type: 'tool_use',
                id: toolState.id,
                name: toolState.name || 'unknown',
                input: {},
              },
            })
          }
          writeSSE(controller, 'content_block_stop', {
            type: 'content_block_stop',
            index: toolState.contentIndex,
          })
        }

        writeSSE(controller, 'message_delta', {
          type: 'message_delta',
          delta: {
            stop_reason: stopReason,
            stop_sequence: null,
            container: null,
          },
          usage: buildAnthropicDeltaUsage(inputTokens, outputTokens),
          context_management: null,
        })
        writeSSE(controller, 'message_stop', {
          type: 'message_stop',
        })
      } catch (error) {
        safeError(
          error instanceof Error ? error.message : 'Unknown upstream stream error',
        )
      } finally {
        safeClose()
      }
    },
  })

  return new Response(stream, {
    status: 200,
    headers: createSSEHeaders(requestId),
  })
}

async function handleMessages(req: Request): Promise<Response> {
  let body: AnthropicMessagesRequest

  try {
    body = (await req.json()) as AnthropicMessagesRequest
  } catch {
    return errorResponse('Invalid JSON body')
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return errorResponse('`messages` is required and must be a non-empty array')
  }

  return body.stream
    ? handleStreamingMessages(body)
    : handleNonStreamingMessages(body)
}

const server = Bun.serve({
  hostname: HOST,
  port: PORT,
  idleTimeout: 120,
  fetch: async request => {
    const url = new URL(request.url)

    try {
      if (request.method === 'GET' && url.pathname === '/healthz') {
        return jsonResponse({
          ok: true,
          provider: PROVIDER_NAME,
          upstream: CODEX_BASE_URL,
          defaultModel: DEFAULT_MODEL,
          streaming: true,
          toolCalls: true,
          requiresAuth: REQUIRES_OPENAI_AUTH,
          configPath: CODEX_CONFIG_PATH,
          authPath: CODEX_AUTH_PATH,
          warnings: STARTUP_WARNINGS,
        })
      }

      if (request.method === 'GET' && url.pathname === '/v1/models') {
        return fetchModelCatalog()
      }

      if (request.method === 'POST' && url.pathname === '/v1/messages') {
        return handleMessages(request)
      }

      return errorResponse('Not Found', 404)
    } catch (error) {
      return jsonResponse(
        {
          error: {
            type: 'api_error',
            message:
              error instanceof Error ? error.message : 'Unexpected bridge error',
          },
        },
        502,
      )
    }
  },
})

// biome-ignore lint/suspicious/noConsole: startup log
console.log(
  `[codex-bridge] Listening on http://${HOST}:${PORT} -> ${CODEX_BASE_URL}/chat/completions (provider=${PROVIDER_NAME}, defaultModel=${DEFAULT_MODEL})`,
)

process.on('SIGINT', () => {
  server.stop()
  process.exit(0)
})
