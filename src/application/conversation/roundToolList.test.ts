/**
 * 工具清单装配的契约测试。
 *
 * 回合发送的清单与设置页 `inspectContext()` 展示的清单共用这一个函数；这里钉住的是
 * 两个调用方都依赖的形状 —— 角色工具在前、say 在末位、授权状态原样透传。
 */
import { describe, expect, it } from 'vitest'
import { SAY_TOOL_DEF } from '../../domain/tools/say'
import { assembleRoundToolList } from './roundToolList'

import type { ToolCatalogContext, ToolDefinition } from '../../domain/tools/contracts'
import type { CharacterData } from '../../domain/character/definition'
import type { CharacterCapabilities } from '../character/characterRuntime'

const readFile: ToolDefinition = {
  type: 'function',
  function: { name: 'read_file', description: '读取文件', parameters: {} },
}

const character: CharacterData = {
  id: 'kisaki',
  name: 'Kisaki',
  description: '',
  version: 1,
  prompt: '',
  poses: ['normal'],
  emotions: ['neutral'],
  costumes: ['default'],
  images: [],
  voice: 'voice-x',
  voiceLanguage: 'ja-JP',
  textLanguage: 'zh-CN',
  render: 'illustration',
}

const capabilities: CharacterCapabilities = {
  emotions: ['neutral'],
  stances: [],
  costumes: [],
  screenPoses: [],
  motions: [],
  emotionDescriptions: {},
}

/** 记录收到的装配上下文，并回一份固定清单。 */
function catalogSpy(): { contexts: ToolCatalogContext[]; definitions: (context: ToolCatalogContext) => ToolDefinition[] } {
  const contexts: ToolCatalogContext[] = []
  return {
    contexts,
    definitions: context => {
      contexts.push(context)
      return [readFile]
    },
  }
}

describe('assembleRoundToolList', () => {
  it('角色工具在前，say 说话工具始终在末位', () => {
    const spy = catalogSpy()
    const list = assembleRoundToolList(spy, { data: character, capabilities }, 'grant-1')

    expect(list.map(item => item.function.name)).toEqual(['read_file', 'say'])
    expect(list[list.length - 1]).toBe(SAY_TOOL_DEF)
  })

  it('把角色数据、能力与工作区授权原样透传给清单端口', () => {
    const spy = catalogSpy()
    assembleRoundToolList(spy, { data: character, capabilities }, null)

    expect(spy.contexts).toEqual([{ data: character, capabilities, workspaceGrantId: null }])
  })

  it('端口返回空清单时仍只剩 say，不会额外补出别的工具', () => {
    const list = assembleRoundToolList(
      { definitions: () => [] },
      { data: null, capabilities: null },
      'grant-1',
    )

    expect(list).toEqual([SAY_TOOL_DEF])
  })
})
