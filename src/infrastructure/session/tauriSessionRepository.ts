import { invoke } from '@tauri-apps/api/core'
import type { SessionRepository } from '../../application/session/sessionRepository'
import type { SessionDocument } from '../../domain/conversation/events'
import { SessionCollection } from '../../domain/conversation/sessionCollection'

/** 读取并校验一次已保存的会话文档。设置窗口只消费这个读入口。 */
export async function loadSavedSessionDocument(): Promise<SessionDocument | null> {
  const raw = await invoke<string | null>('sessions_v2_load')
  if (raw === null) return null
  return SessionCollection.restore(JSON.parse(raw)).snapshot()
}

/** 主窗口负责持久化 v2 会话。 */
export class TauriSessionRepository implements SessionRepository {
  load = loadSavedSessionDocument

  async save(document: SessionDocument): Promise<void> {
    const validated = SessionCollection.restore(document).snapshot()
    await invoke('sessions_v2_save', { data: JSON.stringify(validated) })
  }
}
