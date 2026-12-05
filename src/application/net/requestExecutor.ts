import { RequestError, toRequestError } from './requestError'
import type { HttpRequest, HttpTransport, TransportResponse } from './transport'

export interface RequestPolicy {
  /** 遥测与日志用的请求标识，例如 'ai.chat'。 */
  label: string
  /** 单次尝试的总时限（含读取响应体）；null 表示由传输层或后端自行限时。 */
  timeoutMs: number | null
  maxAttempts?: number
  backoffBaseMs?: number
  isRetryableStatus?(status: number): boolean
}

export interface RequestAttemptFailed {
  label: string
  attempt: number
  error: RequestError
}

/** 请求遥测端口；事件名由调用方绑定到自己的日志作用域。 */
export interface RequestTelemetrySink {
  attemptFailed(event: RequestAttemptFailed): void
  completed(event: { label: string; attempt: number }): void
}

export interface RequestExecution<T> {
  request: HttpRequest
  transport: HttpTransport
  policy: RequestPolicy
  /** 调用方取消信号，传给传输与消费，并中断退避。 */
  signal?: AbortSignal
  consume(response: TransportResponse, signal: AbortSignal): Promise<T>
}

const DEFAULT_MAX_ATTEMPTS = 1
const DEFAULT_BACKOFF_BASE_MS = 600
const MAX_BACKOFF_MS = 10_000

/** 429 / 5xx 属于可重试的瞬时状态。 */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw toRequestError(signal.reason, { callerAborted: true })
}

function throwIfTimedOut(signal: AbortSignal, retryable: boolean): void {
  if (signal.aborted) throw new RequestError('timeout', '请求超时', { cause: signal.reason, retryable })
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfCancelled(signal)
  return new Promise((resolve, reject) => {
    function abort() {
      clearTimeout(timer)
      reject(toRequestError(signal?.reason, { callerAborted: true }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/**
 * 统一的请求执行策略：超时、重试、取消与失败分类。
 *
 * 每次尝试都持有独立的超时信号；重试只发生在「尚未开始消费响应」的阶段，
 * 或消费者主动抛出可重试错误时。消费阶段的错误由消费者决定是否可重试。
 */
export class RequestExecutor {
  constructor(private readonly telemetry?: RequestTelemetrySink) {}

  async run<T>(execution: RequestExecution<T>): Promise<T> {
    const { request, transport, policy, signal: callerSignal, consume } = execution
    const maxAttempts = Math.max(1, policy.maxAttempts ?? DEFAULT_MAX_ATTEMPTS)
    const backoffBase = policy.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS
    const retryableStatus = policy.isRetryableStatus ?? isRetryableStatus

    for (let attempt = 1; ; attempt++) {
      throwIfCancelled(callerSignal)
      const controller = new AbortController()
      const abortAttempt = () => controller.abort()
      const timer = policy.timeoutMs === null ? null : setTimeout(abortAttempt, policy.timeoutMs)
      callerSignal?.addEventListener('abort', abortAttempt, { once: true })

      try {
        const response = await transport.send(request, controller.signal)
        throwIfCancelled(callerSignal)
        throwIfTimedOut(controller.signal, true)
        if (!response.ok && retryableStatus(response.status) && attempt < maxAttempts) {
          throw new RequestError('http', `HTTP ${response.status}`, {
            status: response.status,
            retryable: true,
          })
        }

        const result = await consume(response, controller.signal)
        throwIfCancelled(callerSignal)
        // 消费方可能已经向界面交付结果，此时超时不能重放这次请求。
        throwIfTimedOut(controller.signal, false)
        this.telemetry?.completed({ label: policy.label, attempt })
        return result
      } catch (cause) {
        const error = toRequestError(cause, {
          callerAborted: callerSignal?.aborted === true,
          attemptTimedOut: controller.signal.aborted,
        })
        if (error.kind === 'cancelled' || !error.retryable || attempt >= maxAttempts) throw error
        this.telemetry?.attemptFailed({ label: policy.label, attempt, error })
      } finally {
        if (timer !== null) clearTimeout(timer)
        callerSignal?.removeEventListener('abort', abortAttempt)
      }

      // 关闭重试前未消费的响应体，再进入可取消的退避。
      abortAttempt()
      await waitForRetry(Math.min(backoffBase * attempt, MAX_BACKOFF_MS), callerSignal)
    }
  }
}
