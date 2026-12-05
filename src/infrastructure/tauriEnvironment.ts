interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown
  __TAURI__?: unknown
}

/** 标识原生 WebView，保留 Tauri 内部与公开桥接对象两种约定。 */
export function isTauriWebView(): boolean {
  if (typeof window === 'undefined') return false
  const host = window as TauriWindow
  return host.__TAURI_INTERNALS__ !== undefined || host.__TAURI__ !== undefined
}
