import { describe, expect, it, vi } from 'vitest'
import { publishSettingsChange, subscribeSettingsChange } from './settingsChangeStream'
import type { SettingsStoragePort } from './settingsStorage'
import { SecretBackedSettings, type SecretBackedConfig } from './secretBackedSettings'
import type { SecretGateway, SecretKind } from './secretGateway'

interface TestConfig extends SecretBackedConfig {
  model: string
}

/** 内存实现：只用于测试，不进入生产代码。 */
function createMemorySettingsStorage(initial: Record<string, string> = {}): SettingsStoragePort {
  const values = new Map(Object.entries(initial))
  return {
    read: key => values.get(key) ?? null,
    write: (key, value) => { values.set(key, value) },
  }
}

const DEFAULTS: TestConfig = { apiKey: '', model: 'default' }

function gateway(overrides: Partial<SecretGateway> = {}) {
  const stored = new Map<SecretKind, string>()
  const gateway: SecretGateway = {
    persist: vi.fn(async (kind: SecretKind, plaintext: string) => {
      stored.set(kind, plaintext)
      return { value: '', storage: 'keychain' as const }
    }),
    resolve: vi.fn(async (kind: SecretKind) => {
      const key = stored.get(kind)
      return key ? { key } : { key: null }
    }),
    delete: vi.fn(async (kind: SecretKind) => { stored.delete(kind) }),
    ...overrides,
  }
  return { gateway, stored }
}

function settings(overrides: Partial<SecretGateway> = {}, storage = createMemorySettingsStorage()) {
  const { gateway: secrets } = gateway(overrides)
  const telemetry = { secretMigrated: vi.fn(), secretUnavailable: vi.fn() }
  return {
    storage,
    secrets,
    telemetry,
    settings: new SecretBackedSettings<TestConfig>(storage, secrets, {
      storageKey: 'test-config',
      defaults: DEFAULTS,
      secretKind: 'ai_api_key',
      looksPlaintext: key => key.startsWith('sk-'),
      telemetry,
    }),
  }
}

describe('SecretBackedSettings', () => {
  it('falls back to defaults when nothing is stored', () => {
    const { settings: repo } = settings()
    expect(repo.load()).toEqual(DEFAULTS)
  })

  it('keeps the plaintext key out of storage and serves it from the decrypt cache', async () => {
    const { settings: repo, storage } = settings()
    await repo.saveSecure({ apiKey: 'sk-secret', model: 'gpt-4o' })

    expect(JSON.parse(storage.read('test-config')!)).toEqual({
      apiKey: '',
      keyStorage: 'keychain',
      keyRevision: expect.any(String),
      model: 'gpt-4o',
    })
    expect(repo.load()).toMatchObject({ apiKey: 'sk-secret', model: 'gpt-4o' })
  })

  it('清除密钥后同步读取与异步读取都使用空密钥', async () => {
    const { settings: repo, storage, secrets } = settings()
    await repo.saveSecure({ apiKey: 'test-old', model: 'm' })

    await repo.saveSecure({ apiKey: '', model: 'm' })

    expect(repo.load().apiKey).toBe('')
    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: '' })
    expect(JSON.parse(storage.read('test-config')!)).toEqual({ apiKey: '', model: 'm' })
    expect(secrets.delete).toHaveBeenCalledWith('ai_api_key')
  })

  it('保存等待期间仍读取上次成功的密钥，失败时保留它', async () => {
    const { settings: repo, secrets } = settings()
    await repo.saveSecure({ apiKey: 'test-old', model: 'm' })
    let fail!: (error: Error) => void
    const blocked = new Promise<never>((_resolve, reject) => { fail = reject })
    vi.mocked(secrets.persist).mockReturnValueOnce(blocked)

    const saving = repo.saveSecure({ apiKey: 'test-new', model: 'changed' })
    const rejected = expect(saving).rejects.toThrow('写入失败')
    await Promise.resolve()
    const duringSave = repo.load()
    fail(new Error('写入失败'))
    await rejected

    expect(duringSave).toMatchObject({ apiKey: 'test-old', model: 'm' })
    expect(repo.load()).toMatchObject({ apiKey: 'test-old', model: 'm' })
  })

  it('清除等待当前保存完成，再提交空凭据', async () => {
    const { settings: repo, secrets } = settings()
    const persist = secrets.persist
    const original = vi.mocked(persist).getMockImplementation()!
    let finishSave!: () => void
    const blocked = new Promise<void>(resolve => { finishSave = resolve })
    vi.mocked(persist).mockImplementationOnce(async (kind, plaintext) => {
      await blocked
      return original(kind, plaintext)
    })

    const saving = repo.saveSecure({ apiKey: 'test-queued', model: 'm' })
    const clearing = repo.saveSecure({ apiKey: '', model: 'm' })
    await Promise.resolve()
    expect(secrets.delete).not.toHaveBeenCalled()
    finishSave()
    await Promise.all([saving, clearing])

    expect(secrets.delete).toHaveBeenCalledOnce()
    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: '' })
  })

  it('旧读取完成前配置已被替换时使用最新配置，跳过旧密钥迁移', async () => {
    const storage = createMemorySettingsStorage({
      'test-config': JSON.stringify({ apiKey: 'test-old', model: 'old' }),
    })
    let finishRead!: (result: Awaited<ReturnType<SecretGateway['resolve']>>) => void
    const blocked = new Promise<Awaited<ReturnType<SecretGateway['resolve']>>>(resolve => { finishRead = resolve })
    const resolve = vi.fn<SecretGateway['resolve']>()
      .mockReturnValueOnce(blocked)
      .mockResolvedValue({ key: 'test-new' })
    const { settings: repo, secrets } = settings({ resolve }, storage)
    const loading = repo.loadSecure()
    await Promise.resolve()

    storage.write('test-config', JSON.stringify({ apiKey: '', keyStorage: 'keychain', model: 'new' }))
    finishRead({ key: 'test-old', migration: 'local-format' })

    await expect(loading).resolves.toMatchObject({ apiKey: 'test-new', model: 'new' })
    expect(repo.load()).toMatchObject({ apiKey: 'test-new', model: 'new' })
    expect(secrets.persist).not.toHaveBeenCalled()
    expect(JSON.parse(storage.read('test-config')!).model).toBe('new')
  })

  it('decrypts on demand when the cache is cold', async () => {
    const { settings: repo, storage, secrets } = settings()
    await repo.saveSecure({ apiKey: 'sk-secret', model: 'gpt-4o' })

    // 新进程：缓存为空，只能从密钥链取回
    const cold = new SecretBackedSettings<TestConfig>(storage, secrets, {
      storageKey: 'test-config',
      defaults: DEFAULTS,
      secretKind: 'ai_api_key',
      looksPlaintext: key => key.startsWith('sk-'),
      telemetry: { secretMigrated: vi.fn(), secretUnavailable: vi.fn() },
    })

    await expect(cold.loadSecure()).resolves.toMatchObject({ apiKey: 'sk-secret' })
  })

  it('clears an unrecoverable key so a corrupt value is never sent to the API', async () => {
    const storage = createMemorySettingsStorage({
      'test-config': JSON.stringify({ apiKey: 'ciphertext', keyStorage: 'keychain', model: 'm' }),
    })
    const { settings: repo, telemetry } = settings({
      resolve: async () => ({ key: null }),
    }, storage)

    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: '', model: 'm' })
    expect(telemetry.secretUnavailable).toHaveBeenCalledWith('unrecoverable')
    expect(JSON.parse(storage.read('test-config')!).keyStorage).toBeUndefined()
  })

  it('preserves the configuration when the keychain read fails transiently', async () => {
    const storage = createMemorySettingsStorage({
      'test-config': JSON.stringify({ apiKey: '', keyStorage: 'keychain', model: 'm' }),
    })
    const { settings: repo, telemetry } = settings({
      resolve: async () => ({ key: null, readError: true }),
    }, storage)

    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: '' })
    expect(telemetry.secretUnavailable).toHaveBeenCalledWith('transient')
    expect(JSON.parse(storage.read('test-config')!).keyStorage).toBe('keychain')
  })

  it('migrates a legacy plaintext value when the keychain is available', async () => {
    const storage = createMemorySettingsStorage({
      'test-config': JSON.stringify({ apiKey: 'sk-legacy-plaintext', model: 'm' }),
    })
    const { settings: repo } = settings({
      resolve: async () => ({ key: 'sk-legacy-plaintext', migration: 'local-format' }),
    }, storage)

    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: 'sk-legacy-plaintext' })
    expect(JSON.parse(storage.read('test-config')!)).toMatchObject({ apiKey: '', keyStorage: 'keychain' })
  })

  it('re-seals locally when the keychain is unavailable', async () => {
    const storage = createMemorySettingsStorage({
      'test-config': JSON.stringify({ apiKey: 'sk-legacy-plaintext', model: 'm' }),
    })
    const { settings: repo } = settings({
      resolve: async () => ({ key: 'sk-legacy-plaintext', migration: 'local-format' }),
      persist: async (_id, plaintext) => ({ value: `sealed:${plaintext}`, storage: 'local' }),
    }, storage)

    await repo.loadSecure()
    expect(JSON.parse(storage.read('test-config')!).apiKey).toBe('sealed:sk-legacy-plaintext')
  })

  it('invalidates the decrypt cache and reloads when another window changes the config', async () => {
    const { settings: repo, secrets, storage } = settings()
    await repo.saveSecure({ apiKey: 'sk-first', model: 'm' })

    await secrets.persist('ai_api_key', 'sk-second')
    storage.write('test-config', JSON.stringify({ apiKey: '', keyStorage: 'keychain', model: 'm' }))
    publishSettingsChange(['test-config'])

    await vi.waitFor(() => expect(repo.load().apiKey).toBe('sk-second'))
  })

  it('只更换密钥也更新配置版本，下一次读取使用新凭据', async () => {
    const { settings: writer, secrets, storage } = settings()
    const reader = settings(secrets, storage).settings
    await writer.saveSecure({ apiKey: 'test-first', model: 'm' })
    await expect(reader.loadSecure()).resolves.toMatchObject({ apiKey: 'test-first' })
    const oldRaw = storage.read('test-config')

    await writer.saveSecure({ apiKey: 'test-second', model: 'm' })

    expect(storage.read('test-config')).not.toBe(oldRaw)
    const latest = await reader.loadSecure()
    expect(latest).toMatchObject({ apiKey: 'test-second', model: 'm' })
    expect(latest).not.toHaveProperty('keyRevision')
  })

  it('有效本地密文无法迁入密钥链时不重复写配置', async () => {
    const raw = JSON.stringify({ apiKey: 'test-ciphertext', model: 'm' })
    const storage = createMemorySettingsStorage({ 'test-config': raw })
    const { settings: repo } = settings({
      resolve: async () => ({ key: 'test-key', migration: 'prefer-keychain' }),
      persist: async (_kind, _plaintext, existing) => ({ value: existing ?? '', storage: 'local' }),
    }, storage)

    await expect(repo.loadSecure()).resolves.toMatchObject({ apiKey: 'test-key' })
    expect(storage.read('test-config')).toBe(raw)
  })

  it('keeps the decrypt cache when unrelated keys change', async () => {
    const { settings: repo, secrets } = settings()
    await repo.saveSecure({ apiKey: 'sk-first', model: 'm' })
    await secrets.persist('ai_api_key', 'sk-second')

    publishSettingsChange(['other-key'])

    // 只有本配置的键才会失效缓存，否则每次无关变更都要重新解密。
    expect(repo.load().apiKey).toBe('sk-first')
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
