export type SecretKind = 'ai_api_key' | 'cosyvoice_api_key' | 'search_api_key'
export type SecretReference = `${SecretKind}:${string}`

/** 系统密钥链操作。引用标识一条具体凭据，替换配置时使用新的引用。 */
export interface SecretGateway {
  write(reference: SecretReference, key: string): Promise<void>
  read(reference: SecretReference): Promise<string | null>
  delete(reference: SecretReference): Promise<void>
}
