import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isToolSettingEnabled, setToolSettingEnabled } from '../toolPolicy'
import { STORAGE_AUTO_EXEC_FILES, STORAGE_COMMAND_ENABLED, STORAGE_SCREEN_CAPTURE_ENABLED } from '../../constants'
import {
  appendFileTool,
  deleteFileTool,
  deleteLinesTool,
  insertLinesTool,
  readFileTool,
  replaceLinesTool,
  writeFileTool,
} from '../tools/files'
import { runProcessTool, runShellTool } from '../tools/command'
import { captureScreenTool } from '../tools/screenshot'

describe('tool policy descriptors', () => {
  it('declares file approval and checkpoint beside every mutating handler', () => {
    const mutations = [
      writeFileTool, appendFileTool, deleteFileTool,
      replaceLinesTool, insertLinesTool, deleteLinesTool,
    ]
    for (const tool of mutations) {
      expect(tool.policy).toEqual({
        requiresWorkspace: true,
        approval: 'file-session',
        checkpointArgument: 'path',
      })
    }
    expect(readFileTool.policy).toEqual({ requiresWorkspace: true })
  })

  it('declares command and screen approvals without name-based classification', () => {
    expect(runProcessTool.policy).toEqual({ requiresWorkspace: true, approval: 'command' })
    expect(runShellTool.policy).toEqual({ requiresWorkspace: true, approval: 'command' })
    expect(captureScreenTool.policy).toEqual({ approval: 'screen-capture' })
  })
})

describe('tool policy settings', () => {
  beforeEach(() => localStorage.clear())

  it('读取用户设置异常时保持关闭', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('存储不可用')
    })
    try {
      expect(isToolSettingEnabled('autoExecFiles')).toBe(false)
      expect(isToolSettingEnabled('command')).toBe(false)
      expect(isToolSettingEnabled('screenCapture')).toBe(false)
    } finally {
      read.mockRestore()
    }
  })

  it.each([
    ['autoExecFiles', STORAGE_AUTO_EXEC_FILES],
    ['command', STORAGE_COMMAND_ENABLED],
    ['screenCapture', STORAGE_SCREEN_CAPTURE_ENABLED],
  ] as const)('%s 保持既有存储键，默认关闭且只承认值 1', (setting, storageKey) => {
    expect(isToolSettingEnabled(setting)).toBe(false)
    localStorage.setItem(storageKey, 'true')
    expect(isToolSettingEnabled(setting)).toBe(false)
    localStorage.setItem(storageKey, '1')
    expect(isToolSettingEnabled(setting)).toBe(true)

    setToolSettingEnabled(setting, false)
    expect(localStorage.getItem(storageKey)).toBe('0')
    setToolSettingEnabled(setting, true)
    expect(localStorage.getItem(storageKey)).toBe('1')
    expect(localStorage.length).toBe(1)
  })
})
