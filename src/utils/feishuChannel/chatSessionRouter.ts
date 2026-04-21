import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { getProjectRoot } from '../../bootstrap/state.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'

type FeishuChatSessionBinding = {
  sessionId: string
  createdAt: string
  updatedAt: string
}

type FeishuChatSessionStore = {
  version: 1
  projects: Record<
    string,
    {
      chats: Record<string, FeishuChatSessionBinding>
    }
  >
}

const STORE_PATH = join(
  getClaudeConfigHomeDir(),
  'feishu',
  'chat-session-router.json',
)

let storeCache: FeishuChatSessionStore | null = null

function createEmptyStore(): FeishuChatSessionStore {
  return {
    version: 1,
    projects: {},
  }
}

async function loadStore(): Promise<FeishuChatSessionStore> {
  if (storeCache) {
    return storeCache
  }

  try {
    const raw = await readFile(STORE_PATH, 'utf8')
    const parsed = JSON.parse(raw) as Partial<FeishuChatSessionStore>
    storeCache =
      parsed.version === 1 && parsed.projects
        ? {
            version: 1,
            projects: parsed.projects,
          }
        : createEmptyStore()
  } catch (error) {
    storeCache = createEmptyStore()
  }

  return storeCache
}

async function saveStore(store: FeishuChatSessionStore): Promise<void> {
  await mkdir(dirname(STORE_PATH), { recursive: true, mode: 0o700 })
  await writeFile(STORE_PATH, JSON.stringify(store, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  })
}

function getProjectChatBindings(
  store: FeishuChatSessionStore,
): Record<string, FeishuChatSessionBinding> {
  const projectRoot = getProjectRoot()
  const projectEntry =
    store.projects[projectRoot] ??
    (store.projects[projectRoot] = {
      chats: {},
    })
  return projectEntry.chats
}

export async function getFeishuChatSessionBinding(
  chatId: string,
): Promise<FeishuChatSessionBinding | null> {
  const store = await loadStore()
  return getProjectChatBindings(store)[chatId] ?? null
}

export async function setFeishuChatSessionBinding(
  chatId: string,
  sessionId: string,
): Promise<FeishuChatSessionBinding> {
  const store = await loadStore()
  const chats = getProjectChatBindings(store)
  const now = new Date().toISOString()
  const current = chats[chatId]
  const binding: FeishuChatSessionBinding = {
    sessionId,
    createdAt: current?.createdAt ?? now,
    updatedAt: now,
  }
  chats[chatId] = binding
  await saveStore(store)
  return binding
}
