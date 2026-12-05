import type { PersistedSecret, SecretGateway, SecretKind, SecretStorage } from './secretGateway'
import type { SettingsStoragePort } from './settingsStorage'
import { subscribeSettingsChange } from './settingsChangeStream'

/** 所有带 API Key 的配置文档都遵循同一形状。 */
export interface SecretBackedConfig {
  apiKey: string
  keyStorage?: 'keychain'
}

export type SecretFailureReason = 'transient' | 'unrecoverable'

/** 仓库只描述「发生了什么」，事件名由各配置模块自己绑定。 */
export interface SecretBackedSettingsTelemetry {
  secretMigrated(storage: SecretStorage): void
  secretUnavailable(reason: SecretFailureReason): void
}

export interface SecretBackedSettingsOptions<T extends SecretBackedConfig> {
  /** localStorage 键名，同时作为变更流的匹配键。 */
  storageKey: string
  defaults: T
  secretKind: SecretKind
  /** 判断磁盘上的值是否为旧明文，用于迁移到密钥链。 */
  looksPlaintext(key: string): boolean
  telemetry: SecretBackedSettingsTelemetry
}

/**
 * 一份「配置文档 + 其中的 API Key」的统一生命周期。
 *
 * 承担此前在 AI / TTS / Search 三处各写一遍的逻辑：明文读取、解密缓存、
 * 保存时加密、旧明文迁移、跨窗口失效，以及密钥不可恢复时的降级。
 */
export class SecretBackedSettings<T extends SecretBackedConfig> {
  private unlocked: { raw: string; key: string } | null = null
  private revision = 0
  private operationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly storage: SettingsStoragePort,
    private readonly secrets: SecretGateway,
    private readonly options: SecretBackedSettingsOptions<T>,
  ) {
    subscribeSettingsChange(changedKeys => {
      if (!changedKeys.includes(this.options.storageKey)) return
      // 其它窗口改过这份配置：失效缓存并立即重新解密，避免继续使用旧凭据。
      this.invalidate()
      void this.loadSecure().catch(() => { /* 下次读取会重试 */ })
    })
  }

  /** 同步读取配置和与其对应的已解密密钥。 */
  load(): T {
    const raw = this.storage.read(this.options.storageKey)
    const config = this.parse(raw)
    return this.unlocked && this.unlocked.raw === raw
      ? { ...config, apiKey: this.unlocked.key }
      : config
  }

  save(config: T): void {
    this.write(config)
  }

  /** 用同一条队列处理读取迁移、保存和清除。 */
  saveSecure(config: T): Promise<void> {
    const input = { ...config }
    return this.enqueue(async () => {
      if (!input.apiKey) {
        await this.secrets.delete(this.options.secretKind)
        const { keyStorage: _marker, ...rest } = input
        this.write({ ...rest, apiKey: '' } as T)
        return
      }
      const persisted = await this.secrets.persist(this.options.secretKind, input.apiKey)
      const raw = this.writeSecret(input, persisted)
      this.unlocked = { raw, key: input.apiKey }
    })
  }

  loadSecure(): Promise<T> {
    return this.enqueue(() => this.resolveCurrentConfig())
  }

  private parse(raw: string | null): T {
    if (raw) {
      try {
        const { keyRevision: _revision, ...parsed } = JSON.parse(raw)
        return { ...this.options.defaults, ...parsed } as T
      } catch { /* 损坏的配置按默认值处理 */ }
    }
    return { ...this.options.defaults }
  }

  private async resolveCurrentConfig(): Promise<T> {
    for (;;) {
      let raw = this.storage.read(this.options.storageKey)
      const revision = this.revision
      const config = this.parse(raw)
      if (this.unlocked && this.unlocked.raw === raw) return { ...config, apiKey: this.unlocked.key }
      if (raw === null || (!config.apiKey && config.keyStorage !== 'keychain')) return config

      const resolved = await this.secrets.resolve(
        this.options.secretKind,
        config.apiKey,
        config.keyStorage,
        this.options.looksPlaintext,
      )
      if (!this.isCurrent(raw, revision)) continue
      if (resolved.key === null) {
        if (resolved.readError) {
          this.options.telemetry.secretUnavailable('transient')
          return { ...config, apiKey: '' }
        }
        this.options.telemetry.secretUnavailable('unrecoverable')
        const { keyStorage: _marker, ...rest } = config
        const cleared = { ...rest, apiKey: '' } as T
        this.write(cleared)
        return cleared
      }

      if (resolved.migration) {
        const existingCiphertext = resolved.migration === 'prefer-keychain' ? config.apiKey : undefined
        const persisted = await this.secrets.persist(this.options.secretKind, resolved.key, existingCiphertext)
        if (!this.isCurrent(raw, revision)) continue
        if (persisted.storage === 'keychain' || persisted.value !== existingCiphertext) {
          raw = this.writeSecret(config, persisted)
          this.options.telemetry.secretMigrated(persisted.storage)
        }
      }
      this.unlocked = { raw, key: resolved.key }
      return { ...config, apiKey: resolved.key }
    }
  }

  private isCurrent(raw: string, revision: number): boolean {
    return revision === this.revision && raw === this.storage.read(this.options.storageKey)
  }

  private writeSecret(config: T, persisted: PersistedSecret): string {
    return this.write({
      ...config,
      apiKey: persisted.value,
      keyStorage: persisted.storage === 'keychain' ? 'keychain' : undefined,
      // 系统密钥链写入时配置里的 Key 为空，单独更新密钥也需让其它窗口收到存储事件。
      keyRevision: persisted.storage === 'keychain' ? globalThis.crypto.randomUUID() : undefined,
    })
  }

  private write(config: T & { keyRevision?: string }): string {
    const raw = JSON.stringify(config)
    this.storage.write(this.options.storageKey, raw)
    this.invalidate()
    return raw
  }

  private invalidate(): void {
    this.unlocked = null
    this.revision++
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const pending = this.operationTail.then(operation)
    this.operationTail = pending.then(() => undefined, () => undefined)
    return pending
  }
}
