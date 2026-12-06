import type { ApprovalDecision, ApprovalRequest } from '../../domain/tools/ports'
export type {
  ApprovalDecision,
  ApprovalKind,
  ApprovalRequest,
  CommandApprovalRequest,
  FileApprovalRequest,
  ScreenCaptureApprovalRequest,
} from '../../domain/tools/ports'

type ApprovalOutcome = ApprovalDecision | 'revoked'

type ApprovalListener = (request: ApprovalRequest | null) => void

interface PendingApproval {
  request: ApprovalRequest
  finish: (decision: ApprovalOutcome) => void
}

/**
 * 负责一次用户审批请求的完整生命周期。它有意与框架解耦：
 * UI 状态只是通过 subscribe() 暴露出来的投影。
 */
export class ApprovalGateway {
  private pending: PendingApproval | null = null
  private readonly listeners = new Set<ApprovalListener>()

  constructor(
    private readonly timeoutMs = 5 * 60 * 1000,
    private readonly onTimeout: (request: ApprovalRequest) => void = () => {},
  ) {}

  current(): ApprovalRequest | null {
    return this.pending?.request ?? null
  }

  subscribe(listener: ApprovalListener): () => void {
    this.listeners.add(listener)
    listener(this.current())
    return () => this.listeners.delete(listener)
  }

  request(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalOutcome> {
    this.rejectPending()
    if (signal.aborted) return Promise.resolve('reject')

    return new Promise(resolve => {
      let settled = false
      const finish = (decision: ApprovalOutcome) => {
        if (settled) return
        settled = true
        clearTimeout(timeoutId)
        signal.removeEventListener('abort', onAbort)
        if (this.pending?.finish === finish) {
          this.pending = null
          this.publish()
        }
        resolve(decision)
      }
      const onAbort = () => finish('reject')
      const timeoutId = setTimeout(() => {
        this.onTimeout(request)
        finish('reject')
      }, this.timeoutMs)

      this.pending = { request, finish }
      signal.addEventListener('abort', onAbort, { once: true })
      this.publish()
    })
  }

  resolve(decision: ApprovalDecision): boolean {
    const pending = this.pending
    if (!pending || !pending.request.allowedDecisions.includes(decision)) return false
    pending.finish(decision)
    return true
  }

  rejectPending(): void {
    this.pending?.finish('reject')
  }

  revokePending(): void {
    this.pending?.finish('revoked')
  }

  private publish(): void {
    const request = this.current()
    for (const listener of this.listeners) listener(request)
  }
}
