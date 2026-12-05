import { describe, expect, it, vi } from 'vitest'
import { RequestError } from './requestError'
import { RequestExecutor, type RequestTelemetrySink } from './requestExecutor'
import type { HttpTransport, TransportResponse } from './transport'

function response(status: number, body = ''): TransportResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    body: null,
    text: async () => body,
    json: async <T,>() => JSON.parse(body) as T,
  }
}

function transportOf(...responses: (TransportResponse | Error)[]): HttpTransport {
  const send = vi.fn()
  for (const item of responses) {
    if (item instanceof Error) send.mockRejectedValueOnce(item)
    else send.mockResolvedValueOnce(item)
  }
  return { id: 'test', send }
}

const policy = { label: 'test', timeoutMs: null } as const

describe('RequestExecutor', () => {
  it('retries retryable statuses without consuming the failed response', async () => {
    const transport = transportOf(response(503, 'busy'), response(200, '{"ok":true}'))
    const consume = vi.fn(async (value: TransportResponse) => value.json())
    const telemetry: RequestTelemetrySink = { attemptFailed: vi.fn(), completed: vi.fn() }

    const result = await new RequestExecutor(telemetry).run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 3, backoffBaseMs: 0 },
      consume,
    })

    expect(result).toEqual({ ok: true })
    expect(transport.send).toHaveBeenCalledTimes(2)
    expect(consume).toHaveBeenCalledOnce()
    expect(telemetry.attemptFailed).toHaveBeenCalledOnce()
    expect(telemetry.completed).toHaveBeenCalledWith({ label: 'test', attempt: 2 })
  })

  it('does not retry client errors', async () => {
    const transport = transportOf(response(401, 'nope'))
    const executor = new RequestExecutor()

    await expect(executor.run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 3, backoffBaseMs: 0 },
      consume: async value => {
        throw new RequestError('http', `HTTP ${value.status}`, { status: value.status, retryable: false })
      },
    })).rejects.toMatchObject({ kind: 'http', status: 401 })

    expect(transport.send).toHaveBeenCalledOnce()
  })

  it('stops immediately when the caller cancels', async () => {
    const controller = new AbortController()
    const send = vi.fn(async () => {
      controller.abort()
      const error = new Error('aborted')
      error.name = 'AbortError'
      throw error
    })
    const transport: HttpTransport = {
      id: 'test',
      send,
    }

    await expect(new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 5, backoffBaseMs: 0 },
      signal: controller.signal,
      consume: async () => 'never',
    })).rejects.toMatchObject({ kind: 'cancelled', retryable: false })

    expect(transport.send).toHaveBeenCalledOnce()
  })

  it('调用方已经取消时跳过传输和消费', async () => {
    const controller = new AbortController()
    controller.abort('窗口已关闭')
    const transport = transportOf(response(200, 'ok'))
    const consume = vi.fn()

    await expect(new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy,
      signal: controller.signal,
      consume,
    })).rejects.toMatchObject({ kind: 'cancelled', retryable: false })
    expect(transport.send).not.toHaveBeenCalled()
    expect(consume).not.toHaveBeenCalled()
  })

  it.each([response(503, 'busy'), new Error('连接失败')])('在退避期取消立即结束，停止后续尝试', async failure => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const transport = transportOf(failure, response(200, 'ok'))
      const telemetry = { attemptFailed: vi.fn(), completed: vi.fn() }
      const settled = vi.fn()
      void new RequestExecutor(telemetry).run({
        request: { url: 'https://example.test' },
        transport,
        policy: { ...policy, maxAttempts: 3, backoffBaseMs: 5_000 },
        signal: controller.signal,
        consume: async value => value.text(),
      }).then(settled, settled)
      await vi.advanceTimersByTimeAsync(0)
      expect(telemetry.attemptFailed).toHaveBeenCalledOnce()

      controller.abort()
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toHaveBeenCalledWith(expect.objectContaining({ kind: 'cancelled' }))
      await vi.advanceTimersByTimeAsync(5_000)
      expect(transport.send).toHaveBeenCalledOnce()
      expect(telemetry.completed).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('消费因取消失败时保留取消分类，即使消费方包装了错误', async () => {
    const controller = new AbortController()
    const transport = transportOf(response(200, 'stream'))
    const wrapped = new RequestError('network', '流停止', { retryable: false })

    await expect(new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 2 },
      signal: controller.signal,
      consume: async () => {
        controller.abort()
        throw wrapped
      },
    })).rejects.toMatchObject({ kind: 'cancelled', retryable: false, cause: wrapped })
    expect(transport.send).toHaveBeenCalledOnce()
  })

  it('消费方在调用方取消后正常返回时仍以取消收尾', async () => {
    const controller = new AbortController()
    const transport = transportOf(response(200, 'stream'))
    const telemetry = { attemptFailed: vi.fn(), completed: vi.fn() }

    await expect(new RequestExecutor(telemetry).run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 2 },
      signal: controller.signal,
      consume: async () => {
        controller.abort()
        return 'late'
      },
    })).rejects.toMatchObject({ kind: 'cancelled', retryable: false })
    expect(transport.send).toHaveBeenCalledOnce()
    expect(telemetry.completed).not.toHaveBeenCalled()
  })

  it('每次尝试和退避结束后解除调用方取消监听', async () => {
    const controller = new AbortController()
    const add = vi.spyOn(controller.signal, 'addEventListener')
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const transport = transportOf(response(503), response(200, 'ok'))

    await expect(new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { ...policy, maxAttempts: 2, backoffBaseMs: 0 },
      signal: controller.signal,
      consume: async value => value.text(),
    })).resolves.toBe('ok')
    for (const [name, callback] of add.mock.calls) {
      expect(remove).toHaveBeenCalledWith(name, callback)
    }
  })

  it('classifies a timeout and retries it', async () => {
    const transport = transportOf(
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
      response(200, 'ok'),
    )

    const result = await new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { label: 'timeout-test', timeoutMs: 50, maxAttempts: 2, backoffBaseMs: 0 },
      consume: async value => value.text(),
    })

    expect(result).toBe('ok')
    expect(transport.send).toHaveBeenCalledTimes(2)
  })

  it('消费方包装超时错误时保留超时分类和禁止重试的决定', async () => {
    vi.useFakeTimers()
    try {
      const transport = transportOf(response(200, 'stream'))
      const cause = new RequestError('network', '输出部分内容后中止', { retryable: false })
      const result = new RequestExecutor().run({
        request: { url: 'https://example.test' },
        transport,
        policy: { ...policy, timeoutMs: 30, maxAttempts: 2 },
        consume: async (_response, signal) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(cause), { once: true })
        }),
      })
      const rejected = expect(result).rejects.toMatchObject({ kind: 'timeout', retryable: false, cause })
      await vi.advanceTimersByTimeAsync(30)
      await rejected
      expect(transport.send).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('消费方超过时限返回时拒绝结果且不重放响应', async () => {
    vi.useFakeTimers()
    try {
      const transport = transportOf(response(200, 'stream'))
      const consume = vi.fn(async (_value: TransportResponse, signal: AbortSignal) => {
        await new Promise<void>(resolve => setTimeout(resolve, 40))
        expect(signal.aborted).toBe(true)
        return 'late'
      })
      const result = new RequestExecutor().run({
        request: { url: 'https://example.test' },
        transport,
        policy: { ...policy, timeoutMs: 30, maxAttempts: 2 },
        consume,
      })
      const rejected = expect(result).rejects.toMatchObject({ kind: 'timeout', retryable: false })
      await vi.advanceTimersByTimeAsync(40)
      await rejected
      expect(transport.send).toHaveBeenCalledOnce()
      expect(consume).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries consumer errors only when the consumer marks them retryable', async () => {
    const transport = transportOf(response(200, 'partial'), response(200, 'complete'))
    let attempt = 0

    const result = await new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { label: 'stream-reset', timeoutMs: null, maxAttempts: 3, backoffBaseMs: 0 },
      consume: async value => {
        attempt += 1
        if (attempt === 1) {
          throw new RequestError('network', 'stream reset', { retryable: true })
        }
        return value.text()
      },
    })

    expect(result).toBe('complete')
    expect(transport.send).toHaveBeenCalledTimes(2)
  })

  it('never retries consumer errors marked unrecoverable', async () => {
    const transport = transportOf(response(200, 'partial'))

    await expect(new RequestExecutor().run({
      request: { url: 'https://example.test' },
      transport,
      policy: { label: 'stream-mid-flight', timeoutMs: null, maxAttempts: 3, backoffBaseMs: 0 },
      consume: async () => {
        throw new RequestError('network', 'stream broke after content', { retryable: false })
      },
    })).rejects.toMatchObject({ kind: 'network', retryable: false })

    expect(transport.send).toHaveBeenCalledOnce()
  })
})
