import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { SessionAggregate } from '../../domain/conversation/sessionAggregate'
import SettingsContext from './SettingsContext.vue'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('../../infrastructure/tauriEnvironment', () => ({ isTauriWebView: () => true }))
vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: { value: 'zh-CN' } }),
}))

function saved(title: string): string {
  const session = SessionAggregate.create({ id: 's', title, now: 1 })
  return JSON.stringify({ schemaVersion: 2, currentSessionId: 's', sessions: [session.snapshot()] })
}

it('只读加载失败可重试，手动刷新读取新的磁盘快照', async () => {
  invoke.mockRejectedValueOnce(new Error('读取失败'))
    .mockResolvedValueOnce(saved('初次读取'))
    .mockResolvedValueOnce(saved('主窗口已保存新内容'))
  const wrapper = mount(SettingsContext)
  try {
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('session.loadFailed')
    expect(wrapper.text()).not.toContain('settings.context.noSessions')
    expect(wrapper.text()).not.toContain('settings.context.justNow')

    await wrapper.get('.refresh-button').trigger('click')
    await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.get('select').text()).toContain('初次读取')

    await wrapper.get('.refresh-button').trigger('click')
    await flushPromises()
    expect(wrapper.get('select').text()).toContain('主窗口已保存新内容')
    expect(invoke.mock.calls.filter(([command]) => command.startsWith('sessions_v2_'))).toEqual([
      ['sessions_v2_load'], ['sessions_v2_load'], ['sessions_v2_load'],
    ])
  } finally {
    wrapper.unmount()
  }
})
