import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchHttpJson } from '../searchHttp'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    onmessage: (value: null) => void = () => {}
  },
}))

describe('搜索请求的环境分流', () => {
  const url = 'https://search.example.test'

  afterEach(() => {
    invoke.mockReset()
    vi.unstubAllGlobals()
  })

  it('浏览器预览走 fetch', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"channel":"fetch"}'))
    vi.stubGlobal('fetch', fetch)

    await expect(searchHttpJson({ url })).resolves.toEqual({ channel: 'fetch' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(invoke).not.toHaveBeenCalled()
  })

  it.each(['__TAURI_INTERNALS__', '__TAURI__'])('存在 %s 时通过原生适配器请求', async marker => {
    vi.stubGlobal(marker, {})
    invoke.mockResolvedValue('{"channel":"native"}')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)

    await expect(searchHttpJson({ url })).resolves.toEqual({ channel: 'native' })
    expect(invoke).toHaveBeenCalledWith('web_search_fetch', {
      requestId: expect.any(String), started: expect.any(Object),
      request: { url, method: 'GET', headers: { Accept: 'application/json' }, body: null },
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('中止发生在原生确认前时，收到确认后撤销同一个请求', async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {})
    const controller = new AbortController()
    let registration!: { requestId: string; started: { onmessage: (value: null) => void } }
    let rejectNative!: (reason: string) => void
    invoke.mockImplementation(async (command, args) => {
      if (command === 'web_search_fetch') {
        registration = args
        return new Promise<string>((_resolve, reject) => { rejectNative = reject })
      }
      rejectNative('搜索已取消')
    })
    const result = searchHttpJson({ url, signal: controller.signal })
    await vi.waitFor(() => expect(registration).toBeDefined())
    controller.abort()
    expect(invoke).toHaveBeenCalledTimes(1)

    registration.started.onmessage(null)

    await expect(result).rejects.toMatchObject({ kind: 'cancelled' })
    expect(invoke).toHaveBeenLastCalledWith('web_search_cancel', { requestId: registration.requestId })
  })

})
