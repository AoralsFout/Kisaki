/**
 * 组合根集成测试。
 *
 * 只证明两件事：组合根装配出的对话回合真的可用；缺装配时立刻失败，
 * 而不是静默空转（spec user story 26）。逐轮行为由 conversationSession.test.ts 与 #19 负责。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { SAY_TOOL_NAME } from './domain/tools/say'
import { ConversationSession, type ConversationSessionPorts } from './application/conversation/conversationSession'
import type { ConversationModelClient } from './application/conversation/conversationSession'
import type { ConversationVoiceRequest } from './application/conversation/conversationSession'
import type { ProtocolToolCall } from './application/conversation/toolCallBatch'
import { composeApplication, composeConversationAssembly, type ConversationAssembly } from './compositionRoot'
import { useChatStore } from './stores/chat'
import { useSessionStore } from './stores/session'
import { setToolSettingEnabled } from './agent/toolPolicy'

const { invokeMock, isTauriWebView } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriWebView: vi.fn(() => true),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
vi.mock('./infrastructure/tauriEnvironment', () => ({ isTauriWebView }))

/** 11 个端口的名字，与 ConversationSessionPorts 的键一一对应。 */
const PORT_NAMES: readonly (keyof ConversationSessionPorts)[] = [
  'model',
  'translate',
  'character',
  'context',
  'session',
  'tools',
  'toolExecution',
  'voice',
  'clock',
  'network',
  'texts',
]

/** 一条 say 回合的脚本化模型：不碰网络，只回一个 say 调用。 */
function scriptedModel(): ConversationModelClient {
  const call: ProtocolToolCall = {
    id: 'say-1',
    type: 'function',
    function: {
      name: SAY_TOOL_NAME,
      arguments: JSON.stringify({ voice: 'hello', display: 'hello' }),
    },
  }
  return {
    configuration: () => ({ ready: true, model: 'composition-test' }),
    call: async () => ({ type: 'tools', calls: [call] }),
  }
}

describe('组合根装配', () => {
  let pinia: Pinia
  let assembly: ConversationAssembly

  beforeEach(async () => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    invokeMock.mockReset()
    invokeMock.mockImplementation((command: string) => {
      if (command === 'sessions_v2_load') return Promise.resolve(null)
      return Promise.resolve()
    })
    assembly = await composeApplication(pinia)
  })

  it('桌面读取失败后保留文件，用户重试才重新读取', async () => {
    const store = useSessionStore(pinia)
    invokeMock.mockRejectedValueOnce(new Error('无法读取会话'))

    await expect(store.init()).rejects.toThrow('无法读取会话')
    expect(store.ready).toBe(false)
    expect(store.persistError).toBe(true)
    expect(invokeMock.mock.calls.filter(([command]) => command.startsWith('sessions_v2_')))
      .toEqual([['sessions_v2_load']])

    await store.init()
    expect(store.ready).toBe(true)
    expect(store.persistError).toBe(false)
    expect(invokeMock).toHaveBeenCalledWith('sessions_v2_save', expect.anything())
  })

  it('仅浏览器预览直接使用内存会话', async () => {
    isTauriWebView.mockReturnValueOnce(false)
    const store = useSessionStore(pinia)

    await store.init()

    expect(store.ready).toBe(true)
    expect(store.currentSessionId).toBeTruthy()
    expect(invokeMock.mock.calls.some(([command]) => command.startsWith('sessions_v2_'))).toBe(false)
  })

  it('全局截图权限关闭后撤销组合根的待确认请求', async () => {
    setToolSettingEnabled('screenCapture', true)
    const pending = assembly.approvalGateway.request({
      kind: 'screen-capture', id: 'capture-1', toolName: 'capture_screen', args: {},
      target: 'cursor_monitor', includeKisaki: false, allowedDecisions: ['allow', 'reject'],
    }, new AbortController().signal)

    setToolSettingEnabled('screenCapture', false)

    await expect(pending).resolves.toBe('revoked')
    expect(assembly.approvalGateway.current()).toBeNull()
  })

  it('装配出 11 个端口的对话回合，缺一不可', () => {
    expect(Object.keys(assembly.ports).sort()).toEqual([...PORT_NAMES].sort())
    expect(assembly.session).toBeInstanceOf(ConversationSession)
    for (const name of PORT_NAMES) expect(assembly.ports[name]).toBeTruthy()
  })

  it('同一 Pinia 的并发装配共用结果，取消命令只发往绑定的回合编排器', async () => {
    const otherPinia = createPinia()
    const first = composeApplication(otherPinia)
    const second = composeApplication(otherPinia)
    expect(first).toBe(second)
    const other = await first
    expect(other.session).not.toBe(assembly.session)
    expect(other.context).not.toBe(assembly.context)
    expect(invokeMock).not.toHaveBeenCalledWith('sessions_v2_load')

    const cancel = vi.spyOn(assembly.session, 'cancel')
    const cancelOther = vi.spyOn(other.session, 'cancel')
    useChatStore(pinia).cancelResponse()
    expect(cancel).toHaveBeenCalledWith('user-cancelled')
    expect(cancelOther).not.toHaveBeenCalled()
  })

  it('重建 ChatStore 时仍使用所属 Pinia 的装配结果', async () => {
    const previousStore = useChatStore(pinia)
    previousStore.init()
    previousStore.$dispose()
    expect(await composeApplication(pinia)).toBe(assembly)

    const store = useChatStore(pinia)
    expect(store).not.toBe(previousStore)
    expect(() => store.cancelResponse()).not.toThrow()
  })

  it('会话读盘期间切换活动 Pinia，加载完成后只更新所属窗口的 ChatStore', async () => {
    let finishLoad: (value: null) => void = () => {}
    const diskRead = new Promise<null>(resolve => { finishLoad = resolve })
    invokeMock.mockReturnValueOnce(diskRead)
    const ownLoad = vi.spyOn(useChatStore(pinia), 'loadMessages')
    const loading = useSessionStore(pinia).init()

    const otherPinia = createPinia()
    await composeApplication(otherPinia)
    const otherLoad = vi.spyOn(useChatStore(otherPinia), 'loadMessages')
    finishLoad(null)
    await loading

    expect(ownLoad).toHaveBeenCalledTimes(1)
    expect(otherLoad).not.toHaveBeenCalled()
  })

  it('缺装配时对话命令立即失败', () => {
    const chat = useChatStore(createPinia())
    expect(() => chat.cancelResponse()).toThrow('ChatStore 缺少对话回合装配')
  })

  it('缺任一端口时构造立刻失败，并点出缺的是哪个', () => {
    const complete = assembly.ports

    for (const name of PORT_NAMES) {
      const incomplete: Record<string, unknown> = { ...complete }
      delete incomplete[name]
      expect(() => new ConversationSession(incomplete as unknown as ConversationSessionPorts))
        .toThrowError(`ConversationSession 缺少端口：${name}`)
    }
  })

  it('端口在但少一个方法时同样失败，不会静默空转', () => {
    const complete = assembly.ports
    // 走原型链：适配器的方法长在原型上，展开赋值会连其余方法一起丢掉。
    const textsWithoutError = Object.create(complete.texts) as Record<string, unknown>
    textsWithoutError.error = undefined

    expect(() => new ConversationSession(
      { ...complete, texts: textsWithoutError } as unknown as ConversationSessionPorts,
    )).toThrowError('缺少方法：error()')
  })

  it('装配出的对话回合可用：一条 say 回合走完并落进当前会话', async () => {
    const played: ConversationVoiceRequest[] = []
    const assembly = await composeConversationAssembly(pinia, {
      model: scriptedModel(),
      translate: { translate: async text => text },
      voice: { play: request => played.push(request), cancel: () => {} },
    })
    await useSessionStore().init()

    const result = await assembly.session.send({ text: '你好', images: [] })

    expect(result.status).toBe('success')
    expect(useSessionStore().currentSession?.messages.map(message => message.text))
      .toEqual(['你好', 'hello'])
    expect(invokeMock).toHaveBeenCalledWith('sessions_v2_save', expect.anything())
    // 语音订阅接在装配好的 voice 端口上：回复提交之后的独立副作用，不阻塞回合，
    // 因此它在 send() 返回之后才落地。
    await vi.waitFor(() => expect(played.map(request => request.text)).toEqual(['hello']))
  })
})
