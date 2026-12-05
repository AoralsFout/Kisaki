/**
 * 构建写盘用的 character.json 对象（纯函数，便于单测）。
 *
 * 关键：以 `{...data}` 起步，保留已有的 `render`/`live2d` 及任何未知字段，再按渲染
 * 类型覆盖该类型管理的字段——修复旧 saveAll「从零重建导致丢字段」的数据损坏问题。
 * `prompt` 单独存 prompt.txt，不写进 character.json（这里剔除）。
 */
import { CHARACTER_DEFINITION_VERSION, type CharacterData, type CharacterImageData, type RenderKind, type Live2DConfig } from '../../domain/character/definition'

export interface CharacterEdits {
  /** 语音音色 ID（空串视为清除） */
  voice?: string
  voiceModel?: string
  voiceLanguage: string
  textLanguage: string
  // —— 基本信息（name 空值回退 id 由调用方保证；description 空串=清除） ——
  name?: string
  description?: string
  // —— GPT-SoVITS 角色级覆盖 ——
  gptsovitsRefAudio?: string
  gptsovitsPromptText?: string
  gptsovitsPromptLang?: string
  // —— 立绘角色字段 ——
  poses?: string[]
  emotions?: string[]
  costumes?: string[]
  images?: CharacterImageData[]
  // —— Live2D 角色字段 —— 与既有 live2d 浅合并
  live2d?: Partial<Live2DConfig>
}

export function buildCharacterJson(
  data: CharacterData,
  render: RenderKind,
  edits: CharacterEdits,
): Record<string, any> {
  const out: Record<string, any> = { ...data, version: CHARACTER_DEFINITION_VERSION, render }
  delete out.prompt // prompt 存 prompt.txt，不写进 character.json

  // 共用：语音 / 语言
  out.voice = edits.voice || undefined
  out.voiceModel = edits.voiceModel || undefined
  out.voiceLanguage = edits.voiceLanguage
  out.textLanguage = edits.textLanguage
  // 基本信息：未编辑（undefined）保留原值；description 显式空串清除
  if (edits.name !== undefined) out.name = edits.name
  if (edits.description !== undefined) out.description = edits.description || undefined
  // GPT-SoVITS 角色级覆盖（显式 undefined 时删除旧值）
  if (edits.gptsovitsRefAudio !== undefined) {
    out.gptsovitsRefAudio = edits.gptsovitsRefAudio || undefined
  }
  if (edits.gptsovitsPromptText !== undefined) {
    out.gptsovitsPromptText = edits.gptsovitsPromptText || undefined
  }
  if (edits.gptsovitsPromptLang !== undefined) {
    out.gptsovitsPromptLang = edits.gptsovitsPromptLang || undefined
  }

  if (render === 'live2d') {
    out.live2d = { ...(data.live2d ?? {}), ...(edits.live2d ?? {}) }
  } else {
    if (edits.poses) out.poses = edits.poses
    if (edits.emotions) out.emotions = edits.emotions
    if (edits.costumes) out.costumes = edits.costumes
    if (edits.images) out.images = edits.images
  }

  return out
}
