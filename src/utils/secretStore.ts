import { invoke } from '@tauri-apps/api/core'
import type { SecretGateway, SecretKind } from '../application/settings/secretGateway'
import { createLogger } from './logger'

const log = createLogger('SecretStore')
const trackingPrefix = 'kisaki-keychain-entry:'
const originalKeys: readonly SecretKind[] = ['ai_api_key', 'cosyvoice_api_key', 'search_api_key']

export function isCredentialTrackingKey(key: string): boolean {
  return key.startsWith(trackingPrefix)
}

/** 只有用户显式清除全部数据时，才删除旧条目和所有已追踪条目。 */
export async function clearCredentialEntries(): Promise<void> {
  const keys = new Set<string>(originalKeys)
  for (let index = 0; index < localStorage.length; index++) {
    const setting = localStorage.key(index)
    if (setting && isCredentialTrackingKey(setting)) keys.add(setting.slice(trackingPrefix.length))
  }
  for (const reference of keys) await deleteEntry(reference)
}

async function deleteEntry(reference: string): Promise<void> {
  try {
    await invoke('secure_store_delete', { key: reference })
    localStorage.removeItem(trackingPrefix + reference)
  } catch {
    log.warn('secret_store.delete_failed', '无法删除密钥链条目，保留清理记录')
    throw new Error('无法删除密钥链条目。请检查系统密钥服务后重试。')
  }
}

/** 只有系统密钥链持有持久化的凭据。 */
export const secretStoreGateway: SecretGateway = {
  async write(reference, key) {
    // 先追踪引用，进程在提交配置前退出时仍能通过显式清除找到它。
    localStorage.setItem(trackingPrefix + reference, '1')
    try {
      await invoke('secure_store_set', { key: reference, value: key })
    } catch {
      throw new Error('无法写入系统密钥链。请检查密钥服务后重试。')
    }
  },
  async read(reference) {
    try {
      return await invoke<string | null>('secure_store_get', { key: reference })
    } catch {
      throw new Error('无法读取系统密钥链。请检查密钥服务后重试。')
    }
  },
  delete: deleteEntry,
}
