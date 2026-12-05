import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
const { setToolSettingEnabled } = vi.hoisted(() => ({ setToolSettingEnabled: vi.fn() }))
vi.mock('../../../agent/toolPolicy', () => ({
  isToolSettingEnabled: (setting: string) => setting === 'command',
  setToolSettingEnabled,
}))

vi.mock('../../../constants', () => ({
  EXPERIMENTAL_COMMAND_AVAILABLE: false,
}))

describe('SettingsPermissions release mode', () => {
  beforeEach(() => vi.clearAllMocks())

  it('hosts the file auto-run switch and hides the experimental command switch', async () => {
    const { default: SettingsPermissions } = await import('../SettingsPermissions.vue')
    const wrapper = mount(SettingsPermissions)

    expect(wrapper.text()).toContain('settings.permissions.autoExecTitle')
    expect(wrapper.text()).toContain('settings.permissions.screenCaptureTitle')
    expect(wrapper.text()).not.toContain('settings.permissions.commandTitle')
  })

  it('将界面选择立即写入对应的用户策略设置', async () => {
    const { default: SettingsPermissions } = await import('../SettingsPermissions.vue')
    const wrapper = mount(SettingsPermissions)
    const toggle = wrapper.findAll('[role="switch"]')
    await toggle[0].trigger('click')
    await toggle[1].trigger('click')

    expect(setToolSettingEnabled.mock.calls).toEqual([
      ['autoExecFiles', true],
      ['screenCapture', true],
    ])
  })
})
