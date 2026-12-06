import { describe, expect, it, vi } from 'vitest'
import { publishSettingsChange, subscribeSettingsChange } from './settingsChangeStream'
import type { SettingsStoragePort } from './settingsStorage'
import { SecretBackedSettings } from './secretBackedSettings'
import type { SecretGateway, SecretReference } from './secretGateway'

const defaults = { apiKey: '', model: 'default' }
const name = 'test-config'

function fixture() {
  const values = new Map<string, string>()
  const keys = new Map<SecretReference, string>()
  const storage: SettingsStoragePort = {
    read: key => values.get(key) ?? null,
    write: vi.fn((key, value) => { values.set(key, value) }),
  }
  const gateway: SecretGateway = {
    write: vi.fn(async (ref, value) => { keys.set(ref, value) }),
    read: vi.fn(async ref => keys.get(ref) ?? null),
    delete: vi.fn(async ref => { keys.delete(ref) }),
  }
  const make = () => new SecretBackedSettings(storage, gateway, { storageKey: name, defaults, secretKind: 'ai_api_key' })
  return { make, storage, gateway, keys, repo: make() }
}

describe('版本化系统密钥链配置', () => {
  it('落盘仅保存引用，冷读取通过同一引用取回密钥', async () => {
    const { repo, make, storage } = fixture()
    await repo.saveSecure({ model: 'm', apiKey: 'test-key' })
    expect(JSON.parse(storage.read(name)!)).toEqual({ model: 'm', secretRef: expect.stringMatching(/^ai_api_key:/) })
    await expect(make().loadSecure()).resolves.toEqual({ model: 'm', apiKey: 'test-key' })
  })

  it('配置落盘失败时只删除新条目，原地址与 Key 仍保持配对', async () => {
    const { repo, make, storage, keys } = fixture()
    await repo.saveSecure({ model: 'old-address', apiKey: 'old-key' })
    const previous = storage.read(name)
    vi.mocked(storage.write).mockImplementationOnce(() => { throw new Error('写入失败') })
    await expect(repo.saveSecure({ model: 'new-address', apiKey: 'new-key' })).rejects.toThrow('写入失败')
    expect(storage.read(name)).toBe(previous)
    expect([...keys.values()]).toEqual(['old-key'])
    await expect(make().loadSecure()).resolves.toEqual({ model: 'old-address', apiKey: 'old-key' })
  })

  it('系统密钥链拒绝写入时保留原配置', async () => {
    const { repo, storage, gateway } = fixture()
    await repo.saveSecure({ model: 'old', apiKey: 'old-key' })
    const previous = storage.read(name)
    vi.mocked(gateway.write).mockRejectedValueOnce(new Error('密钥链不可用'))
    await expect(repo.saveSecure({ model: 'new', apiKey: 'new-key' })).rejects.toThrow('密钥链不可用')
    expect(storage.read(name)).toBe(previous)
  })

  it('并发窗口读取的配置与密钥始终属于同一个提交', async () => {
    const { repo, make, gateway } = fixture()
    const second = make()
    let complete!: () => void
    const gate = new Promise<void>(resolve => { complete = resolve })
    const writeKey = vi.mocked(gateway.write).getMockImplementation()!
    vi.mocked(gateway.write).mockImplementationOnce(async (ref, key) => {
      await writeKey(ref, key)
      await gate
    })
    const earlier = repo.saveSecure({ model: 'server-a', apiKey: 'key-a' })
    await second.saveSecure({ model: 'server-b', apiKey: 'key-b' })
    await expect(make().loadSecure()).resolves.toEqual({ model: 'server-b', apiKey: 'key-b' })
    complete()
    await earlier
    await expect(make().loadSecure()).resolves.toEqual({ model: 'server-a', apiKey: 'key-a' })
  })

  it('未能解锁旧引用时，空白表单无法把原凭据误清掉', async () => {
    const { repo, make, gateway } = fixture()
    await repo.saveSecure({ model: 'old', apiKey: 'old-key' })
    const reader = make()
    vi.mocked(gateway.read).mockRejectedValueOnce(new Error('系统密钥链不可用'))
    await expect(reader.loadSecure()).rejects.toThrow('系统密钥链不可用')
    await expect(reader.saveSecure({ ...reader.load(), model: 'new' })).rejects.toThrow('请先读取')
    await expect(make().loadSecure()).resolves.toEqual({ model: 'old', apiKey: 'old-key' })
  })

  it('清除后先发布空配置，再删除原引用', async () => {
    const { repo, make, keys } = fixture()
    await repo.saveSecure({ model: 'm', apiKey: 'to-be-cleared' })
    await repo.saveSecure({ model: 'm', apiKey: '' })
    expect(keys.size).toBe(0)
    await expect(make().loadSecure()).resolves.toEqual({ model: 'm', apiKey: '' })
  })

  it('历史凭据需要重新填写，旧字段不会被读取或迁移', async () => {
    const { repo, storage, gateway } = fixture()
    storage.write(name, JSON.stringify({ model: 'm', apiKey: 'legacy-key', keyStorage: 'keychain' }))
    await expect(repo.loadSecure()).resolves.toEqual({ model: 'm', apiKey: '' })
    expect(gateway.read).not.toHaveBeenCalled()
    expect(gateway.write).not.toHaveBeenCalled()
  })
})

describe('settings change stream', () => {
  it('notifies subscribers until they unsubscribe', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSettingsChange(listener)

    publishSettingsChange(['a'])
    publishSettingsChange([])
    unsubscribe()
    publishSettingsChange(['b'])

    expect(listener).toHaveBeenCalledOnce()
    expect(listener).toHaveBeenCalledWith(['a'])
  })
})
