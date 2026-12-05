/** 前端读取、创建与编辑的角色定义版本。 */
export const CHARACTER_DEFINITION_VERSION = 2

export interface CharacterImageData {
  file: string
  pose: string
  costume: string
  emotions: string[]
}

/** 角色渲染方式 */
export type RenderKind = 'illustration' | 'live2d'

/** Live2D 角色配置（相对路径均以角色目录为根） */
export interface Live2DConfig {
  /** model3.json 相对角色目录的路径，如 "live2d/Hiyori/Hiyori.model3.json" */
  model: string
  /** 相对模型自然尺寸的缩放（可选） */
  scale?: number
  /** sprite 偏移（CSS 像素，可选） */
  offsetX?: number
  offsetY?: number
  /** 空闲动作组名（可选，缺省取 model3 首个动作组） */
  idleMotionGroup?: string
  /** 点击反应动作组名（可选） */
  tapMotionGroup?: string
  /** 鼠标跟随（可选，默认 true） */
  mouseFollow?: boolean
  /** 表情注解：模型 expressionId → 中文描述（可选） */
  expressions?: Record<string, string>
  /** 动作注解：模型动作组名 → 中文描述（可选） */
  motions?: Record<string, string>
}

export interface CharacterData {
  id: string
  name: string
  description: string
  version: number
  /** 系统提示词（JSON 中的可选字段，优先读取同目录下的 prompt.txt） */
  prompt: string
  poses: string[]
  emotions: string[]
  costumes: string[]
  images: CharacterImageData[]
  /** 语音合成音色 ID（CosyVoice 自定义音色） */
  voice?: string
  /** 语音合成模型 */
  voiceModel?: string
  /** TTS 合成用语言，如 "ja-JP"、"zh-CN"、"en-US" */
  voiceLanguage?: string
  /** GPT-SoVITS 参考音频路径（角色级覆盖全局配置） */
  gptsovitsRefAudio?: string
  /** GPT-SoVITS 参考音频转录文本（角色级覆盖全局配置） */
  gptsovitsPromptText?: string
  /** GPT-SoVITS 参考音频语言（角色级覆盖全局配置） */
  gptsovitsPromptLang?: string
  /** 默认文本显示语言，如 "zh-CN"、"en-US"、"ja-JP" */
  textLanguage?: string
  /** 渲染方式：静态立绘（默认）或 Live2D 动态模型 */
  render?: RenderKind
  /** Live2D 配置（render==='live2d' 时使用） */
  live2d?: Live2DConfig
}

export interface CharacterSummary {
  id: string
  name?: string | null
  render?: RenderKind | null
}
