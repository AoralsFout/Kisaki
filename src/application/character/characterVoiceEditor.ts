import type { TtsPlaybackResult } from '../tts/ttsPlaybackOrchestrator'
import type { TtsProvider, VoiceInfo } from '../../tts/types'

/** 角色音色字段的受控投影。provider 属于当前 TTS 配置，不写入角色文件。 */
export interface CharacterVoiceDraft {
  voice: string
  voiceModel: string
  voiceLanguage: string
  textLanguage: string
  gptsovitsRefAudio: string
  gptsovitsPromptText: string
  gptsovitsPromptLang: string
}

export type CharacterVoiceDraftField = keyof CharacterVoiceDraft

export interface CharacterVoicePreviewRequest {
  requestId: string
  provider: Exclude<TtsProvider, 'none'>
  text: string
  voiceId: string
  voiceModel: string
  voiceLanguage: string
  textLanguage: string
  gptsovitsRefAudio: string
  gptsovitsPromptText: string
  gptsovitsPromptLang: string
}

export interface CharacterVoiceEditorPorts {
  /** 仅 CosyVoice 需要从服务端读取音色能力。 */
  loadVoices: () => Promise<VoiceInfo[]>
  preview: (request: CharacterVoicePreviewRequest) => Promise<TtsPlaybackResult | void>
  cancelPreview: (reason?: string, resetDedupe?: boolean) => void
  /** 文件选择仍由端口提供，组件不直接依赖 Tauri dialog。 */
  pickReferenceAudio?: () => Promise<string | null | undefined>
}
