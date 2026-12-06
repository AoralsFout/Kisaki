<script setup lang="ts">
/**
 * 会话管理面板
 *
 * 底部弹出式面板，展示所有会话（按更新时间倒序）：
 * - 点击切换会话
 * - 新建会话
 * - 删除会话（至少保留一个）
 * - 重命名会话（双击或点击编辑按钮）
 */
import { ref, watch, nextTick, useId } from 'vue'
import ConfirmDialog from './ConfirmDialog.vue'
import { useI18n } from 'vue-i18n'
import { useSessionStore } from '../stores/session'
import { useModalFocus } from '../utils/modalFocus'

const { t } = useI18n()

const props = withDefaults(defineProps<{
  visible?: boolean
}>(), {
  visible: false,
})

const emit = defineEmits<{
  close: []
}>()

const sessionStore = useSessionStore()
const retryingLoad = ref(false)

async function retryLoad() {
  retryingLoad.value = true
  try {
    await sessionStore.init()
  } catch {
    // 会话 Store 保留读取错误，重试按钮仍可用。
  } finally {
    retryingLoad.value = false
  }
}

/** 正在编辑重命名的会话 ID */
const editingId = ref<string | null>(null)
const editName = ref('')
const deleteTarget = ref<{ id: string; name: string } | null>(null)
const editInputRef = ref<HTMLInputElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const titleId = useId()
useModalFocus(() => props.visible, panelRef, () => emit('close'))

// 关闭面板时取消编辑状态
watch(() => props.visible, (v) => {
  if (!v) { editingId.value = null; deleteTarget.value = null }
})

async function handleSelect(id: string) {
  if (id !== sessionStore.currentSessionId) {
    await sessionStore.switchSession(id)
  }
  emit('close')
}

async function handleCreate() {
  await sessionStore.createSession()
  emit('close')
}

function handleDelete(id: string) {
  const session = sessionStore.getSessionById(id)
  if (session) deleteTarget.value = { id, name: session.name }
}

async function confirmDelete() {
  if (!deleteTarget.value) return
  await sessionStore.deleteSession(deleteTarget.value.id)
  deleteTarget.value = null
}

function startRename(id: string) {
  const session = sessionStore.getSessionById(id)
  if (!session) return
  editingId.value = id
  editName.value = session.name
  nextTick(() => {
    editInputRef.value?.focus()
    editInputRef.value?.select()
  })
}

async function confirmRename(id: string) {
  if (editingId.value !== id) return
  await sessionStore.renameSession(id, editName.value)
  editingId.value = null
}

function cancelRename() {
  editingId.value = null
  editName.value = ''
}

function handleEditKeydown(e: KeyboardEvent, id: string) {
  if (e.key === 'Enter') {
    e.preventDefault()
    confirmRename(id)
  } else if (e.key === 'Escape') {
    cancelRename()
  }
}
</script>

<template>
  <ConfirmDialog :visible="Boolean(deleteTarget)" :title="t('safety.deleteTitle')"
    :message="t('safety.deleteBody', { name: deleteTarget?.name })" :confirm-label="t('common.delete')" danger
    @cancel="deleteTarget = null" @confirm="confirmDelete" />
  <Transition name="panel-slide">
    <div v-if="visible" class="session-overlay" data-pet-solid>
      <section ref="panelRef" class="session-panel" role="dialog" aria-modal="true"
        :aria-labelledby="titleId" tabindex="-1">
        <!-- 头部 -->
        <div class="session-header">
          <h2 :id="titleId" class="session-title">
            <i class="fas fa-comments"></i> {{ t('session.title') }}
          </h2>
          <div class="header-actions">
            <button class="btn-new" :disabled="!sessionStore.ready" @click="handleCreate" :title="t('session.newTitle')">
              <i class="fas fa-plus"></i> {{ t('session.new') }}
            </button>
            <span class="session-count">{{ t('session.count', { n: sessionStore.sessionList.length }) }}</span>
            <button class="btn-close" @click="emit('close')" :aria-label="t('session.closeAria')">&times;</button>
          </div>
        </div>

        <!-- 存储告警：配额满时提示用户，避免历史静默丢失 -->
        <div v-if="sessionStore.persistError" class="session-storage-warning" role="alert" data-pet-solid data-selectable>
          <i class="fas fa-triangle-exclamation"></i>
          <span>{{ t(sessionStore.ready ? 'session.storageFullWarning' : 'session.loadFailed') }}</span>
          <button v-if="!sessionStore.ready" class="btn-new" type="button" :disabled="retryingLoad" @click="retryLoad">
            {{ t('common.retry') }}
          </button>
        </div>

        <!-- 会话列表 -->
        <div class="session-list ui-scrollbar ui-scrollbar-legacy-compact">
          <div v-if="sessionStore.sessionList.length === 0" class="empty-hint">
            {{ t('session.empty') }}
          </div>

          <div v-for="s in sessionStore.sessionList" :key="s.id"
            :class="['session-item', { active: s.id === sessionStore.currentSessionId }]">
            <div v-if="editingId === s.id" class="session-select session-select-editing">
              <div class="session-icon"><i class="fas fa-message"></i></div>
              <div class="session-info">
                <input ref="editInputRef" v-model="editName" class="session-rename-input"
                  :aria-label="t('session.rename')" @keydown="handleEditKeydown($event, s.id)"
                  @blur="confirmRename(s.id)" />
              </div>
            </div>
            <button v-else class="session-select" type="button"
              :aria-current="s.id === sessionStore.currentSessionId ? 'true' : undefined"
              @click="handleSelect(s.id)">
              <div class="session-icon">
                <i v-if="s.id === sessionStore.currentSessionId" class="fas fa-message"></i>
                <i v-else class="far fa-message"></i>
              </div>
              <div class="session-info">
                <div class="session-name">{{ s.name }}</div>
                <div class="session-meta">
                  <span class="session-msg-count">{{ t('session.msgCount', { n: s.messages.length }) }}</span>
                  <span class="session-time">{{ new Date(s.updatedAt).toLocaleString() }}</span>
                </div>
              </div>
            </button>

            <!-- 操作按钮 -->
            <div class="session-actions" @click.stop>
              <!-- 仅非编辑模式显示操作按钮 -->
              <template v-if="editingId !== s.id">
                <button
                  class="btn-icon-only"
                  :title="t('session.rename')"
                  :aria-label="t('session.rename')"
                  @click="startRename(s.id)"
                >
                  <i class="fas fa-pen"></i>
                </button>
                <button
                  v-if="sessionStore.sessionList.length > 1"
                  class="btn-icon-only btn-danger"
                  :title="t('session.delete')"
                  :aria-label="t('session.delete')"
                  @click="handleDelete(s.id)"
                >
                  <i class="fas fa-trash-can"></i>
                </button>
              </template>
            </div>
          </div>

          <div class="list-end"></div>
        </div>
      </section>
    </div>
  </Transition>
</template>

<style scoped>
.session-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 150;
  backdrop-filter: blur(2px);
}

.session-panel {
  width: 100%;
  max-width: 520px;
  max-height: 75vh;
  background: rgba(20, 20, 35, 0.97);
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 16px 16px 0 0;
  display: flex;
  flex-direction: column;
  backdrop-filter: blur(16px);
  overflow: hidden;
}

/* ---- 头部 ---- */
.session-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  flex-shrink: 0;
}

/* ---- 存储告警 ---- */
.session-storage-warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 14px 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(255, 170, 60, 0.12);
  border: 1px solid rgba(255, 170, 60, 0.35);
  color: #ffc56b;
  font-size: 12px;
  line-height: 1.5;
  flex-shrink: 0;
}

.session-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: white;
  display: flex;
  align-items: center;
  gap: 6px;
}

.session-title i {
  color: #667eea;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.session-count {
  font-size: var(--fs-aux);
  color: rgba(255, 255, 255, 0.65);
}

.btn-new {
  background: linear-gradient(135deg, #667eea, #764ba2);
  border: none;
  color: white;
  padding: 4px 12px;
  border-radius: 8px;
  font-size: 12px;
  cursor: pointer;
  font-weight: 500;
  transition: opacity 0.2s;
  display: flex;
  align-items: center;
  gap: 4px;
}

.btn-new:hover {
  opacity: 0.85;
}

.btn-close {
  background: none;
  border: none;
  color: rgba(255, 255, 255, 0.72);
  font-size: 18px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  line-height: 1;
}

.btn-close:hover {
  background: rgba(255, 255, 255, 0.1);
  color: white;
}

/* ---- 会话列表 ---- */
.session-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.empty-hint {
  text-align: center;
  color: rgba(255, 255, 255, 0.62);
  font-size: 13px;
  padding: 40px 0;
}

/* ---- 会话项 ---- */
.session-item {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 10px;
  transition: background 0.15s;
}

.session-item:hover {
  background: rgba(255, 255, 255, 0.06);
}

.session-item.active {
  background: rgba(102, 126, 234, 0.15);
  border: 1px solid rgba(102, 126, 234, 0.3);
}

.session-select {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}

.session-select-editing {
  cursor: default;
}

.session-icon {
  flex-shrink: 0;
  font-size: 18px;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.5);
}

.session-item.active .session-icon {
  color: #667eea;
  background: rgba(102, 126, 234, 0.15);
}

.session-info {
  flex: 1;
  min-width: 0;
}

.session-name {
  font-size: 14px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.9);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-meta {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 2px;
}

.session-msg-count {
  font-size: var(--fs-aux);
  color: rgba(255, 255, 255, 0.68);
}

.session-time {
  font-size: var(--fs-aux);
  color: rgba(255, 255, 255, 0.58);
}

/* ---- 重命名输入框 ---- */
.session-rename-input {
  width: 100%;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(102, 126, 234, 0.5);
  border-radius: 6px;
  padding: 4px 8px;
  color: white;
  font-size: 14px;
  font-family: inherit;
  outline: none;
  box-sizing: border-box;
}

.session-rename-input:focus {
  border-color: #667eea;
}

/* ---- 操作按钮 ---- */
.session-actions {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.15s;
}

.session-item:hover .session-actions,
.session-item:focus-within .session-actions {
  opacity: 1;
}

.btn-icon-only {
  background: none;
  border: none;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.68);
  transition: background 0.15s, color 0.15s;
}

.btn-icon-only:hover {
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.7);
}

.btn-icon-only.btn-danger:hover {
  background: rgba(239, 68, 68, 0.2);
  color: #ef4444;
}

.list-end {
  height: 8px;
}

/* ---- 过渡动画 ---- */
.panel-slide-enter-active,
.panel-slide-leave-active {
  transition: all 0.25s ease;
}

.panel-slide-enter-from,
.panel-slide-leave-to {
  transform: translateY(30px);
  opacity: 0;
}

@media (max-height: 520px) {
  .session-panel { max-height: 88vh; }
}
</style>
