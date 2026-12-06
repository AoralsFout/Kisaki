import type { SecretGateway, SecretKind, SecretReference } from './secretGateway'
import type { SettingsStoragePort } from './settingsStorage'
import { subscribeSettingsChange } from './settingsChangeStream'

export interface SecretBackedConfig {
  apiKey: string
}

interface SecretBackedSettingsOptions<T extends SecretBackedConfig> {
  storageKey: string
  defaults: T
  secretKind: SecretKind
}

/** 配置提交时切换密钥引用，服务地址与凭据始终由同一份配置选择。 */
export class SecretBackedSettings<T extends SecretBackedConfig> {
  private unlocked: { raw: string; key: string } | null = null
  private operationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly storage: SettingsStoragePort,
    private readonly secrets: SecretGateway,
    private readonly options: SecretBackedSettingsOptions<T>,
  ) {
    subscribeSettingsChange(changedKeys => {
      if (!changedKeys.includes(this.options.storageKey)) return
      this.unlocked = null
      void this.loadSecure().catch(() => { /* 使用时报告读取错误 */ })
    })
  }

  load(): T {
    try {
      const raw = this.storage.read(this.options.storageKey)
      const { config } = this.parse(raw)
      return this.unlocked?.raw === raw ? { ...config, apiKey: this.unlocked.key } : config
    } catch {
      return { ...this.options.defaults, apiKey: '' }
    }
  }

  saveSecure(config: T): Promise<void> {
    const { apiKey, ...settings } = config
    return this.enqueue(async () => {
      const reference: SecretReference | undefined = apiKey
        ? `${this.options.secretKind}:${globalThis.crypto.randomUUID()}`
        : undefined
      const raw = JSON.stringify({ ...settings, secretRef: reference })
      if (reference) await this.secrets.write(reference, apiKey)

      let previous: SecretReference | undefined
      try {
        const previousRaw = this.storage.read(this.options.storageKey)
        previous = this.parse(previousRaw).reference
        if (!reference && previous && this.unlocked?.raw !== previousRaw) {
          throw new Error('请先读取已保存的凭据，或重新填写 API Key 后再保存。')
        }
        // 存储写入应同步报告失败，留在磁盘的上一份配置仍引用原来的 Key。
        this.storage.write(this.options.storageKey, raw)
      } catch (error) {
        if (reference) await this.secrets.delete(reference).catch(() => {})
        throw error
      }

      this.unlocked = reference ? { raw, key: apiKey } : null
      if (previous) await this.secrets.delete(previous).catch(() => {})
    })
  }

  loadSecure(): Promise<T> {
    return this.enqueue(async () => {
      for (;;) {
        const raw = this.storage.read(this.options.storageKey)
        const { config, reference } = this.parse(raw)
        if (raw === null || !reference) return config
        if (this.unlocked?.raw === raw) return { ...config, apiKey: this.unlocked.key }

        let key: string | null
        try {
          key = await this.secrets.read(reference)
          if (!key) throw new Error('密钥链中缺少此凭据，请在设置中重新填写。')
        } catch (error) {
          if (raw !== this.storage.read(this.options.storageKey)) continue
          throw error
        }
        if (raw !== this.storage.read(this.options.storageKey)) continue
        this.unlocked = { raw, key }
        return { ...config, apiKey: key }
      }
    })
  }

  private parse(raw: string | null): { config: T; reference?: SecretReference } {
    if (raw) {
      try {
        const { apiKey: _discarded, keyStorage: _storage, keyRevision: _revision, secretRef, ...settings } = JSON.parse(raw)
        const prefix = `${this.options.secretKind}:`
        const reference = typeof secretRef === 'string' && secretRef.startsWith(prefix)
          ? secretRef as SecretReference
          : undefined
        return { config: { ...this.options.defaults, ...settings, apiKey: '' }, reference }
      } catch { /* 损坏的配置从默认值开始 */ }
    }
    return { config: { ...this.options.defaults, apiKey: '' } }
  }

  private enqueue<Result>(operation: () => Promise<Result>): Promise<Result> {
    const pending = this.operationTail.then(operation)
    this.operationTail = pending.then(() => undefined, () => undefined)
    return pending
  }
}
