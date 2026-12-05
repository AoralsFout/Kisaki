/**
 * 会话事实端口（`ChatSessionPort`）的 Pinia 适配器。
 *
 * 端口实现由 SessionStore 提供（`createChatSessionPort()`），装配由组合根在
 * `composeConversationAssembly()` 里完成：它是端口集合里的 `session`，store 侧没有注入函数。
 *
 * 首次使用时从指定的 Pinia 创建端口，辅助窗口可以延后创建 SessionStore。
 */
import type { Pinia } from 'pinia'
import type { ChatSessionPort } from '../../application/conversation/chatSessionPort'
import type { CommitAssistantMessage, ReviseAssistantMessage } from '../../application/conversation/assistantMessageCoordinator'
import type { ModelContextMessage, ModelHistoryCompaction, ModelHistoryStats, RecordedToolCall } from '../../domain/conversation/events'
import type { ConversationImage } from '../../domain/conversation/modelMessageContent'
import { useSessionStore } from '../../stores/session'

export class SessionStoreChatSessionPort implements ChatSessionPort {
  private resolved: ChatSessionPort | null = null

  constructor(private readonly pinia: Pinia) {}

  private port(): ChatSessionPort {
    return this.resolved ??= useSessionStore(this.pinia).createChatSessionPort()
  }

  currentSessionId(): string {
    return this.port().currentSessionId()
  }

  workspaceGrantId(): string | null {
    return this.port().workspaceGrantId()
  }

  modelHistory(): { projection: readonly ModelContextMessage[] } & ModelHistoryStats {
    return this.port().modelHistory()
  }

  acceptUserMessage(message: {
    sessionId: string
    messageId: string
    text: string
    images: ConversationImage[]
  }): Promise<boolean> {
    return this.port().acceptUserMessage(message)
  }

  recordToolCalls(step: {
    sessionId: string
    stepId: string
    calls: RecordedToolCall[]
    visibleText?: string
  }): Promise<boolean> {
    return this.port().recordToolCalls(step)
  }

  recordToolResult(result: {
    sessionId: string
    callId: string
    content: string
    status: 'succeeded' | 'failed' | 'rejected'
    code?: string
  }): Promise<boolean> {
    return this.port().recordToolResult(result)
  }

  commitAssistantMessage(message: CommitAssistantMessage): Promise<string | null> {
    return this.port().commitAssistantMessage(message)
  }

  reviseAssistantMessage(message: ReviseAssistantMessage): Promise<boolean> {
    return this.port().reviseAssistantMessage(message)
  }

  compactContext(compaction: { sessionId: string } & ModelHistoryCompaction): Promise<boolean> {
    return this.port().compactContext(compaction)
  }

  beginCheckpoint(sessionId: string, messageId: string): Promise<string> {
    return this.port().beginCheckpoint(sessionId, messageId)
  }

  backupFile(sessionId: string, checkpointId: string, relativePath: string): Promise<void> {
    return this.port().backupFile(sessionId, checkpointId, relativePath)
  }

  markCheckpointFiles(sessionId: string, checkpointId: string): Promise<void> {
    return this.port().markCheckpointFiles(sessionId, checkpointId)
  }

  clearConversation(sessionId: string): Promise<void> {
    return this.port().clearConversation(sessionId)
  }
}
