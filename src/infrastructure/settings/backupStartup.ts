import { invoke } from '@tauri-apps/api/core'
import { isTauriWebView } from '../tauriEnvironment'
import { loadSavedSessionDocument } from '../session/tauriSessionRepository'
import { applyBackupPreferences, captureBackupPreferences, restoreBackupPreferences, type BackupPreferences } from './backupPreferences'

type BackupAction =
  | { state: 'ready' | 'wait' }
  | { state: 'apply'; settings: BackupPreferences }
  | { state: 'restore'; settings: BackupPreferences | null; imported: BackupPreferences }
  | { state: 'blocked'; error: string }

/** 先完成备份事务，再启动会话及设置界面。 */
export async function settleBackupStartup(): Promise<'ready' | 'restored'> {
  if (!isTauriWebView()) return 'ready'

  let action = await invoke<BackupAction>('backup_startup')
  while (action.state === 'wait') {
    await new Promise(resolve => setTimeout(resolve, 100))
    action = await invoke<BackupAction>('backup_startup')
  }
  if (action.state === 'blocked') throw new Error(action.error)
  if (action.state === 'apply') {
    try {
      await loadSavedSessionDocument()
      await invoke('record_backup_preferences', {
        previousSettingsJson: JSON.stringify(captureBackupPreferences(Object.keys(action.settings))),
      })
      applyBackupPreferences(action.settings)
    } catch {
      action = await invoke<BackupAction>('finish_backup_startup', { preferencesApplied: false })
    }
    if (action.state === 'apply') {
      await acknowledgePreferences()
      return 'ready'
    }
  }
  if (action.state === 'blocked') throw new Error(action.error)
  if (action.state === 'restore') {
    try {
      if (action.settings) restoreBackupPreferences(action.settings, action.imported)
    } catch (error) {
      await invoke('finish_backup_startup', { preferencesApplied: false }).catch(() => {})
      throw error
    }
    await acknowledgePreferences()
    return 'restored'
  }
  return 'ready'
}

async function acknowledgePreferences(): Promise<void> {
  let action: BackupAction
  try {
    action = await invoke<BackupAction>('finish_backup_startup', { preferencesApplied: true })
  } catch {
    // 原生可能已提交，只是应答未送达。查询最终状态，不把应答错误当作写入失败。
    action = await invoke<BackupAction>('backup_startup')
  }
  if (action.state === 'ready') return
  if (action.state === 'blocked') throw new Error(action.error)
  throw new Error('无法确认备份提交，请重新启动以恢复数据。')
}
