import type {
  AssistantMessageCommitted,
  CharacterLookSnapshot,
  ConversationSessionSnapshot,
  RecordedToolCall,
  SessionCheckpoint,
  SessionDocument,
  ToolExecutionCompleted,
} from '../../domain/conversation/events'
import type { ConversationImage } from '../../domain/conversation/modelMessageContent'
import {
  SessionAggregate,
  type ClearedConversationResult,
  type EventIdentity,
  type SessionRollbackResult,
} from '../../domain/conversation/sessionAggregate'
import { SessionCollection } from '../../domain/conversation/sessionCollection'
import type { SessionRepository } from './sessionRepository'

export interface SessionApplicationDependencies {
  repository: SessionRepository
  now: () => number
  nextId: () => string
}

export interface CreateSessionCommand {
  title: string
  characterId?: string | null
  workspaceGrantId?: string | null
}

/**
 * 协调会话列表相关的命令与持久化。
 * 快照只包含已从仓储载入或保存成功的会话数据。
 */
export class SessionApplicationService {
  private collection: SessionCollection | null = null
  private commandTail: Promise<void> = Promise.resolve()

  constructor(private readonly dependencies: SessionApplicationDependencies) {}

  initialize(defaultTitle: string): Promise<SessionDocument> {
    return this.enqueue(async () => {
      const saved = await this.dependencies.repository.load()
      if (saved) {
        this.collection = SessionCollection.restore(saved)
      } else {
        const session = SessionAggregate.create({
          id: this.dependencies.nextId(),
          title: defaultTitle,
          now: this.dependencies.now(),
        })
        await this.saveAndPublish(SessionCollection.create(session))
      }
      return this.snapshot()
    })
  }

  snapshot(): SessionDocument {
    return this.requireCollection().snapshot()
  }

  current(): ConversationSessionSnapshot {
    return this.requireCollection().current().snapshot()
  }

  async create(command: CreateSessionCommand): Promise<ConversationSessionSnapshot> {
    return this.commit(collection => {
      const session = SessionAggregate.create({
        id: this.dependencies.nextId(),
        title: command.title,
        characterId: command.characterId,
        workspaceGrantId: command.workspaceGrantId,
        now: this.dependencies.now(),
      })
      collection.add(session)
      return session.snapshot()
    })
  }

  async switchTo(sessionId: string): Promise<ConversationSessionSnapshot> {
    return this.commit(collection => {
      collection.switchTo(sessionId)
      return collection.current().snapshot()
    })
  }

  async rename(sessionId: string, title: string): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).rename(title, this.dependencies.now())
    })
  }

  async delete(sessionId: string): Promise<ConversationSessionSnapshot> {
    return this.commit(collection => {
      collection.delete(sessionId)
      return collection.current().snapshot()
    })
  }

  async bindCharacter(sessionId: string, characterId: string | null): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).bindCharacter(characterId, this.dependencies.now())
    })
  }

  /** 记住会话离开时的外观，切回该会话时即可恢复。 */
  async setCharacterState(sessionId: string, character: CharacterLookSnapshot | null): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).setCharacterState(character, this.dependencies.now())
    })
  }

  async setWorkspaceGrant(sessionId: string, workspaceGrantId: string | null): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).setWorkspaceGrant(workspaceGrantId, this.dependencies.now())
    })
  }

  async acceptUserMessage(
    sessionId: string,
    message: { messageId: string; text: string; images?: ConversationImage[] },
    characterId?: string | null,
  ): Promise<void> {
    await this.commit(collection => {
      const session = collection.get(sessionId)
      if (!session.snapshot().characterLocked && characterId !== undefined) {
        session.bindCharacter(characterId, this.dependencies.now())
      }
      session.acceptUserMessage(this.eventIdentity(), message)
    })
  }

  async recordToolCalls(
    sessionId: string,
    step: { stepId: string; calls: RecordedToolCall[]; visibleText?: string },
  ): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).recordToolCalls(this.eventIdentity(), step)
    })
  }

  async recordToolResult(
    sessionId: string,
    result: Omit<ToolExecutionCompleted, keyof EventIdentity | 'type'>,
  ): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).recordToolResult(this.eventIdentity(), result)
    })
  }

  async commitAssistantMessage(
    sessionId: string,
    message: Omit<AssistantMessageCommitted, keyof EventIdentity | 'type'>,
  ): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).commitAssistantMessage(this.eventIdentity(), message)
    })
  }

  async reviseAssistantMessage(
    sessionId: string,
    revision: { messageId: string; display?: string; voice?: string },
  ): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).reviseAssistantMessage(this.eventIdentity(), revision)
    })
  }

  async compactContext(
    sessionId: string,
    compaction: { summary: string; summarizedEventIds?: string[]; summarizedRounds?: number },
  ): Promise<void> {
    await this.commit(collection => {
      const session = collection.get(sessionId)
      session.compactContext(this.eventIdentity(), {
        summary: compaction.summary,
        summarizedEventIds: compaction.summarizedEventIds
          ?? session.contextEventIdsForSummarizedRounds(compaction.summarizedRounds ?? 0),
      })
    })
  }

  async addCheckpoint(sessionId: string, checkpoint: SessionCheckpoint): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).addCheckpoint(checkpoint, this.dependencies.now())
    })
  }

  async markCheckpointWorkspaceChanges(sessionId: string, checkpointId: string): Promise<void> {
    await this.commit(collection => {
      collection.get(sessionId).markCheckpointWorkspaceChanges(
        checkpointId,
        this.dependencies.now(),
      )
    })
  }

  async clearConversation(sessionId: string): Promise<ClearedConversationResult> {
    return this.commit(collection => (
      collection.get(sessionId).clearConversation(this.dependencies.now())
    ))
  }

  async rollbackToUserMessage(sessionId: string, messageId: string): Promise<SessionRollbackResult> {
    return this.commit(collection => (
      collection.get(sessionId).rollbackToUserMessage(messageId, this.dependencies.now())
    ))
  }

  private async saveAndPublish(collection: SessionCollection): Promise<void> {
    await this.dependencies.repository.save(collection.snapshot())
    this.collection = collection
  }

  private commit<T>(mutation: (collection: SessionCollection) => T): Promise<T> {
    return this.enqueue(async () => {
      const draft = this.requireCollection().fork()
      const result = mutation(draft)
      await this.saveAndPublish(draft)
      return result
    })
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const operation = this.commandTail.then(run)
    this.commandTail = operation.then(() => undefined, () => undefined)
    return operation
  }

  private eventIdentity(): EventIdentity {
    return {
      eventId: this.dependencies.nextId(),
      occurredAt: this.dependencies.now(),
    }
  }

  private requireCollection(): SessionCollection {
    if (!this.collection) throw new Error('Session application service is not initialized')
    return this.collection
  }
}
