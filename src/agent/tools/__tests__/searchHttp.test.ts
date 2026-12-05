import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchHttpJson } from '../searchHttp'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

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
      url, method: 'GET', headers: { Accept: 'application/json' }, body: null,
    })
    expect(fetch).not.toHaveBeenCalled()
  })
})
