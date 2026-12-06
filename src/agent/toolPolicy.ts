/**
 * 用户级工具策略设置。各 Tool.policy 仍负责声明静态能力、批准与检查点。
 */
import {
  EXPERIMENTAL_COMMAND_AVAILABLE,
  STORAGE_AUTO_EXEC_FILES,
  STORAGE_COMMAND_ENABLED,
  STORAGE_SCREEN_CAPTURE_ENABLED,
} from '../constants'
import { localSettingsStore } from '../infrastructure/settings/localSettingsStore'
import { publishSettingsChange } from '../application/settings/settingsChangeStream'
import type { ApprovalKind } from '../domain/tools/ports'

const settingKeys = {
  autoExecFiles: STORAGE_AUTO_EXEC_FILES,
  command: STORAGE_COMMAND_ENABLED,
  screenCapture: STORAGE_SCREEN_CAPTURE_ENABLED,
} as const

type ToolSetting = keyof typeof settingKeys

/** 未设置或读取异常时关闭。调用方在每次判定时读取当前值。 */
export function isToolSettingEnabled(setting: ToolSetting): boolean {
  return localSettingsStore.read(settingKeys[setting]) === '1'
}

export function setToolSettingEnabled(setting: ToolSetting, enabled: boolean): void {
  const key = settingKeys[setting]
  localSettingsStore.write(key, enabled ? '1' : '0')
  publishSettingsChange([key])
}

/** 只有命令和截屏具有可撤销的全局使用权限。 */
export function isToolApprovalAvailable(kind?: ApprovalKind | 'file-session'): boolean {
  if (kind === 'command') return EXPERIMENTAL_COMMAND_AVAILABLE && isToolSettingEnabled('command')
  if (kind === 'screen-capture') return isToolSettingEnabled('screenCapture')
  return true
}
