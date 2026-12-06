<script setup lang="ts">
/**
 * API 配置 - 预设、baseURL、apiKey、model
 */
import { ref, onMounted, watch } from 'vue'
import { useEditableForm } from '../../utils/editableForm'
import { useI18n } from 'vue-i18n'
import { loadConfig, loadConfigSecure, saveConfigSecure, DEFAULT_CONFIG, isConfigValid, testAIConnection } from '../../ai'
import type { AIConfig } from '../../ai'
import { emit } from '@tauri-apps/api/event'
import { EVENT_AI_CONFIG_CHANGED } from '../../constants'
import SaveBar from '../ui/SaveBar.vue'
import BaseButton from '../ui/BaseButton.vue'

const { t } = useI18n()

const config = ref<AIConfig>({ ...DEFAULT_CONFIG })
const form = useEditableForm(() => config.value, async value => {
  await saveConfigSecure(value)
  await emit(EVENT_AI_CONFIG_CHANGED).catch(() => {})
})
const { dirty, saving, error, saved } = form
defineExpose({ dirty, saving, save: form.save })
const testing = ref(false)
const testResult = ref<'ok' | 'error' | ''>('')
const testMessage = ref('')

// 配置变更后，此前的连接测试结果不再代表当前配置，清空以免误导
watch(config, () => {
  testResult.value = ''
  testMessage.value = ''
}, { deep: true })

const PRESETS = [
  { label: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: '硅基流动', baseURL: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  { label: 'Ollama', baseURL: 'http://localhost:11434/v1', model: 'llama3' },
]

onMounted(async () => {
  try {
    config.value = { ...await loadConfigSecure() }
  } catch (failure) {
    config.value = { ...loadConfig() }
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
  form.reset()
})

function applyPreset(p: typeof PRESETS[0]) {
  config.value.baseURL = p.baseURL
  config.value.model = p.model
}

async function handleSave() { return form.save() }

async function handleTest() {
  testing.value = true
  testResult.value = ''
  testMessage.value = ''
  const result = await testAIConnection(config.value)
  testing.value = false
  testResult.value = result.ok ? 'ok' : 'error'
  testMessage.value = result.ok
    ? t('settings.api.testOk')
    : t('settings.api.testFailed', { msg: result.error || t('settings.api.testUnknown') })
}
</script>

<template>
  <div class="content-section">
    <h2 class="section-title"><i class="fas fa-plug"></i> {{ t('settings.api.title') }}</h2>
    <p class="section-desc">{{ t('settings.api.desc') }}</p>

    <div class="form-group">
      <label class="form-label">{{ t('settings.api.quickSelect') }}</label>
      <div class="preset-row">
        <button v-for="p in PRESETS" :key="p.label" class="preset-btn" @click="applyPreset(p)">
          {{ p.label }}
        </button>
      </div>
    </div>

    <div class="form-group">
      <label class="form-label">{{ t('settings.api.baseURL') }}</label>
      <input v-model="config.baseURL" class="form-input" placeholder="https://api.openai.com/v1" />
    </div>

    <div class="form-group">
      <label class="form-label">{{ t('settings.api.apiKey') }}</label>
      <input v-model="config.apiKey" class="form-input" type="password" placeholder="sk-..." />
    </div>

    <div class="form-group">
      <label class="form-label">{{ t('settings.api.model') }}</label>
      <input v-model="config.model" class="form-input" placeholder="gpt-4o-mini" />
      <p class="form-hint">{{ t('settings.api.visionHint') }}</p>
    </div>

    <div class="form-group">
      <label class="form-label">{{ t('settings.api.translationModel') }}</label>
      <input v-model="config.translationModel" class="form-input" :placeholder="config.model || 'gpt-4o-mini'" />
      <p class="form-hint">{{ t('settings.api.translationModelHint') }}</p>
    </div>

    <p v-if="dirty" class="form-hint">{{ t('safety.unsaved') }}</p>
    <SaveBar :saving="saving" :saved="saved" :dirty="dirty" :error="error" @save="handleSave">
      <BaseButton variant="secondary" :disabled="testing || !isConfigValid(config)" @click="handleTest">
        {{ testing ? t('settings.api.testing') : t('settings.api.test') }}
      </BaseButton>
      <!-- 字段有效只代表「已保存」，连接是否可用以测试结果为准 -->
      <template #status>
        <span v-if="saved && !dirty" class="status-ok"><i class="fas fa-check-circle"></i> {{ t('settings.api.savedOk') }}</span>
      </template>
    </SaveBar>
    <p v-if="testMessage" :class="testResult === 'ok' ? 'status-ok' : 'status-error'"
      :role="testResult === 'error' ? 'alert' : 'status'" data-selectable>{{ testMessage }}</p>
  </div>
</template>
