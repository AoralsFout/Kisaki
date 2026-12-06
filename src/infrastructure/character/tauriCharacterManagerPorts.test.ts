import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTauriCharacterManagerPorts } from './tauriCharacterManagerPorts'

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  fetchVoiceList: vi.fn(),
  loadConfig: vi.fn(),
  play: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open }))
vi.mock('../../tts/api', () => ({ fetchVoiceList: mocks.fetchVoiceList }))
vi.mock('../../tts/config', () => ({
  loadCosyVoiceConfigSecure: mocks.loadConfig,
  isCosyVoiceConfigValid: (config: { apiKey: string }) => Boolean(config.apiKey),
}))
vi.mock('../../tts/orchestrator', () => ({
  ttsPlaybackOrchestrator: { play: mocks.play, cancel: mocks.cancel },
}))

describe('角色管理的生产音色端口', () => {
  const voice = createTauriCharacterManagerPorts().voiceEditor
  beforeEach(() => vi.resetAllMocks())

  it('用已保存的密钥查询音色，缺少密钥时保留诊断', async () => {
    mocks.loadConfig.mockResolvedValueOnce({ apiKey: '' })
    await expect(voice.loadVoices()).rejects.toThrow('请先配置 CosyVoice API Key')
    expect(mocks.fetchVoiceList).not.toHaveBeenCalled()
    const voices = [{ voiceId: 'voice-1' }]
    mocks.loadConfig.mockResolvedValueOnce({ apiKey: 'test-key' })
    mocks.fetchVoiceList.mockResolvedValueOnce(voices)
    await expect(voice.loadVoices()).resolves.toBe(voices)
    expect(mocks.fetchVoiceList).toHaveBeenCalledWith({ apiKey: 'test-key' })
  })

  it('试听仍走共享播放通道，允许重复试听并转发取消', async () => {
    const played = { status: 'played' }
    mocks.play.mockResolvedValueOnce(played)
    await expect(voice.preview({
      requestId: 'voice-preview:kisaki',
      provider: 'cosyvoice',
      text: '你好',
      voiceId: 'voice-1',
      voiceModel: 'cosyvoice-v3-flash',
      voiceLanguage: 'zh-CN',
      textLanguage: 'zh-CN',
      gptsovitsRefAudio: '',
      gptsovitsPromptText: '',
      gptsovitsPromptLang: 'ja-JP',
    })).resolves.toBe(played)
    expect(mocks.play).toHaveBeenCalledWith({
      requestId: 'voice-preview:kisaki',
      text: '你好',
      voiceId: 'voice-1',
      voiceLanguage: 'zh-CN',
      deduplicate: false,
      preview: { provider: 'cosyvoice', voiceModel: 'cosyvoice-v3-flash' },
    })
    voice.cancelPreview()
    expect(mocks.cancel).toHaveBeenCalledWith('preview-cancelled', true)
  })

  it('调用原生单文件选择器并保留取消结果', async () => {
    mocks.open.mockResolvedValueOnce('C:/models/reference.wav').mockResolvedValueOnce(null)
    await expect(voice.pickReferenceAudio?.()).resolves.toBe('C:/models/reference.wav')
    await expect(voice.pickReferenceAudio?.()).resolves.toBeNull()
    expect(mocks.open).toHaveBeenCalledWith({ directory: false, multiple: false })
  })
})
