import { Channel, invoke } from '@tauri-apps/api/core'
import { RequestError } from '../../application/net/requestError'
import type { HttpRequest, HttpTransport, TransportResponse } from '../../application/net/transport'

/**
 * 经 Rust 转发的传输层：避开 CORS 并隐藏凭据。
 * Rust 注册请求后通过 Channel 通知前端，取消只针对该请求。
 */
export const tauriProxyTransport: HttpTransport = {
  id: 'tauri-proxy',

  async send(request: HttpRequest, signal: AbortSignal): Promise<TransportResponse> {
    if (signal.aborted) throw new RequestError('cancelled', '搜索已取消')
    const requestId = globalThis.crypto.randomUUID()
    const started = new Channel<null>()
    let registered = false
    const cancel = () => {
      if (registered) void invoke('web_search_cancel', { requestId }).catch(() => {})
    }
    started.onmessage = () => {
      registered = true
      if (signal.aborted) cancel()
    }
    signal.addEventListener('abort', cancel, { once: true })
    let text: string
    try {
      text = await invoke<string>('web_search_fetch', {
        requestId,
        started,
        request: {
          url: String(request.url),
          method: request.method ?? 'GET',
          headers: request.headers ?? {},
          body: request.body === undefined ? null : JSON.stringify(request.body),
        },
      })
    } catch (cause) {
      // invoke 失败时 reject 的是 Rust 端 Err(String)，是字符串而非 Error 对象。
      const message = typeof cause === 'string'
        ? cause
        : ((cause as Error)?.message ?? String(cause))
      if (signal.aborted) throw new RequestError('cancelled', '搜索已取消', { cause })
      throw new RequestError('network', message, { retryable: false, cause })
    } finally {
      signal.removeEventListener('abort', cancel)
    }
    if (signal.aborted) throw new RequestError('cancelled', '搜索已取消')
    return {
      status: 200,
      ok: true,
      body: null,
      text: async () => text,
      json: async <T,>() => JSON.parse(text) as T,
    }
  },
}
