import { describe, expect, it, vi } from 'vitest'
import { clearCredentialEntries, secretStoreGateway } from '../secretStore'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

describe('系统密钥链适配器', () => {
  it('读写与删除传递同一个版本化条目', async () => {
    invoke.mockReset()
    await secretStoreGateway.write('ai_api_key:a', 'test-key')
    invoke.mockResolvedValueOnce('test-key')
    await expect(secretStoreGateway.read('ai_api_key:a')).resolves.toBe('test-key')
    await secretStoreGateway.delete('ai_api_key:a')
    expect(invoke.mock.calls).toEqual([
      ['secure_store_set', { key: 'ai_api_key:a', value: 'test-key' }],
      ['secure_store_get', { key: 'ai_api_key:a' }],
      ['secure_store_delete', { key: 'ai_api_key:a' }],
    ])
  })

  it('显式全清清理历史条目和所有被追踪的版本，失败保留重试记录', async () => {
    invoke.mockReset()
    localStorage.clear()
    await secretStoreGateway.write('ai_api_key:staged', 'test-key')
    invoke.mockImplementation(async (command, args) => {
      if (command === 'secure_store_delete' && args.key === 'ai_api_key:staged') throw new Error('不可删除')
    })
    await expect(clearCredentialEntries()).rejects.toThrow('无法删除')
    expect(localStorage.getItem('kisaki-keychain-entry:ai_api_key:staged')).toBe('1')
    invoke.mockResolvedValue(undefined)
    await clearCredentialEntries()
    expect(invoke).toHaveBeenCalledWith('secure_store_delete', { key: 'ai_api_key' })
    expect(localStorage.getItem('kisaki-keychain-entry:ai_api_key:staged')).toBeNull()
  })

  it('写入不可用时明确报告密钥链错误', async () => {
    invoke.mockRejectedValueOnce(new Error('无 Keychain'))
    await expect(secretStoreGateway.write('ai_api_key:b', 'test-key')).rejects.toThrow('无法写入系统密钥链')
  })
})
