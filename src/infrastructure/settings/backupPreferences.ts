import {
  STORAGE_CHARACTER_CANVAS_TOP,
  STORAGE_CHARACTER_OPACITY,
  STORAGE_CHARACTER_OPACITY_WHEEL_ENABLED,
  STORAGE_DISPLAY_LANGUAGE,
  STORAGE_GPTSOVITS_CONFIG,
  STORAGE_LOG_RETENTION_DAYS,
  STORAGE_ONBOARDING_DISMISSED,
  STORAGE_ONBOARDING_DONE,
  STORAGE_PASSTHROUGH_ENABLED,
  STORAGE_REDUCED_MOTION,
  STORAGE_TTS_ENABLED,
  STORAGE_TTS_PROVIDER,
  STORAGE_UI_LANGUAGE,
  WINDOW_STATE_STORAGE_KEYS,
} from '../../constants'

export type BackupPreferences = Record<string, string>

// 只有现行且适合备份的偏好可从文件读写，凭据、权限、敏感诊断和会话数据各有存储入口。
const backupKeys = new Set<string>([
  STORAGE_CHARACTER_CANVAS_TOP,
  STORAGE_CHARACTER_OPACITY,
  STORAGE_CHARACTER_OPACITY_WHEEL_ENABLED,
  STORAGE_DISPLAY_LANGUAGE,
  STORAGE_GPTSOVITS_CONFIG,
  STORAGE_LOG_RETENTION_DAYS,
  STORAGE_ONBOARDING_DISMISSED,
  STORAGE_ONBOARDING_DONE,
  STORAGE_PASSTHROUGH_ENABLED,
  STORAGE_REDUCED_MOTION,
  STORAGE_TTS_ENABLED,
  STORAGE_TTS_PROVIDER,
  STORAGE_UI_LANGUAGE,
  ...Object.values(WINDOW_STATE_STORAGE_KEYS),
])

export function captureBackupPreferences(keys: Iterable<string> = backupKeys): BackupPreferences {
  const values: Array<[string, string]> = []
  for (const key of keys) {
    if (!backupKeys.has(key)) continue
    const value = localStorage.getItem(key)
    if (value !== null) values.push([key, value])
  }
  return Object.fromEntries(values)
}

export function applyBackupPreferences(preferences: BackupPreferences): void {
  for (const [key, value] of Object.entries(preferences)) {
    if (backupKeys.has(key)) localStorage.setItem(key, value)
  }
}

/** 只回滚导入会写入的设置，连同导入才出现的键。 */
export function restoreBackupPreferences(previous: BackupPreferences, imported: BackupPreferences): void {
  const keys = Object.keys(imported).filter(key => backupKeys.has(key))
  // 先释放已写键占用的空间，再恢复较大的原有值。
  for (const key of keys) localStorage.removeItem(key)
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(previous, key)) localStorage.setItem(key, previous[key])
  }
}
