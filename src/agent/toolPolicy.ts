/**
 * 用户级工具策略设置。各 Tool.policy 仍负责声明静态能力、批准与检查点。
 */
import {
  STORAGE_AUTO_EXEC_FILES,
  STORAGE_COMMAND_ENABLED,
  STORAGE_SCREEN_CAPTURE_ENABLED,
} from '../constants'
import { localSettingsStore } from '../infrastructure/settings/localSettingsStore'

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
  localSettingsStore.write(settingKeys[setting], enabled ? '1' : '0')
}
