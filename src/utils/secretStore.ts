/**
 * 密钥存储封装：优先系统密钥链（OS Keychain），回退本地加密。
 *
 * 设计目标（v1.0 密钥链改造）：
 * - 敏感明文（API Key）只存在于系统密钥链（Windows Credential Manager /
 *   macOS Keychain / Linux Secret Service），不再与「加密主密钥」一起落在
 *   localStorage，避免本地攻击者一次性取走全部凭据。
 * - 密钥链不可用（非 Tauri 浏览器环境、Linux 无桌面密钥服务）时，
 *   自动回退到 crypto.ts 的本地加密方案，功能不中断。
 * - 旧数据（本地加密 / 明文）首次加载时自动迁移到密钥链。
 */
import { invoke } from '@tauri-apps/api/core'
import { createLogger } from './logger'
import { encrypt, resolveStoredSecret } from './crypto'
import type { PersistedSecret, ResolvedSecret, SecretGateway, SecretKind } from '../application/settings/secretGateway'

const log = createLogger('SecretStore')


let _keychainOk: boolean | null = null

/** 探测密钥链是否可用（调用一次 get，条目不存在返回 null 也算可用） */
async function keychainAvailable(): Promise<boolean> {
  if (_keychainOk !== null) return _keychainOk
  try {
    await invoke<string | null>('secure_store_get', { key: '__probe__' })
    _keychainOk = true
  } catch (e) {
    log.warn("secret_store.keychain_available.warn", `系统密钥链不可用，回退本地加密存储: ${(e as Error)?.message || String(e)}`, e)
    _keychainOk = false
  }
  return _keychainOk
}

/** 写入密钥链；不可用或写入失败返回 false */
async function keychainSet(kind: SecretKind, value: string): Promise<boolean> {
  if (!(await keychainAvailable())) return false
  try {
    await invoke('secure_store_set', { key: kind, value })
    return true
  } catch (e) {
    log.error("secret_store.write_failed", "写入密钥链失败，回退本地存储", e, { kind })
    _keychainOk = false // 写入失败视为不可用，避免每次重试
    return false
  }
}

/** 密钥链读取结果：区分「条目确实不存在」与「读取失败（瞬时/不可用）」 */
type KeychainGetResult =
  | { status: 'ok'; value: string }
  | { status: 'missing' }   // 条目确实不存在
  | { status: 'error' }     // 读取失败 / 密钥链不可用

/** 从密钥链读取；区分「条目缺失」与「读取失败」，供调用方决定是否破坏性清理配置 */
async function keychainGet(kind: SecretKind): Promise<KeychainGetResult> {
  if (!(await keychainAvailable())) return { status: 'error' }
  try {
    const v = await invoke<string | null>('secure_store_get', { key: kind })
    return v ? { status: 'ok', value: v } : { status: 'missing' }
  } catch (e) {
    log.error("secret_store.read_failed", "读取密钥链失败", e, { kind })
    return { status: 'error' }
  }
}

/** 删除密钥链条目（清除配置时调用，尽力而为） */
async function keychainDelete(kind: SecretKind): Promise<void> {
  if (!(await keychainAvailable())) return
  try {
    await invoke('secure_store_delete', { key: kind })
  } catch { /* 忽略：条目可能本就不存在 */ }
}

/** 供应用层配置仓库使用的密钥网关实现。 */
export const secretStoreGateway: SecretGateway = {
  persist: persistSecret,
  resolve: resolveSecret,
  delete: keychainDelete,
}

/**
 * 保存密钥：优先密钥链。
 * @returns storage='keychain' 时 value 为空串（明文只存密钥链，配置里不留）；
 *          storage='local' 时 value 为本地加密密文。
 */
async function persistSecret(
  kind: SecretKind,
  plaintext: string,
  existingCiphertext?: string,
): Promise<PersistedSecret> {
  if (await keychainSet(kind, plaintext)) {
    return { value: '', storage: 'keychain' }
  }
  return { value: existingCiphertext ?? await encrypt(plaintext), storage: 'local' }
}

/**
 * 读取密钥（供各配置加载器使用）。
 *
 * - keyStorage==='keychain'：从密钥链取明文；取不到视为凭据丢失（返回 null）。
 * - 本地密文或旧明文需要迁移时交由配置仓储安排写入。
 */
async function resolveSecret(
  kind: SecretKind,
  stored: string,
  storageMarker: 'keychain' | undefined,
  looksPlaintext: (k: string) => boolean,
): Promise<ResolvedSecret> {
  if (storageMarker === 'keychain') {
    const r = await keychainGet(kind)
    if (r.status === 'ok') return { key: r.value }
    if (r.status === 'error') {
      // 瞬时读取失败：保留 keyStorage 标记，返回 readError 让调用方不清除配置
      return { key: null, readError: true }
    }
    // 条目确实不存在
    log.error("secret_store.resolve_secret.error", `密钥链中找不到 ${kind}（可能被清理或换机），需要重新配置`, new Error(`密钥链中找不到 ${kind}（可能被清理或换机），需要重新配置`), { kind: kind })
    return { key: null }
  }

  const r = await resolveStoredSecret(stored, looksPlaintext)
  if (r.key === null) return { key: null }

  if (r.needsResave) return { key: r.key, migration: 'local-format' }
  return { key: r.key, migration: await keychainAvailable() ? 'prefer-keychain' : undefined }
}
