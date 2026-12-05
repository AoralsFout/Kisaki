/**
 * 组合根负责安装每个窗口的监听器，并把对话与会话的协作者交给对应的 Store。
 * 对话对象图按 Pinia 实例装配。会话文件在调用 SessionStore.init() 时读取。
 */
import type { Pinia } from 'pinia'
import { createLogger } from './utils/logger'
import type { ApprovalGateway } from './application/tools/approvalGateway'
import type {
  ConversationSession,
  ConversationSessionPorts,
} from './application/conversation/conversationSession'
import type { SessionServiceAssembly, SessionServiceInputs } from './application/session/sessionServiceAssembly'
import type { ChatContextModelContext } from './infrastructure/conversation/chatContextModelContext'

const log = createLogger('Composition')

/** 批准请求的等待上限；与迁移前 `stores/chat.ts` 的常量同值。 */
const CONFIRM_TIMEOUT_MS = 5 * 60 * 1000

/**
 * 新路径的对象图：解析后的端口集合，以及由它构造出的回合编排器。
 * 端口集合是装配的唯一事实来源；外部只通过这里的 `session` 驱动回合。
 */
export interface ConversationAssembly {
  ports: ConversationSessionPorts
  session: ConversationSession
  /** 模型上下文端口实现；整体替换（清空对话、切换会话、配置变更）需要它端口之外的方法。 */
  context: ChatContextModelContext
  /**
   * 批准网关；组合根持有，回合只经工具执行端口拿到「有没有待批准请求」这个布尔量。
   * 待批准请求本身与用户的决策仍走网关自己的订阅，展示层需要它来渲染批准卡。
   */
  approvalGateway: ApprovalGateway
}

/** 逐端口替换入口：缺省全部用真机适配器，测试用它把某条缝换成假实现。 */
export type ConversationPortOverrides = Partial<Omit<ConversationSessionPorts, 'context'>> & {
  /** 上下文只接受具体适配器：对象图对外还要暴露它端口之外的整体替换方法。 */
  context?: ChatContextModelContext
}

const applicationAssemblies = new WeakMap<Pinia, Promise<ConversationAssembly>>()
let windowServicesInstalled = false

/**
 * 装配对话切片的完整对象图。
 *
 * 用动态 import 取适配器，与既有的 installer 安装同一风格：组合根本身不把适配器链拉进首帧。
 * 端口缺一即由 ConversationSession 构造失败，不会静默空转。
 */
export async function composeConversationAssembly(
  pinia: Pinia,
  overrides: ConversationPortOverrides = {},
): Promise<ConversationAssembly> {
  const [
    { ConversationSession },
    { SystemConversationClock },
    { BrowserNetworkProbe },
    { AiConversationTranslator },
    { ChatContextModelContext },
    { AiModelClient },
    { CharacterStoreSource },
    { CharacterStoreToolRuntimePort },
    { TtsOrchestratorVoicePort },
    { ttsPlaybackOrchestrator },
    { AgentServiceToolCatalog },
    { I18nConversationTexts },
    { ToolExecutionCoordinatorFactory },
    { ApprovalGateway },
    { SessionStoreChatSessionPort },
  ] = await Promise.all([
    import('./application/conversation/conversationSession'),
    import('./infrastructure/conversation/systemConversationClock'),
    import('./infrastructure/conversation/browserNetworkProbe'),
    import('./infrastructure/conversation/aiConversationTranslator'),
    import('./infrastructure/conversation/chatContextModelContext'),
    import('./infrastructure/conversation/aiModelClient'),
    import('./infrastructure/conversation/characterStoreSource'),
    import('./infrastructure/character/characterStoreToolRuntime'),
    import('./infrastructure/conversation/ttsOrchestratorVoicePort'),
    import('./tts/orchestrator'),
    import('./infrastructure/conversation/agentToolCatalog'),
    import('./infrastructure/conversation/i18nConversationTexts'),
    import('./infrastructure/conversation/toolExecutionCoordinatorFactory'),
    import('./application/tools/approvalGateway'),
    import('./infrastructure/conversation/sessionStoreChatSessionPort'),
  ])

  const sessionPort = overrides.session ?? new SessionStoreChatSessionPort(pinia)
  const context = overrides.context ?? new ChatContextModelContext(
    undefined,
    compaction => {
      const sessionId = sessionPort.currentSessionId()
      void sessionPort.compactContext({
        sessionId,
        summary: compaction.summary,
        summarizedRounds: compaction.summarizedRounds,
      }).catch(error => {
        // 模型上下文端口是同步的，裁剪事实只能异步落库；失败不应反向打断当前模型请求，
        // 但自定义端口的拒绝仍必须被消费，避免产生未处理的 Promise rejection。
        log.error('composition.context_compaction_failed', '实时上下文摘要落库失败', error, {
          session_id: sessionId,
          summarized_rounds: compaction.summarizedRounds,
        })
      })
    },
  )
  // 批准网关由组合根持有；回合只经工具执行端口的 subscribeApproval 拿到待决布尔量，
  // 待批准请求的值仍归网关自己的订阅。超时按既有语义自动拒绝。
  const approvalGateway = new ApprovalGateway(CONFIRM_TIMEOUT_MS, request => {
    log.warn('composition.approval_timeout', `工具批准超时，自动拒绝：${request.toolName}`, undefined, {
      tool_name: request.toolName,
      approval_kind: request.kind,
      confirm_timeout_ms: CONFIRM_TIMEOUT_MS,
    })
  })

  const characterRuntime = new CharacterStoreToolRuntimePort(pinia)
  const ports: ConversationSessionPorts = {
    model: overrides.model ?? new AiModelClient(),
    translate: overrides.translate ?? new AiConversationTranslator(),
    character: overrides.character ?? new CharacterStoreSource(characterRuntime),
    context,
    session: sessionPort,
    tools: overrides.tools ?? new AgentServiceToolCatalog(),
    toolExecution: overrides.toolExecution ?? new ToolExecutionCoordinatorFactory(approvalGateway),
    voice: overrides.voice ?? new TtsOrchestratorVoicePort(ttsPlaybackOrchestrator),
    clock: overrides.clock ?? new SystemConversationClock(),
    network: overrides.network ?? new BrowserNetworkProbe(),
    texts: overrides.texts ?? new I18nConversationTexts(),
  }

  return { ports, session: new ConversationSession(ports), context, approvalGateway }
}

/**
 * 装配会话服务：真机 Tauri 仓储优先，不可用时降级为易失的内存仓储。
 *
 * 适配器选择声明在组合根，SessionStore 只消费结果 —— 它不再知道有几种仓储实现。
 * 降级与否要等 initialize() 真正读过文件才知道（浏览器预览没有 Tauri 命令通道、
 * v2 文件损坏都在这时暴露），因此这里保留与迁移前逐字相同的 try/catch 顺序。
 */
export async function assembleSessionService(inputs: SessionServiceInputs): Promise<SessionServiceAssembly> {
  const [
    { SessionApplicationService },
    { TauriSessionRepository },
    { MemorySessionRepository },
  ] = await Promise.all([
    import('./application/session/sessionApplicationService'),
    import('./infrastructure/session/tauriSessionRepository'),
    import('./infrastructure/session/memorySessionRepository'),
  ])

  const service = new SessionApplicationService({
    repository: new TauriSessionRepository(),
    now: inputs.now,
    nextId: inputs.nextId,
  })
  try {
    await service.initialize('新对话')
    return { service, degraded: false }
  } catch (error) {
    // 浏览器预览没有 Tauri 命令通道。此处保留易失的 v2 文档；
    // 绝不读取或改写旧版会话格式。
    log.warn('session.persistence_unavailable', '会话文件接口不可用，使用内存会话', error)
    const fallback = new SessionApplicationService({
      repository: new MemorySessionRepository(),
      now: inputs.now,
      nextId: inputs.nextId,
    })
    await fallback.initialize('新对话')
    return { service: fallback, degraded: true }
  }
}

/** 同一 Pinia 的并发调用等待同一份装配。 */
export function composeApplication(pinia: Pinia): Promise<ConversationAssembly> {
  const existing = applicationAssemblies.get(pinia)
  if (existing) return existing

  const pending = initializeApplication(pinia).catch(error => {
    applicationAssemblies.delete(pinia)
    throw error
  })
  applicationAssemblies.set(pinia, pending)
  return pending
}

async function initializeApplication(pinia: Pinia): Promise<ConversationAssembly> {
  const [
    { initTools },
    { installLocalSettingsBridge },
    { installMotionPreferenceSync },
    { installTtsPlaybackTelemetry },
    { configureChatConversation },
    { setSessionServiceFactory },
    conversation,
  ] = await Promise.all([
    import('./agent'),
    import('./infrastructure/settings/localSettingsStore'),
    import('./utils/motionPreference'),
    import('./tts/orchestrator'),
    import('./stores/chat'),
    import('./stores/session'),
    composeConversationAssembly(pinia),
  ])

  if (!windowServicesInstalled) {
    initTools()
    installLocalSettingsBridge()
    installMotionPreferenceSync()
    installTtsPlaybackTelemetry()
    windowServicesInstalled = true
  }

  setSessionServiceFactory(assembleSessionService)
  configureChatConversation(pinia, conversation)
  log.debug('composition.ready.debug', '应用组合完成')
  return conversation
}
