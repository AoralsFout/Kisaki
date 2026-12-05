export type SecretKind = 'ai_api_key' | 'cosyvoice_api_key' | 'search_api_key'

export type SecretStorage = 'keychain' | 'local'

export interface ResolvedSecret {
  key: string | null
  migration?: 'local-format' | 'prefer-keychain'
  /** 读取失败（瞬时）而非条目缺失；调用方应保留配置等待重试。 */
  readError?: boolean
}

export interface PersistedSecret {
  value: string
  storage: SecretStorage
}

/** 系统密钥链与本地加密回退的端口。 */
export interface SecretGateway {
  /** 密钥链写入失败时可沿用当前有效的本地密文。 */
  persist(kind: SecretKind, plaintext: string, existingCiphertext?: string): Promise<PersistedSecret>
  /** 仅读取凭据并判断是否需要重存。 */
  resolve(
    kind: SecretKind,
    stored: string,
    storageMarker: 'keychain' | undefined,
    looksPlaintext: (key: string) => boolean,
  ): Promise<ResolvedSecret>
  delete(kind: SecretKind): Promise<void>
}
