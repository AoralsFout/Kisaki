import { beforeEach, expect, it, vi } from 'vitest'
import { STORAGE_REDUCED_MOTION as theme, STORAGE_DISPLAY_LANGUAGE as introduced, STORAGE_UI_LANGUAGE as layout } from '../../constants'
import { captureBackupPreferences } from './backupPreferences'
import { settleBackupStartup } from './backupStartup'

const { invoke, loadSavedSessionDocument } = vi.hoisted(() => ({ invoke: vi.fn(), loadSavedSessionDocument: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../tauriEnvironment', () => ({ isTauriWebView: () => true }))
vi.mock('../session/tauriSessionRepository', () => ({ loadSavedSessionDocument }))

beforeEach(() => {
  localStorage.clear()
  vi.resetAllMocks()
  loadSavedSessionDocument.mockResolvedValue(null)
})

it('启动完成偏好导入后才确认提交，并忽略凭据索引', async () => {
  invoke.mockResolvedValueOnce({
    state: 'apply', settings: { [theme]: 'new', 'kisaki-keychain-entry:ignored': '1', 'deskpet-auto-exec-files': '1', 'deskpet-screen-capture-enabled': '1' },
  }).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ state: 'ready' })

  await expect(settleBackupStartup()).resolves.toBe('ready')
  expect(localStorage.getItem(theme)).toBe('new')
  expect(localStorage.getItem('kisaki-keychain-entry:ignored')).toBeNull()
  expect(localStorage.getItem('deskpet-auto-exec-files')).toBeNull()
  expect(localStorage.getItem('deskpet-screen-capture-enabled')).toBeNull()
  expect(invoke).toHaveBeenLastCalledWith('finish_backup_startup', { preferencesApplied: true })
})

it('偏好写到一半失败时回滚已改键并保留原有偏好', async () => {
  const values = new Map([[theme, '12345678']])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      const length = [...values].reduce((size, [current, text]) => size + (current === key ? 0 : text.length), value.length)
      if (length > 10) throw new Error('存储配额不足')
      values.set(key, value)
    },
    removeItem(key: string) { values.delete(key) },
  })
  invoke.mockResolvedValueOnce({
    state: 'apply', settings: { [theme]: '1', [introduced]: '12345678', [layout]: '12' },
  }).mockResolvedValueOnce(undefined).mockResolvedValueOnce({
    state: 'restore', settings: { [theme]: '12345678' }, imported: { [theme]: '1', [introduced]: '12345678', [layout]: '12' },
  }).mockResolvedValueOnce({ state: 'ready' })

  try {
    await expect(settleBackupStartup()).resolves.toBe('restored')
    expect(localStorage.getItem(theme)).toBe('12345678')
    expect(localStorage.getItem(introduced)).toBeNull()
    expect(invoke.mock.calls).toEqual([
      ['backup_startup'],
      ['record_backup_preferences', { previousSettingsJson: JSON.stringify({ [theme]: '12345678' }) }],
      ['finish_backup_startup', { preferencesApplied: false }],
      ['finish_backup_startup', { preferencesApplied: true }],
    ])
  } finally {
    vi.unstubAllGlobals()
  }
})

it('原生已完成但应答丢失时查询最终状态，不发回滚确认', async () => {
  invoke.mockResolvedValueOnce({ state: 'apply', settings: { [theme]: 'new' } })
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('IPC 应答中断'))
    .mockResolvedValueOnce({ state: 'ready' })

  await expect(settleBackupStartup()).resolves.toBe('ready')

  expect(localStorage.getItem(theme)).toBe('new')
  expect(invoke.mock.calls).toEqual([
    ['backup_startup'],
    ['record_backup_preferences', { previousSettingsJson: '{}' }],
    ['finish_backup_startup', { preferencesApplied: true }],
    ['backup_startup'],
  ])
})

it('会话验证失败时未写入偏好，也不覆盖暂存后的偏好改动', async () => {
  localStorage.setItem(theme, 'updated after staging')
  loadSavedSessionDocument.mockRejectedValueOnce(new Error('会话格式损坏'))
  invoke.mockResolvedValueOnce({ state: 'apply', settings: { [theme]: 'imported' } })
    .mockResolvedValueOnce({ state: 'restore', settings: null, imported: { [theme]: 'imported' } })
    .mockResolvedValueOnce({ state: 'ready' })

  await expect(settleBackupStartup()).resolves.toBe('restored')
  expect(localStorage.getItem(theme)).toBe('updated after staging')
  expect(invoke.mock.calls).toEqual([
    ['backup_startup'],
    ['finish_backup_startup', { preferencesApplied: false }],
    ['finish_backup_startup', { preferencesApplied: true }],
  ])
})

it('导出只采集显式支持的现行偏好', () => {
  localStorage.setItem(theme, '1')
  localStorage.setItem('deskpet-window-state-main', '{"x":0}')
  localStorage.setItem('deskpet-ai-config', '凭据配置')
  localStorage.setItem('deskpet-sessions', '旧会话')
  localStorage.setItem('deskpet-sensitive-diagnostics', '1')
  localStorage.setItem('unknown', '其他数据')

  expect(captureBackupPreferences()).toEqual({ [theme]: '1', 'deskpet-window-state-main': '{"x":0}' })
})
