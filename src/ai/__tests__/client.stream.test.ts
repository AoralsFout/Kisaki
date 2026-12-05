import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const resolveSecretMock = vi.hoisted(() => vi.fn())
vi.mock('../../utils/secretStore', () => ({
  persistSecret: vi.fn(),
  resolveSecret: resolveSecretMock,
  keychainDelete: vi.fn(),
  secretStoreGateway: {
    persist: vi.fn(),
    resolve: resolveSecretMock,
    delete: vi.fn(),
    seal: vi.fn(),
  },
}))

import { chat, saveConfig } from '../client'

function sseStream(events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event))
      controller.close()
    },
  })
}

describe('chat stream tool call deltas', () => {
  beforeEach(() => {
    localStorage.clear()
    resolveSecretMock.mockReset()
    resolveSecretMock.mockResolvedValue({ key: 'test-key', needsResave: false, storage: 'local' })
    saveConfig({ baseURL: 'http://localhost/v1', apiKey: 'test-key', model: 'test-model' })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('emits accumulated tool call snapshots while say arguments are streaming', async () => {
    const body = sseStream([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"say","arguments":"{\\"voice\\":\\"こんにちは\\",\\"display\\":\\"你"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"好\\"}"}}]}}]}\n\n',
      'data: [DONE]\n\n',
    ])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })))

    const snapshots: string[] = []
    await new Promise<void>((resolve, reject) => {
      void chat([{ role: 'user', content: 'hi' }], {
        onChunk: () => {},
        onToolCallDelta: (calls) => snapshots.push(calls[0]?.function.arguments ?? ''),
        onTools: () => resolve(),
        onDone: () => reject(new Error('unexpected onDone')),
        onError: reject,
      })
    })

    expect(snapshots).toHaveLength(2)
    expect(snapshots[0]).toContain('"display":"你')
    expect(snapshots[1]).toContain('"display":"你好"')
  })

  it('交付思考片段后断流时报错一次，且不重新请求模型', async () => {
    const encoder = new TextEncoder()
    const failure = new Error('流中断')
    let breakStream = () => {}
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"reasoning_content":"正在分析"}}]}\n\n'))
        breakStream = () => controller.error(failure)
      },
    })
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(body, { status: 200 }))
      .mockResolvedValue(new Response(sseStream(['data: [DONE]\n\n']), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const onThinking = vi.fn(breakStream)
    const onDone = vi.fn()
    const onError = vi.fn()

    await chat([{ role: 'user', content: 'hi' }], { onThinking, onDone, onError, onChunk: vi.fn() })

    expect(fetch).toHaveBeenCalledOnce()
    expect(onThinking).toHaveBeenCalledExactlyOnceWith('正在分析')
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: failure, retryable: false }))
    expect(onDone).not.toHaveBeenCalled()
  })
})
