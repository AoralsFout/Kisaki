import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { emit as tauriEmit } from '@tauri-apps/api/event'
import { open as tauriOpen } from '@tauri-apps/plugin-dialog'
import { bustImageCache, initCharacterDataDir } from '../../character/loader'
import { loadLive2DCatalog } from '../../character/live2d/manifest'
import { createTauriCharacterFilePort, type CharacterInvoke } from './tauriCharacterFilePort'
import type { CharacterManagerPorts } from '../../application/character/characterManagerPorts'
import type { CharacterVoiceEditorPorts } from '../../application/character/characterVoiceEditor'
import { fetchVoiceList } from '../../tts/api'
import { loadCosyVoiceConfigSecure, isCosyVoiceConfigValid } from '../../tts/config'
import { ttsPlaybackOrchestrator } from '../../tts/orchestrator'

const voiceEditorPorts: CharacterVoiceEditorPorts = {
  async loadVoices() {
    const config = await loadCosyVoiceConfigSecure()
    if (!isCosyVoiceConfigValid(config)) throw new Error('请先配置 CosyVoice API Key')
    return fetchVoiceList(config)
  },
  preview(request) {
    return ttsPlaybackOrchestrator.play({
      requestId: request.requestId,
      text: request.text,
      voiceId: request.voiceId,
      voiceLanguage: request.voiceLanguage,
      deduplicate: false,
      preview: request.provider === 'cosyvoice'
        ? { provider: 'cosyvoice', voiceModel: request.voiceModel }
        : {
          provider: 'gptsovits',
          refAudioPath: request.gptsovitsRefAudio,
          promptText: request.gptsovitsPromptText,
          promptLang: request.gptsovitsPromptLang,
          textLang: request.voiceLanguage,
        },
    })
  },
  cancelPreview(reason = 'preview-cancelled', resetDedupe = true) {
    ttsPlaybackOrchestrator.cancel(reason, resetDedupe)
  },
  async pickReferenceAudio() {
    const selected = await tauriOpen({ directory: false, multiple: false })
    return typeof selected === 'string' ? selected : null
  },
}

/** 角色管理组合根所需的 Tauri 协议适配；业务编排不依赖 invoke。 */
export type TauriCharacterManagerPorts = CharacterManagerPorts

export function createTauriCharacterManagerPorts(
  invokeCommand: CharacterInvoke = tauriInvoke as CharacterInvoke,
): TauriCharacterManagerPorts {
  const files = createTauriCharacterFilePort(invokeCommand)
  return {
    files,
    creationFiles: {
      writePrompt: files.writePrompt,
      writeDefinition: files.writeDefinition,
    },
    appearanceFiles: files,
    voiceEditor: voiceEditorPorts,
    initializeDataDir: initCharacterDataDir,
    bustImageCache,
    loadLive2dManifest: loadLive2DCatalog,
    pickLive2dModel: async () => {
      const selected = await tauriOpen({ directory: true, multiple: false })
      return typeof selected === 'string' ? selected : null
    },
    live2d: {
      importLive2dModel(characterId, sourceDirectory) {
        return invokeCommand('import_live2d_model', {
          id: characterId,
          srcDir: sourceDirectory,
        }).then(value => String(value))
      },
    },
    deleteCharacter(characterId) {
      return invokeCommand('delete_character', { id: characterId }).then(() => undefined)
    },
    async broadcastCharactersChanged() {
      await tauriEmit('characters-changed')
    },
  }
}
