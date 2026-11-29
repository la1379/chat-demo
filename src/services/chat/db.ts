import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {
  MEMORY_HISTORY_LIMIT,
  toSessionSummary,
  type MemoryFact,
  type Session,
  type SessionSummary,
} from './types.js'

/** IndexedDB 存储结构版本；新增或调整存储、索引时递增。 */
const DB_VERSION = 13

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }

interface ChatDB extends DBSchema {
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  /** 当前使用的文件原件 */
  files: { key: string; value: StoredFile }
  /**
   * 历史导入的暂存：导入过程中会话与原件只写入这两个存储，`sessions` / `files` 保持不变；
   * 全部校验通过后在一个事务中替换正式数据并清空暂存，失败时只清空暂存。
   */
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
  /** 跨会话记忆：按 key 唯一，同主题覆盖靠 key 索引找已有那条 */
  memories: { key: string; value: MemoryFact; indexes: { key: string } }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      // 初始化当前格式需要的存储与索引，不迁移旧消息。
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
      // 记忆不随「删除全部对话」清空：它是她明确要求记住的东西，删会话不等于忘掉事实。
      const memories = db.objectStoreNames.contains('memories')
        ? tx.objectStore('memories')
        : db.createObjectStore('memories', { keyPath: 'id' })
      if (!memories.indexNames.contains('key')) {
        memories.createIndex('key', 'key')
      }
      // 13 版给记忆加了 history（被覆盖的旧值）。这里不逐条迁移：
      // 旧记录读出时按「没有 history」处理，第一次被覆盖时自然补上。
      // 理由是没有 history 和 history=[] 语义完全一样，逐条改写反而多一次风险。
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 删除会话，仅清理已无会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            await tx.objectStore('files').delete(id)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

const putFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  if (!files.length) {
    return
  }
  const tx = (await getDB()).transaction(store, 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles('files', files)

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('files', id))?.blob

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(['sessionsStaging', 'filesStaging'], 'readwrite')
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.done,
  ])
}

export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  if (!sessions.length) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([...sessions.map((session) => tx.store.add(session)), tx.done])
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

/** 回填 MIME，保留归档中的 isImage 标识。 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  if (sessionIds.size === 0) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const id of sessionIds) {
          const session = await tx.store.get(id)
          if (!session) {
            continue
          }
          let changed = false
          for (const message of session.messages) {
            if (message.role !== 'user') {
              continue
            }
            for (const file of message.files) {
              const type = types.get(file.id) ?? ''
              if (file.mimeType !== type) {
                file.mimeType = type
                changed = true
              }
            }
          }
          if (changed) {
            await tx.store.put(session)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/**
 * 导入完成后用暂存替换正式数据：同一事务中替换会话、摘要和原件，并清空暂存。
 * 逐条游标复制，同一时间只读取一条记录；事务失败时整体回滚，正式数据不变。
 */
export const commitStaging = async (): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'files', 'sessionsStaging', 'filesStaging'],
    'readwrite'
  )
  const move = async (from: 'sessionsStaging' | 'filesStaging', to: 'sessions' | 'files') => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        await target.put(cursor.value)
        if (to === 'sessions') {
          const summary = storedSummary(cursor.value as Session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      // 同步抛出的错误不会让事务自动回滚，需显式中止，避免只提交清空和部分移入。
      abortTransaction(tx)
      throw error
    }
  }
  await Promise.all([move('sessionsStaging', 'sessions'), move('filesStaging', 'files'), tx.done])
  // 直接返回本次提交的列表，调用方无需在替换成功后再发起可能失败的读取。
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}

/**
 * 按更新时间倒序；判断提示词与面板都按这个顺序展示。
 *
 * 12 版写进去的记录没有 history 字段，这里统一补成空数组：
 * 语义上「没有历史」和「历史为空」是一回事，在读取侧归一化，
 * 面板与提示词就不用到处判 undefined。
 */
export const loadMemories = async (): Promise<MemoryFact[]> =>
  (await (await getDB()).getAll('memories'))
    .map((fact) => ({ ...fact, history: fact.history ?? [] }))
    .sort((a, b) => b.updatedAt - a.updatedAt)

/** 旧值推进 history 并截断到上限；新值放最前面，所以面板上「上一条」就是 history[0] */
const pushHistory = (record: MemoryFact, value: string, updatedAt: number): MemoryFact => ({
  ...record,
  history: [{ value, updatedAt }, ...(record.history ?? [])].slice(0, MEMORY_HISTORY_LIMIT),
})

/**
 * 写入一条记忆，同 key 覆盖。
 *
 * 读和写在同一个事务里：两个会话几乎同时提炼出同一主题时，
 * 分开做会各写一条，留下面板上两份互相矛盾的「配色偏好」。
 *
 * 覆盖前把当前值推进 history —— 覆盖不该是不可逆的：她换了个说法之后
 * 想回到原来那条，得有条路走。旧版记录没有 history 字段，这里按空数组接。
 */
export const saveMemory = async (fact: MemoryFact): Promise<MemoryFact> => {
  const tx = (await getDB()).transaction('memories', 'readwrite')
  const store = tx.objectStore('memories')
  await Promise.all([
    (async () => {
      try {
        const existing = (await store.index('key').get(fact.key)) as MemoryFact | undefined
        const record = existing
          ? { ...pushHistory(existing, existing.value, existing.updatedAt), ...fact, id: existing.id }
          : fact
        await store.put(record)
        fact = record
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  return fact
}

/**
 * 把 history[0] 恢复成当前值。
 *
 * 走和覆盖同一条路：当前值推进 history，所以「恢复」本身也能被再恢复，
 * 形成一条可以来回的反悔链，而不是单向的撤销。
 */
export const restoreMemoryValue = async (id: string): Promise<MemoryFact | undefined> => {
  const tx = (await getDB()).transaction('memories', 'readwrite')
  const store = tx.objectStore('memories')
  let result: MemoryFact | undefined
  await Promise.all([
    (async () => {
      try {
        const existing = (await store.get(id)) as MemoryFact | undefined
        const previous = existing?.history?.[0]
        if (!existing || !previous) {
          result = existing
          return
        }
        result = {
          ...pushHistory(existing, existing.value, existing.updatedAt),
          value: previous.value,
          updatedAt: Date.now(),
        }
        await store.put(result)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
  return result
}

export const deleteMemory = async (id: string): Promise<void> => {
  const tx = (await getDB()).transaction('memories', 'readwrite')
  await Promise.all([tx.store.delete(id), tx.done])
}

/** 一次清空全部记忆；返回清掉的条数，界面要显示「清掉了几条」 */
export const clearMemories = async (): Promise<number> => {
  const tx = (await getDB()).transaction('memories', 'readwrite')
  const count = await tx.store.count()
  await Promise.all([tx.store.clear(), tx.done])
  return count
}
