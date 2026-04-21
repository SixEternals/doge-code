import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

type BridgeBackend = 'copilot-cli' | 'github-models'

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

type GitHubModel = {
  id: string
}

type GitHubToolCall = {
  id?: string
  type?: 'function'
  function?: {
    name?: string
    arguments?: string
  }
}

type GitHubChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'developer'
  content?: null | string
  tool_calls?: GitHubToolCall[]
}

type GitHubChatChoice = {
  finish_reason?: null | string
  message?: {
    content?: unknown
    tool_calls?: GitHubToolCall[]
  }
}

type GitHubChatCompletion = {
  choices?: GitHubChatChoice[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
  }
}

type GitHubStreamingChunk = {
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

type GitHubTool = {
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

type CopilotConfig = {
  model?: string
  last_logged_in_user?: {
    host?: string
    login?: string
  }
  copilot_tokens?: Record<string, string>
}

type CopilotToolRequest = {
  toolCallId?: string
  name?: string
  arguments?: unknown
}

type CopilotEvent = {
  type?: string
  data?: {
    content?: string
    deltaContent?: string
    outputTokens?: number
    toolRequests?: CopilotToolRequest[]
  }
  usage?: {
    premiumRequests?: number
  }
  exitCode?: number
}

const PORT = Number(process.env.GH_BRIDGE_PORT || 8787)
const HOST = process.env.GH_BRIDGE_HOST || '127.0.0.1'
const GITHUB_MODELS_BASE_URL =
  process.env.GITHUB_MODELS_BASE_URL || 'https://models.github.ai'
const COPILOT_CONFIG_PATH = join(homedir(), '.copilot', 'config.json')

const GITHUB_TOKEN = readConfiguredToken()
const COPILOT_CONFIG = readCopilotConfig()
const STARTUP_WARNINGS = getStartupWarnings()
const BACKEND = resolveBackend()

if (BACKEND === 'github-models') {
  if (!GITHUB_TOKEN) {
    // biome-ignore lint/suspicious/noConsole: bridge startup hint
    console.error(
      '[gh-bridge] Missing GITHUB_TOKEN (or GH_TOKEN). Aborting startup.',
    )
    process.exit(1)
  }

  const suspiciousTokenReason = getSuspiciousTokenReason(GITHUB_TOKEN)
  if (suspiciousTokenReason) {
    // biome-ignore lint/suspicious/noConsole: bridge startup hint
    console.error(`[gh-bridge] ${suspiciousTokenReason}`)
    process.exit(1)
  }
} else if (!isCopilotCliAvailable()) {
  // biome-ignore lint/suspicious/noConsole: bridge startup hint
  console.error('[gh-bridge] Copilot CLI is not available. Aborting startup.')
  process.exit(1)
}

for (const warning of STARTUP_WARNINGS) {
  // biome-ignore lint/suspicious/noConsole: bridge startup hint
  console.warn(`[gh-bridge] Warning: ${warning}`)
}

function readConfiguredToken(): string {
  return (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
}

function readCopilotConfig(): CopilotConfig | null {
  if (!existsSync(COPILOT_CONFIG_PATH)) return null

  try {
    return JSON.parse(readFileSync(COPILOT_CONFIG_PATH, 'utf8')) as CopilotConfig
  } catch {
    return null
  }
}

function isCopilotCliAvailable(): boolean {
  const result = spawnSync('copilot', ['--version'], {
    stdio: 'ignore',
  })
  return result.status === 0
}

function hasCopilotLogin(): boolean {
  return !!(
    COPILOT_CONFIG?.last_logged_in_user?.login &&
    COPILOT_CONFIG?.copilot_tokens &&
    Object.keys(COPILOT_CONFIG.copilot_tokens).length > 0
  )
}

function resolveBackend(): BridgeBackend {
  const forced = process.env.GH_BRIDGE_BACKEND?.trim()
  if (forced === 'github-models' || forced === 'copilot-cli') {
    return forced
  }

  if (GITHUB_TOKEN && !getSuspiciousTokenReason(GITHUB_TOKEN)) {
    return 'github-models'
  }

  if (isCopilotCliAvailable() && hasCopilotLogin()) {
    return 'copilot-cli'
  }

  return 'github-models'
}

function getSuspiciousTokenReason(token: string): null | string {
  const lowered = token.toLowerCase()

  if (token.includes('\n') || token.includes('\r')) {
    return 'GITHUB_TOKEN looks malformed because it contains line breaks.'
  }

  if (
    lowered.includes('unknown command') ||
    lowered.includes('gh auth') ||
    lowered.includes('not logged into') ||
    lowered.includes('slow_down') ||
    lowered.startsWith('error:')
  ) {
    return `GITHUB_TOKEN looks like command output, not a PAT: ${JSON.stringify(
      token,
    )}`
  }

  if (/\s/.test(token)) {
    return `GITHUB_TOKEN contains whitespace and is very likely invalid: ${JSON.stringify(
      token,
    )}`
  }

  return null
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

function anthropicBlockToText(block: AnthropicContentBlock): string {
  const type = block.type ?? 'text'

  if (type === 'text') {
    return block.text ?? ''
  }

  if (type === 'tool_use') {
    const input =
      typeof block.input === 'string'
        ? block.input
        : JSON.stringify(block.input ?? {}, null, 0)
    return `[tool_use:${block.name || 'unknown'}] ${input}`
  }

  if (type === 'tool_result') {
    return `[tool_result:${block.tool_use_id || 'unknown'}${
      block.is_error ? ':error' : ''
    }] ${normalizeUnknownContent(block.content)}`
  }

  if (type === 'thinking' || type === 'redacted_thinking') {
    return ''
  }

  if (typeof block.text === 'string') {
    return block.text
  }

  return `[${type} omitted]`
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

function readTextContent(content: AnthropicMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .map(anthropicBlockToText)
    .filter(Boolean)
    .join('\n\n')
    .trim()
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
): GitHubChatMessage[] {
  const text = normalizeSystemText(system)
  return text ? [{ role: 'system', content: text }] : []
}

function toGitHubMessages(req: AnthropicMessagesRequest): GitHubChatMessage[] {
  const systemMessages = normalizeSystem(req.system)
  const bodyMessages = req.messages.map(message => ({
    role: message.role,
    content: readTextContent(message.content),
  }))

  return [...systemMessages, ...bodyMessages]
}

function buildCopilotPrompt(req: AnthropicMessagesRequest): string {
  const system = normalizeSystemText(req.system)
  const transcript = req.messages
    .map(message => {
      const content = readTextContent(message.content)
      return `${message.role.toUpperCase()}:\n${content}`
    })
    .join('\n\n')

  return [
    system ? `SYSTEM:\n${system}` : '',
    transcript ? `CONVERSATION:\n${transcript}` : '',
    'Answer the latest user request directly.',
    'Prefer plain text and do not use tools unless absolutely necessary.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function mapCopilotModel(model: string | undefined): string {
  const configured = (
    process.env.COPILOT_MODEL?.trim() ||
    COPILOT_CONFIG?.model?.trim() ||
    'gpt-5.3-codex'
  ).trim()

  if (!model) return configured

  const normalized = model.trim()
  if (!normalized) return configured

  const directMap: Record<string, string> = {
    'openai/gpt-5': 'gpt-5.3-codex',
    'openai/gpt-5-mini': 'gpt-5-mini',
    'openai/gpt-4.1': 'gpt-4.1',
    'openai/gpt-4.1-mini': 'gpt-4.1',
  }

  if (directMap[normalized]) return directMap[normalized]
  if (normalized.startsWith('github-copilot/')) {
    return normalized.slice('github-copilot/'.length)
  }
  if (normalized.startsWith('openai/')) {
    return normalized.slice('openai/'.length)
  }

  return normalized
}

function toGitHubTools(tools: AnthropicTool[] | undefined): GitHubTool[] {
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

function toGitHubToolChoice(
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

function buildGitHubPayload(
  req: AnthropicMessagesRequest,
  stream: boolean,
): Record<string, unknown> {
  const tools = toGitHubTools(req.tools)
  const toolChoice = toGitHubToolChoice(req.tool_choice, tools.length > 0)

  return {
    model: req.model || process.env.GITHUB_MODEL?.trim() || 'openai/gpt-5',
    messages: toGitHubMessages(req),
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
    stream,
  }
}

function buildUpstreamHeaders(stream: boolean): HeadersInit {
  return {
    'content-type': 'application/json',
    accept: stream
      ? 'text/event-stream, application/json'
      : 'application/vnd.github+json',
    authorization: `Bearer ${GITHUB_TOKEN}`,
    'x-github-api-version': '2022-11-28',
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
    if (typeof parsed.message === 'string') {
      return parsed.message
    }
  }

  return `GitHub Models upstream ${status}: ${raw || 'empty response'}`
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

function extractTextFromGitHubContent(content: unknown): string {
  if (typeof content === 'string') return content

  if (Array.isArray(content)) {
    return content
      .map(item => {
        if (typeof item === 'string') return item
        if (isRecord(item)) {
          if (typeof item.text === 'string') return item.text
          if (isRecord(item.text) && typeof item.text.value === 'string') {
            return item.text.value
          }
          if (typeof item.value === 'string') return item.value
        }
        return ''
      })
      .join('')
  }

  if (isRecord(content)) {
    if (typeof content.text === 'string') return content.text
    if (isRecord(content.text) && typeof content.text.value === 'string') {
      return content.text.value
    }
  }

  return ''
}

function toAnthropicToolBlocksFromGitHub(
  toolCalls: GitHubToolCall[] | undefined,
): AnthropicContentBlock[] {
  if (!Array.isArray(toolCalls)) return []

  return toolCalls.map(toolCall => ({
    type: 'tool_use',
    id: toolCall.id || `toolu_${crypto.randomUUID()}`,
    name: toolCall.function?.name || 'unknown',
    input: parseToolArguments(toolCall.function?.arguments),
  }))
}

function toAnthropicToolBlocksFromCopilot(
  toolRequests: CopilotToolRequest[] | undefined,
): AnthropicContentBlock[] {
  if (!Array.isArray(toolRequests)) return []

  return toolRequests.map(request => ({
    type: 'tool_use',
    id: request.toolCallId || `toolu_${crypto.randomUUID()}`,
    name: request.name || 'unknown',
    input: request.arguments ?? {},
  }))
}

async function fetchModelCatalog(): Promise<Response> {
  const upstream = await fetch(`${GITHUB_MODELS_BASE_URL}/catalog/models`, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${GITHUB_TOKEN}`,
      'x-github-api-version': '2022-11-28',
    },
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
  const models = Array.isArray(parsed) ? (parsed as GitHubModel[]) : []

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

async function* iterateLines(
  readable: NodeJS.ReadableStream,
): AsyncGenerator<string, void, void> {
  const decoder = new TextDecoder()
  let buffer = ''

  for await (const chunk of readable as AsyncIterable<Buffer | Uint8Array>) {
    buffer += decoder.decode(chunk)

    while (true) {
      const idx = buffer.indexOf('\n')
      if (idx === -1) break
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line) yield line
    }
  }

  const finalLine = buffer.trim()
  if (finalLine) {
    yield finalLine
  }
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

function emitToolBlocks(
  controller: ReadableStreamDefaultController<string>,
  toolBlocks: AnthropicContentBlock[],
  nextIndexRef: { value: number },
): void {
  for (const block of toolBlocks) {
    const index = nextIndexRef.value++
    writeSSE(controller, 'content_block_start', {
      type: 'content_block_start',
      index,
      content_block: {
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: {},
      },
    })
    writeSSE(controller, 'content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: {
        type: 'input_json_delta',
        partial_json: JSON.stringify(block.input ?? {}),
      },
    })
    writeSSE(controller, 'content_block_stop', {
      type: 'content_block_stop',
      index,
    })
  }
}

function buildCopilotArgs(
  req: AnthropicMessagesRequest,
  stream: boolean,
): string[] {
  return [
    '--model',
    mapCopilotModel(req.model),
    '-p',
    buildCopilotPrompt(req),
    '--disable-builtin-mcps',
    '--no-custom-instructions',
    '--output-format',
    'json',
    '--stream',
    stream ? 'on' : 'off',
  ]
}

async function handleNonStreamingGitHubMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const githubPayload = buildGitHubPayload(body, false)
  const upstream = await fetch(
    `${GITHUB_MODELS_BASE_URL}/inference/chat/completions`,
    {
      method: 'POST',
      headers: buildUpstreamHeaders(false),
      body: JSON.stringify(githubPayload),
    },
  )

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

  const parsed = safeJsonParse(raw) as GitHubChatCompletion | null
  if (!parsed) {
    return errorResponse('Upstream returned non-JSON response', 502)
  }

  const choice = parsed.choices?.[0]
  const text = extractTextFromGitHubContent(choice?.message?.content)
  const toolBlocks = toAnthropicToolBlocksFromGitHub(choice?.message?.tool_calls)
  const content = [
    ...(text ? [{ type: 'text', text }] : []),
    ...toolBlocks,
  ] as AnthropicContentBlock[]
  const stopReason = mapFinishReason(
    choice?.finish_reason,
    toolBlocks.length > 0,
  )
  const requestId =
    upstream.headers.get('request-id') || `msg_${crypto.randomUUID()}`

  return jsonResponse(
    {
      id: requestId,
      type: 'message',
      role: 'assistant',
      model: body.model || process.env.GITHUB_MODEL?.trim() || 'openai/gpt-5',
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      container: null,
      context_management: null,
      usage: buildAnthropicUsage(
        parsed.usage?.prompt_tokens ?? 0,
        parsed.usage?.completion_tokens ?? 0,
      ),
    },
    200,
    {
      'request-id': requestId,
    },
  )
}

async function handleStreamingGitHubMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const githubPayload = buildGitHubPayload(body, true)
  const upstream = await fetch(
    `${GITHUB_MODELS_BASE_URL}/inference/chat/completions`,
    {
      method: 'POST',
      headers: buildUpstreamHeaders(true),
      body: JSON.stringify(githubPayload),
    },
  )

  if (!upstream.ok) {
    const raw = await upstream.text()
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

  if (!upstream.body) {
    return errorResponse('Upstream stream returned no response body', 502)
  }

  const requestId =
    upstream.headers.get('request-id') || `msg_${crypto.randomUUID()}`
  const model = body.model || process.env.GITHUB_MODEL?.trim() || 'openai/gpt-5'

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

      try {
        ensureMessageStart(controller, messageState)

        for await (const data of iterateSSEData(upstream.body)) {
          if (data === '[DONE]') break

          const chunk = safeJsonParse(data) as GitHubStreamingChunk | null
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
        controller.close()
      } catch (error) {
        writeSSEError(
          controller,
          error instanceof Error ? error.message : 'Unknown upstream stream error',
        )
        controller.close()
      }
    },
  })

  return new Response(stream, {
    status: 200,
    headers: createSSEHeaders(requestId),
  })
}

async function handleNonStreamingCopilotMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const requestId = `msg_${crypto.randomUUID()}`
  const args = buildCopilotArgs(body, false)
  const child = spawn('copilot', args, {
    env: {
      ...process.env,
      NO_COLOR: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let finalMessage: CopilotEvent['data'] | null = null
  let stderr = ''

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', chunk => {
    stderr += chunk
  })

  for await (const line of iterateLines(child.stdout)) {
    const event = safeJsonParse(line) as CopilotEvent | null
    if (!event?.type) continue
    if (event.type === 'assistant.message') {
      finalMessage = event.data || null
    }
  }

  const exitCode = await new Promise<number>(resolve => {
    child.on('close', code => resolve(code ?? 1))
  })

  if (exitCode !== 0) {
    return jsonResponse(
      {
        error: {
          type: 'api_error',
          message: stderr.trim() || `Copilot CLI exited with code ${exitCode}`,
        },
      },
      502,
    )
  }

  if (!finalMessage) {
    return errorResponse('Copilot CLI produced no assistant.message event', 502)
  }

  const text = finalMessage.content?.trim() || ''
  const toolBlocks = toAnthropicToolBlocksFromCopilot(finalMessage.toolRequests)
  const content = [
    ...(text ? [{ type: 'text', text }] : []),
    ...toolBlocks,
  ] as AnthropicContentBlock[]
  const model = mapCopilotModel(body.model)

  return jsonResponse(
    {
      id: requestId,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: toolBlocks.length > 0 ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      container: null,
      context_management: null,
      usage: buildAnthropicUsage(0, finalMessage.outputTokens ?? 0),
    },
    200,
    {
      'request-id': requestId,
    },
  )
}

async function handleStreamingCopilotMessages(
  body: AnthropicMessagesRequest,
): Promise<Response> {
  const requestId = `msg_${crypto.randomUUID()}`
  const model = mapCopilotModel(body.model)
  const args = buildCopilotArgs(body, true)

  const stream = new ReadableStream<string>({
    start(controller) {
      const child = spawn('copilot', args, {
        env: {
          ...process.env,
          NO_COLOR: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stderr = ''
      let textIndex: number | null = null
      let sawDelta = false
      let sawFinalMessage = false
      let outputTokens = 0
      let closed = false
      const nextIndexRef = { value: 0 }
      const messageState = {
        started: false,
        requestId,
        model,
        inputTokens: 0,
      }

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

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => {
        stderr += chunk
      })

      ;(async () => {
        try {
          ensureMessageStart(controller, messageState)

          for await (const line of iterateLines(child.stdout)) {
            const event = safeJsonParse(line) as CopilotEvent | null
            if (!event?.type) continue

            if (
              event.type === 'assistant.message_delta' &&
              typeof event.data?.deltaContent === 'string'
            ) {
              sawDelta = true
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
                  text: event.data.deltaContent,
                },
              })
            }

            if (event.type === 'assistant.message' && event.data) {
              sawFinalMessage = true
              outputTokens = event.data.outputTokens ?? outputTokens

              if (!sawDelta && event.data.content?.trim()) {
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
                    text: event.data.content,
                  },
                })
              }

              if (textIndex !== null) {
                writeSSE(controller, 'content_block_stop', {
                  type: 'content_block_stop',
                  index: textIndex,
                })
                textIndex = null
              }

              emitToolBlocks(
                controller,
                toAnthropicToolBlocksFromCopilot(event.data.toolRequests),
                nextIndexRef,
              )

              writeSSE(controller, 'message_delta', {
                type: 'message_delta',
                delta: {
                  stop_reason:
                    (event.data.toolRequests?.length || 0) > 0
                      ? 'tool_use'
                      : 'end_turn',
                  stop_sequence: null,
                  container: null,
                },
                usage: buildAnthropicDeltaUsage(0, outputTokens),
                context_management: null,
              })
              writeSSE(controller, 'message_stop', {
                type: 'message_stop',
              })
            }
          }

          const exitCode = await new Promise<number>(resolve => {
            child.on('close', code => resolve(code ?? 1))
          })

          if (exitCode !== 0) {
            safeError(stderr.trim() || `Copilot CLI exited with code ${exitCode}`)
          } else if (!sawFinalMessage) {
            safeError('Copilot CLI produced no assistant.message event')
          }
        } catch (error) {
          safeError(
            error instanceof Error
              ? error.message
              : 'Unknown Copilot CLI stream error',
          )
        } finally {
          safeClose()
        }
      })()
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

  if (BACKEND === 'copilot-cli') {
    return body.stream
      ? handleStreamingCopilotMessages(body)
      : handleNonStreamingCopilotMessages(body)
  }

  return body.stream
    ? handleStreamingGitHubMessages(body)
    : handleNonStreamingGitHubMessages(body)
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
          backend: BACKEND,
          upstream:
            BACKEND === 'github-models'
              ? GITHUB_MODELS_BASE_URL
              : 'copilot-cli',
          defaultModel:
            BACKEND === 'github-models'
              ? process.env.GITHUB_MODEL?.trim() || 'openai/gpt-5'
              : mapCopilotModel(undefined),
          streaming: true,
          toolCalls: true,
          copilotLogin: COPILOT_CONFIG?.last_logged_in_user?.login,
          warnings: STARTUP_WARNINGS,
        })
      }

      if (request.method === 'GET' && url.pathname === '/v1/models') {
        if (BACKEND === 'github-models') {
          return fetchModelCatalog()
        }

        return jsonResponse({
          data: [
            { id: 'gpt-5.3-codex', type: 'model' },
            { id: 'gpt-5-mini', type: 'model' },
            { id: 'gpt-4.1', type: 'model' },
            { id: 'claude-sonnet-4.6', type: 'model' },
          ],
        })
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
  `[gh-bridge] Listening on http://${HOST}:${PORT} backend=${BACKEND} -> ${
    BACKEND === 'github-models'
      ? `${GITHUB_MODELS_BASE_URL}/inference/chat/completions`
      : 'copilot-cli'
  }`,
)

process.on('SIGINT', () => {
  server.stop()
  process.exit(0)
})
