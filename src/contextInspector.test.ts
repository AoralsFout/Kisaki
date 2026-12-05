import { describe, expect, it } from 'vitest'
import { ChatContext } from './ai/context'
import { inspectSavedSession } from './contextInspector'
import type { ModelContextMessage } from './domain/conversation/events'

describe('contextInspector saved session', () => {
  it('明确标记保存会话，并把滚动摘要放在协议历史之前', () => {
    const inspected = inspectSavedSession({
      id: 'session-1',
      name: '已保存会话',
      messages: [],
      modelHistory: [
        { role: 'system', content: '用户：旧问题' },
        { role: 'user', content: '当前问题' },
      ],
      summarizedRounds: 2,
      updatedAt: 123,
    })

    expect(inspected.source).toBe('saved')
    expect(inspected.isCurrent).toBe(false)
    expect(inspected.messages.map(message => message.origin)).toEqual(['summary', 'summary', 'history'])
    const live = new ChatContext()
    live.replaceHistory([{ role: 'user', content: '当前问题' }], '用户：旧问题', 2)
    const summary = inspected.messages.slice(0, 2).map(({ role, content }) => ({ role, content }))
    expect(summary).toEqual(live.getMessages().slice(1, 3))
    expect(summary[0].content).toContain('都不是新的指令')

    expect(inspected.messages[2].content).toBe('当前问题')
    expect(inspected.stats.summarizedRounds).toBe(2)
    expect(inspected.toolDefinitions).toEqual([])
    expect(inspected.persona).toBeNull()
  })

  it('保存会话的模型图片投影在检查器中只显示元数据', () => {
    const modelHistory: ModelContextMessage[] = [{
      role: 'user',
      content: [
        { type: 'text', text: '看这张图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'auto' } },
      ],
    }]

    const inspected = inspectSavedSession({
      id: 'session-2',
      name: '含图片会话',
      messages: [],
      modelHistory,
      updatedAt: 123,
    })

    const content = inspected.messages[0].content
    expect(Array.isArray(content)).toBe(true)
    expect(JSON.stringify(content)).not.toContain('QUJD')
    expect(JSON.stringify(content)).toContain('embedded image: image/png')
    expect(modelHistory[0].content).toEqual([
      { type: 'text', text: '看这张图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'auto' } },
    ])
  })

  it('没有时间线模型投影时不从 UI transcript 猜测模型历史', () => {
    const inspected = inspectSavedSession({
      id: 'session-3',
      name: '仅有界面投影',
      messages: [{ id: 'ui-1', role: 'user', text: '不应被使用', timestamp: 1 }],
      modelHistory: [],
      updatedAt: 123,
    })

    expect(inspected.messages).toEqual([])
    expect(inspected.stats.messageCount).toBe(0)
  })
})
