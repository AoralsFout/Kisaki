/**
 * Character Store 到角色工具运行时端口的适配器。
 *
 * 该适配器是唯一需要知道 Pinia Store facade 的角色工具接线点；工具模块和
 * 回合编排都只依赖 CharacterToolRuntimePort。
 */
import type { Pinia } from 'pinia'
import { useCharacterStore } from '../../stores/character'
import type { PoseKey } from '../../character/poses'
import type { ToolCharacterRuntimePort, ToolCharacterRuntimeState } from '../../domain/tools/ports'

export class CharacterStoreToolRuntimePort implements ToolCharacterRuntimePort {
  constructor(private readonly pinia: Pinia) {}

  state(): ToolCharacterRuntimeState {
    const store = useCharacterStore(this.pinia)
    const data = store.data
    const snapshot = store.getRuntimeSnapshot()
    return {
      identity: data ? { id: store.currentId, name: store.name } : null,
      data,
      render: snapshot.render ?? data?.render ?? null,
      look: snapshot.look,
      capabilities: snapshot.capabilities,
    }
  }

  setLook(change: Parameters<ToolCharacterRuntimePort['setLook']>[0]): boolean {
    return useCharacterStore(this.pinia).setVisualLook(change)
  }

  setScreenPose(pose: string): boolean {
    return useCharacterStore(this.pinia).setScreenPose(pose as PoseKey)
  }

  playMotion(group: string, index: number): Promise<boolean> {
    return useCharacterStore(this.pinia).playMotion(group, index)
  }
}
