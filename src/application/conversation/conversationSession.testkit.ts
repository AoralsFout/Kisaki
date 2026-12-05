/**
 * ConversationSession 的手写假端口。
 *
 * 回合的环境依赖全部经构造注入，所以测试不需要 Pinia、不需要 mock 整个 AI 模块，
 * 也不需要手工拼一个 11 方法的端口字面量 —— 这里的每个假端口都只实现它自己那条缝。
 *
 * 假端口同时记录「发生了什么」与「以什么顺序发生」，让行为断言不必去读日志缓冲区。
 */
import { ApprovalGateway } from '../tools/approvalGateway'
import { ToolExecutionCoordinator } from '../tools/toolExecutionCoordinator'
import { ConversationSession } from './conversationSession'

import type { ContextStats } from '../../ai/context'
import type { ToolCharacterRuntimePort } from '../../domain/tools/ports'
import type { ChatMessage as ConversationModelMessage } from '../../ai/types'
import type { ToolCall, ToolCatalogContext, ToolDefinition, ToolResult } from '../../domain/tools/contracts'
import type { ToolExecutionContext, ToolExecutionPolicy } from '../../domain/tools/ports'
import type { ModelContextMessage, ModelHistoryCompaction, ModelHistoryStats } from '../../domain/conversation/events'
import type { ConversationImage } from '../../domain/conversation/modelMessageContent'
import type { CommitAssistantMessage, ReviseAssistantMessage } from './assistantMessageCoordinator'
import type {
  ConversationApprovalListener,
  ConversationCharacterSource,
  ConversationCharacterState,
  ConversationClock,
  ConversationIdKind,
  ConversationModelClient,
  ConversationModelContext,
  ConversationModelRequest,
  ConversationNetworkProbe,
  ConversationSessionOptions,
  ConversationSessionPorts,
  ConversationTexts,
  ConversationToolCatalog,
  ConversationToolExecutionPort,
  ConversationToolRoundHooks,
  ConversationTranslateContext,
  ConversationTranslator,
  ConversationVoicePort,
  ConversationVoiceRequest,
} from './conversationSession'
import type { RawModelTurn } from './modelTurnInterpreter'
import type { ProtocolToolCall } from './toolCallBatch'

/** 一次模型调用的脚本：固定结果，或按请求临时决定。 */
export type TurnScript = RawModelTurn | ((request: ConversationModelRequest) => RawModelTurn | Promise<RawModelTurn>)

/** 可手动兑现的 Promise，用来制造「请求还在途中」的时机。 */
export function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(next => { resolve = next })
  return { promise, resolve }
}

/** 一个原生的动作工具调用。 */
export function actionCall(name: string, id = `action-${name}`): ProtocolToolCall {
  return { id, type: 'function', function: { name, arguments: '{}' } }
}

/** 一个原生的 say 调用；`extra` 是同批执行的动作工具。 */
export function sayTurn(id: string, args: { voice?: string; display?: string }, extra: ProtocolToolCall[] = []): RawModelTurn {
  return {
    type: 'tools',
    calls: [
      ...extra,
      { id, type: 'function', function: { name: 'say', arguments: JSON.stringify(args) } },
    ],
  }
}

/** 一个需要走翻译兜底的 say：voice 含下划线，本地归一化一定放弃。 */
export const UNRESOLVED_VOICE = 'hello_world'

/** 只对第一次调用要求批准的策略，供批准生命周期测试复用。 */
export function approvalPolicyOnlyFirstTime(decisions: readonly ('allow' | 'allow-session' | 'reject')[]): {
  prepare: ToolExecutionPolicy['prepare']
  requested: () => number
} {
  let remaining = 1
  let requested = 0
  return {
    prepare: async call => {
      if (remaining-- <= 0) return { call }
      requested++
      return {
        call,
        approval: {
          id: `approval-${requested}`,
          toolName: call.name,
          args: call.arguments,
          kind: 'file',
          path: 'notes.txt',
          allowedDecisions: decisions,
        },
      }
    },
    requested: () => requested,
  }
}

/** 一批不含 say 的动作工具调用。 */
export function actionTurn(name: string, id = `action-${name}`): RawModelTurn {
  return {
    type: 'tools',
    calls: [{ id, type: 'function', function: { name, arguments: '{}' } }],
  }
}

/** 一张工具输出图片；体积可调，用来触发单轮图片上限。 */
export function toolImage(id: string, size = 1024): ConversationImage {
  return { id, name: `${id}.png`, mimeType: 'image/png', size, dataUrl: `data:image/png;base64,${id}` }
}

/** 一个工具结果，默认成功。 */
export function toolResult(name: string, overrides: Partial<ToolResult> = {}): ToolResult {
  return { role: 'tool', tool_call_id: `action-${name}`, content: `${name} 完成`, ok: true, ...overrides }
}

/**
 * 把翻译挂在半途，并记录后台语音准备拿到的那一个中止信号。
 *
 * 「后台语音准备是否越界」只能靠它观察：断言交给翻译的信号被中止、以及之后
 * 没有回填与播放，而不是去读日志缓冲区。
 */
export function gatedVoiceTranslation(h: ConversationHarness): {
  gate: { promise: Promise<void>; resolve: (value: void) => void }
  signal: () => AbortSignal | undefined
} {
  const gate = deferred()
  let signal: AbortSignal | undefined
  h.translate.handler = async (text, targetLang, context) => {
    signal = context.signal
    await gate.promise
    return `${targetLang}:${text}`
  }
  return { gate, signal: () => signal }
}

// ─── 单个端口 ──────────────────────────────────────────

export class FakeClock implements ConversationClock {
  private tick = 0
  private readonly sequences = new Map<ConversationIdKind, number>()

  now(): number { return 1_700_000_000_000 + this.tick++ }
  monotonic(): number { return this.tick++ }

  nextId(kind: ConversationIdKind): string {
    const next = (this.sequences.get(kind) ?? 0) + 1
    this.sequences.set(kind, next)
    return `${kind}-${next}`
  }
}

export class FakeModelClient implements ConversationModelClient {
  readonly requests: ConversationModelRequest[] = []
  ready = true
  model = 'fake-model'
  private readonly script: TurnScript[] = []

  configuration() { return { ready: this.ready, model: this.model } }

  enqueue(...turns: TurnScript[]): void { this.script.push(...turns) }

  async call(request: ConversationModelRequest): Promise<RawModelTurn> {
    this.requests.push(request)
    const turn = this.script.shift()
    if (!turn) throw new Error(`FakeModelClient 没有为第 ${this.requests.length} 次调用准备轮次结果`)
    return typeof turn === 'function' ? turn(request) : turn
  }
}

export class FakeTranslator implements ConversationTranslator {
  readonly calls: { text: string; targetLang: string; context: ConversationTranslateContext }[] = []
  /** 默认译文带目标语言前缀，便于断言「翻译确实被调用过」。 */
  handler: ConversationTranslator['translate'] =
    async (text, targetLang) => `${targetLang}:${text}`

  translate(text: string, targetLang: string, context: ConversationTranslateContext): Promise<string> {
    this.calls.push({ text, targetLang, context })
    return this.handler(text, targetLang, context)
  }
}

export class FakeCharacterSource implements ConversationCharacterSource {
  readonly characterRuntime: ToolCharacterRuntimePort = {
    state: () => ({ identity: null, data: null, render: null, look: null, capabilities: null }),
    setLook: () => false,
    setScreenPose: () => false,
    playMotion: async () => false,
  }

  value: ConversationCharacterState = {
    identity: { id: 'char-1', name: '小明' },
    persona: '小明',
    voice: 'voice-1',
    voiceLanguage: 'ja-JP',
    displayLanguage: 'zh-CN',
    render: 'illustration',
    data: null,
    capabilities: null,
  }

  state(): ConversationCharacterState { return this.value }

  runtime(): ToolCharacterRuntimePort { return this.characterRuntime }
}

export class FakeModelContext implements ConversationModelContext {
  readonly conversation: ConversationModelMessage[] = []
  readonly userMessages: { text: string; images: readonly ConversationImage[] }[] = []
  readonly toolCallLog: ProtocolToolCall[][] = []
  readonly toolResultLog: { callId: string; content: string }[] = []
  readonly toolImageLog: { toolCallIds: string; images: readonly ConversationImage[] }[] = []
  readonly requestedTools: ToolDefinition[][] = []
  private readonly assistantMessageCallIds = new Map<string, string>()
  statsValue: ContextStats = {
    estimatedTokens: 42,
    maxContextTokens: 1000,
    toolDefinitionTokens: 7,
    messageCount: 0,
    summarizedRounds: 0,
    prunedMessages: 0,
    utilization: 0.042,
  }

  messages(tools: readonly ToolDefinition[]): readonly ConversationModelMessage[] {
    this.requestedTools.push([...tools])
    return [...this.conversation]
  }

  addUserMessage(text: string, images: readonly ConversationImage[]): void {
    this.userMessages.push({ text, images })
    this.conversation.push({ role: 'user', content: text })
  }

  addToolCalls(calls: readonly ProtocolToolCall[], visibleText?: string): void {
    this.toolCallLog.push([...calls])
    this.conversation.push({
      role: 'assistant',
      content: visibleText ?? '',
      tool_calls: calls.map(call => ({ ...call })),
    })
  }

  addToolResult(callId: string, content: string): void {
    this.toolResultLog.push({ callId, content })
    this.conversation.push({ role: 'tool', tool_call_id: callId, content })
  }

  addToolImages(toolCallIds: string, images: readonly ConversationImage[]): void {
    this.toolImageLog.push({ toolCallIds, images: [...images] })
  }

  bindAssistantMessage(messageId: string): void {
    let message: ConversationModelMessage | undefined
    for (const item of [...this.conversation].reverse()) {
      if (item.role === 'user') break
      if (item.role === 'assistant') {
        message = item
        break
      }
    }
    const call = message?.tool_calls
      ? [...message.tool_calls].reverse().find(item => (
        item.function.name === 'say'
        && ![...this.assistantMessageCallIds.values()].includes(item.id)
      ))
      : undefined
    if (call) this.assistantMessageCallIds.set(messageId, call.id)
  }

  reviseAssistantMessage(messageId: string, revision: { display?: string; voice?: string }): void {
    const callId = this.assistantMessageCallIds.get(messageId)
    const message = this.conversation.find(item => item.role === 'assistant' && item.tool_calls?.some(call => call.id === callId))
    const call = message?.tool_calls?.find(item => item.id === callId)
    if (!call) return
    const args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
    call.function.arguments = JSON.stringify({
      ...args,
      ...(revision.display !== undefined ? { display: revision.display } : {}),
      ...(revision.voice !== undefined ? { voice: revision.voice } : {}),
    })
  }

  stats(): ContextStats { return { ...this.statsValue } }
}

export class FakeChatSessionPort {
  /** 会话事实的提交顺序；断言 §U 的顺序依赖时读它。 */
  readonly events: string[] = []
  readonly accepted: { sessionId: string; messageId: string; text: string; images: readonly ConversationImage[] }[] = []
  readonly recordedCalls: { sessionId: string; stepId: string; calls: readonly unknown[]; visibleText?: string }[] = []
  readonly recordedResults: { sessionId: string; callId: string; content: string; status: string; code?: string }[] = []
  readonly assistantMessages: CommitAssistantMessage[] = []
  readonly revisions: ReviseAssistantMessage[] = []

  sessionId = 'session-1'
  workspace: string | null = 'workspace-1'
  modelProjection: ModelContextMessage[] = []
  modelSummarizedRounds = 0
  acceptResult = true
  /** 工具调用 / 工具结果 / 修订的写入结果；false 用来测「写入失败」分支。 */
  toolCallsResult = true
  toolResultResult = true
  reviseResult = true
  /** 让 acceptUserMessage 挂在半途，用于观察「守卫失败时副作用已发生」。 */
  acceptGate: Promise<void> | null = null
  checkpointError: unknown = null

  private readonly chatSessionPort: import('./chatSessionPort').ChatSessionPort = {
    currentSessionId: () => this.currentSessionId(),
    workspaceGrantId: () => this.workspaceGrantId(),
    modelHistory: () => ({
      projection: this.modelProjection,
      summarizedRounds: this.modelSummarizedRounds,
    }),
    acceptUserMessage: message => this.acceptUserMessage(message),
    recordToolCalls: step => this.recordToolCalls(step),
    recordToolResult: result => this.recordToolResult(result),
    commitAssistantMessage: message => this.commitAssistantMessage(message),
    reviseAssistantMessage: message => this.reviseAssistantMessage(message),
    compactContext: compaction => this.compactContext(compaction),
    beginCheckpoint: (sessionId, messageId) => this.beginCheckpoint(sessionId, messageId),
    backupFile: (sessionId, checkpointId, path) => this.backupFile(sessionId, checkpointId, path),
    markCheckpointFiles: (sessionId, checkpointId) => this.markCheckpointFiles(sessionId, checkpointId),
    clearConversation: sessionId => this.clearConversation(sessionId),
  }

  /** 供 ConversationSessionPorts.session 使用的完整端口。 */
  asPort(): import('./chatSessionPort').ChatSessionPort { return this.chatSessionPort }

  currentSessionId(): string { return this.sessionId }
  workspaceGrantId(): string | null { return this.workspace }

  modelHistory(): { projection: readonly ModelContextMessage[] } & ModelHistoryStats {
    return { projection: this.modelProjection, summarizedRounds: this.modelSummarizedRounds }
  }

  async acceptUserMessage(message: {
    sessionId: string
    messageId: string
    text: string
    images: ConversationImage[]
  }): Promise<boolean> {
    this.events.push(`accept:${message.messageId}`)
    this.accepted.push({ ...message, images: [...message.images] })
    if (this.acceptGate) await this.acceptGate
    return this.acceptResult
  }

  async beginCheckpoint(_sessionId: string, messageId: string): Promise<string> {
    this.events.push(`checkpoint:${messageId}`)
    if (this.checkpointError) throw this.checkpointError
    return messageId
  }

  async recordToolCalls(step: {
    sessionId: string
    stepId: string
    calls: readonly unknown[]
    visibleText?: string
  }): Promise<boolean> {
    this.events.push(`toolCalls:${step.stepId}`)
    this.recordedCalls.push({ ...step, calls: [...step.calls] })
    return this.toolCallsResult
  }

  async recordToolResult(result: {
    sessionId: string
    callId: string
    content: string
    status: 'succeeded' | 'failed' | 'rejected'
    code?: string
  }): Promise<boolean> {
    this.events.push(`toolResult:${result.callId}:${result.status}`)
    this.recordedResults.push({ ...result })
    return this.toolResultResult
  }

  async commitAssistantMessage(message: CommitAssistantMessage): Promise<string | null> {
    this.events.push(`assistant:${message.source}`)
    this.assistantMessages.push(message)
    return `assistant-message-${this.assistantMessages.length}`
  }

  async reviseAssistantMessage(message: ReviseAssistantMessage): Promise<boolean> {
    this.events.push(`revise:${message.messageId}`)
    this.revisions.push(message)
    return this.reviseResult
  }

  async compactContext(compaction: { sessionId: string } & ModelHistoryCompaction): Promise<boolean> {
    this.events.push(`compact:${compaction.summary}`)
    return compaction.sessionId === this.sessionId
  }

  async backupFile(_sessionId: string, _checkpointId: string, path: string): Promise<void> {
    this.events.push(`backup:${path}`)
  }

  async markCheckpointFiles(_sessionId: string, checkpointId: string): Promise<void> {
    this.events.push(`markCheckpoint:${checkpointId}`)
  }

  async clearConversation(sessionId: string): Promise<void> {
    this.events.push(`clear:${sessionId}`)
  }
}

export class FakeToolCatalog implements ConversationToolCatalog {
  readonly contexts: ToolCatalogContext[] = []
  readonly extracted: string[] = []
  toolDefinitions: ToolDefinition[] = [
    { type: 'function', function: { name: 'read_file', description: '读取文件', parameters: { type: 'object', properties: {} } } },
  ]
  /** 文本兜底路径的提取结果；默认不识别任何文本调用。 */
  textToolCalls: ToolCall[] = []
  /** 剥离文本工具调用后的用户可见正文；null 表示原样返回。 */
  strippedText: string | null = null

  definitions(context: ToolCatalogContext): ToolDefinition[] {
    this.contexts.push(context)
    return this.toolDefinitions
  }

  extractTextToolCalls(text: string): ToolCall[] {
    this.extracted.push(text)
    return this.textToolCalls
  }

  stripTextToolCalls(text: string): string { return this.strippedText ?? text }
}

export class FakeToolExecutionPort implements ConversationToolExecutionPort {
  /** 网关默认沿用 5 分钟超时；要观察超时路径的测试可以传一个更短的。 */
  constructor(readonly gateway: ApprovalGateway = new ApprovalGateway()) {}

  readonly executed: ToolCall[] = []
  readonly checkpointed: string[] = []
  /** 每次策略调用收到的执行上下文；用于断言「本会话自动允许」是否生效。 */
  readonly contexts: ToolExecutionContext[] = []
  /** 每个工具名的脚本化结果；未登记即成功。 */
  readonly results = new Map<string, ToolResult>()
  /** 默认策略：无批准、无检查点。 */
  prepare: ToolExecutionPolicy['prepare'] = async call => ({ call })
  /** 最近一次 create 绑定的回合钩子。 */
  hooks: ConversationToolRoundHooks | null = null
  sessionApprovals = 0

  /** 与真适配器同形：把网关的待批准请求折叠成「待决与否」的布尔量。 */
  subscribeApproval(listener: ConversationApprovalListener): () => void {
    return this.gateway.subscribe(request => listener(request !== null))
  }

  create(round: ConversationToolRoundHooks): ToolExecutionCoordinator {
    this.hooks = round
    return new ToolExecutionCoordinator({
      approvalGateway: this.gateway,
      policy: {
        prepare: (call, context) => {
          this.contexts.push({ ...context })
          return this.prepare(call, context)
        },
      },
      execute: async (call, _context) => {
        this.executed.push(call)
        return this.results.get(call.name)
          ?? { role: 'tool', tool_call_id: call.id, content: `${call.name} 完成`, ok: true }
      },
      checkpoint: async path => {
        this.checkpointed.push(path)
        await round.checkpoint(path)
      },
      onCheckpointError: round.onCheckpointError,
      onSessionApproval: () => {
        this.sessionApprovals++
        round.onSessionApproval?.()
      },
    })
  }
}

export class FakeVoicePort implements ConversationVoicePort {
  readonly played: ConversationVoiceRequest[] = []
  readonly cancelled: { reason: string; resetDedupe: boolean }[] = []

  play(request: ConversationVoiceRequest): void { this.played.push({ ...request }) }

  cancel(reason: string, resetDedupe = false): void {
    this.cancelled.push({ reason, resetDedupe })
  }
}

export class FakeNetworkProbe implements ConversationNetworkProbe {
  online = true
  isOnline(): boolean { return this.online }
}

/** 文案固定成可断言的标记，避免测试依赖真实语言包。 */
export const FAKE_TEXTS: ConversationTexts = {
  imageOnlyPrompt: () => '[仅图片]',
  networkOff: () => '[网络不可用]',
  apiNotConfigured: () => '[API 未配置]',
  error: msg => `[错误] ${msg}`,
  done: () => '[没有可交付的回复]',
}

// ─── 组合 ──────────────────────────────────────────────

export interface ConversationHarness {
  session: ConversationSession
  clock: FakeClock
  model: FakeModelClient
  translate: FakeTranslator
  character: FakeCharacterSource
  context: FakeModelContext
  facts: FakeChatSessionPort
  catalog: FakeToolCatalog
  toolExecution: FakeToolExecutionPort
  voice: FakeVoicePort
  network: FakeNetworkProbe
  texts: ConversationTexts
  ports: ConversationSessionPorts
}

/** 装配一套假端口并把它们接成 ConversationSession。 */
export function createConversationHarness(
  options: ConversationSessionOptions = {},
  overrides: Partial<ConversationSessionPorts> = {},
): ConversationHarness {
  const clock = new FakeClock()
  const model = new FakeModelClient()
  const translate = new FakeTranslator()
  const character = new FakeCharacterSource()
  const context = new FakeModelContext()
  const facts = new FakeChatSessionPort()
  const catalog = new FakeToolCatalog()
  const toolExecution = new FakeToolExecutionPort()
  const voice = new FakeVoicePort()
  const network = new FakeNetworkProbe()
  const texts = FAKE_TEXTS

  const ports: ConversationSessionPorts = {
    model,
    translate,
    character,
    context,
    session: facts.asPort(),
    tools: catalog,
    toolExecution,
    voice,
    clock,
    network,
    texts,
    ...overrides,
  }

  return {
    session: new ConversationSession(ports, options),
    clock,
    model,
    translate,
    character,
    context,
    facts,
    catalog,
    toolExecution,
    voice,
    network,
    texts,
    ports,
  }
}
