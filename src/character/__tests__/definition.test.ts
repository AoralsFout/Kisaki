import { describe, it, expect } from 'vitest'
import { parseCharacterDefinition } from '../loader'

describe('首发角色定义', () => {
  it('接受与目录名一致的角色 v2 定义', () => {
    const data = { id: 'a', version: 2, images: [], render: 'live2d' }
    expect(parseCharacterDefinition(data, 'a')).toBe(data)
  })

  it.each([undefined, 1, 3])('拒绝角色定义版本 %s', version => {
    expect(() => parseCharacterDefinition({ id: 'a', version, images: [] }, 'a')).toThrow('v2')
  })

  it('拒绝目录和定义 id 不一致的角色', () => {
    expect(() => parseCharacterDefinition({ id: 'a', version: 2, images: [] }, 'b')).toThrow('v2')
  })
})
