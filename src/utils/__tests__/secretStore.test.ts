/**
 * 密钥存储封装单元测试
 *
 * 覆盖：密钥链可用（写入/读取）、密钥链不可用回退本地加密、
 * 旧数据迁移判定、密钥链条目丢失判定。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}))

beforeEach(() => {
  // 清模块缓存，重置密钥链可用性探测状态
  vi.resetModules()
  localStorage.clear()
  invokeMock.mockReset()
  // 默认：密钥链可用（探测返回 null 也算可用）但条目为空
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd === 'secure_store_get') return Promise.resolve(null)
    return Promise.resolve()
  })
})

async function loadSecretStore() {
  return await import('../secretStore')
}

describe('persistSecret', () => {
  it('密钥链可用时写入密钥链，配置里不留明文', async () => {
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.persist('ai_api_key', 'sk-secret-123')

    expect(r).toEqual({ value: '', storage: 'keychain' })
    expect(invokeMock).toHaveBeenCalledWith('secure_store_set', {
      key: 'ai_api_key',
      value: 'sk-secret-123',
    })
  })

  it('密钥链不可用时回退本地加密', async () => {
    invokeMock.mockRejectedValue(new Error('no keyring'))
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.persist('cosyvoice_api_key', 'sk-cv-456')

    expect(r.storage).toBe('local')
    expect(r.value).not.toBe('sk-cv-456')
    expect(invokeMock).not.toHaveBeenCalledWith('secure_store_set', {
      key: 'cosyvoice_api_key',
      value: 'sk-cv-456',
    })
  })
})

describe('resolveSecret', () => {
  it('keyStorage=keychain 时从密钥链读明文', async () => {
    invokeMock.mockImplementation((cmd: string, args: { key?: string }) => {
      if (cmd === 'secure_store_get' && args.key === 'ai_api_key') {
        return Promise.resolve('sk-from-keychain')
      }
      return Promise.resolve(null)
    })
    const mod = await loadSecretStore()

    const r = await mod.secretStoreGateway.resolve(
      'ai_api_key',
      '',
      'keychain',
      (k) => k.startsWith('sk-'),
    )
    expect(r.key).toBe('sk-from-keychain')
    expect(r.migration).toBeUndefined()
  })

  it('keychain 标记但条目丢失 → key=null（提示重新配置）', async () => {
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.resolve('ai_api_key', '', 'keychain', (k) => k.startsWith('sk-'))
    expect(r.key).toBeNull()
  })

  it('keychain 标记但读取失败（瞬时）→ readError=true（调用方不应清除配置）', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'secure_store_get') return Promise.reject(new Error('dbus error'))
      return Promise.resolve()
    })
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.resolve('ai_api_key', '', 'keychain', (k) => k.startsWith('sk-'))
    expect(r.key).toBeNull()
    expect(r.readError).toBe(true)
  })

  it('读取本地旧数据时只标记迁移，不向密钥链写入', async () => {
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.resolve(
      'search_api_key',
      'tvly-plaintext-key',
      undefined,
      (k) => k.startsWith('tvly-'),
    )
    expect(r.key).toBe('tvly-plaintext-key')
    expect(r.migration).toBe('local-format')
    expect(invokeMock).not.toHaveBeenCalledWith('secure_store_set', expect.anything())
  })

  it('密钥链只读时沿用已验证的本地密文', async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === 'secure_store_set') return Promise.reject(new Error('keyring read-only'))
      return Promise.resolve(null)
    })
    const mod = await loadSecretStore()
    const crypto = await import('../crypto')
    const ciphertext = await crypto.encrypt('test-existing')

    const r = await mod.secretStoreGateway.resolve('ai_api_key', ciphertext, undefined, () => false)
    expect(r).toEqual({ key: 'test-existing', migration: 'prefer-keychain' })
    await expect(mod.secretStoreGateway.persist('ai_api_key', r.key!, ciphertext))
      .resolves.toEqual({ value: ciphertext, storage: 'local' })
  })

  it('本地旧数据且密钥链不可用时保持本地加密', async () => {
    invokeMock.mockRejectedValue(new Error('no keyring'))
    const mod = await loadSecretStore()
    const r = await mod.secretStoreGateway.resolve(
      'ai_api_key',
      'sk-plaintext-key',
      undefined,
      (k) => k.startsWith('sk-'),
    )
    expect(r.key).toBe('sk-plaintext-key')
    expect(r.migration).toBe('local-format')
  })
})

describe('keychainDelete', () => {
  it('清除时调用删除命令', async () => {
    const mod = await loadSecretStore()
    await mod.secretStoreGateway.delete('ai_api_key')
    expect(invokeMock).toHaveBeenCalledWith('secure_store_delete', { key: 'ai_api_key' })
  })
})
