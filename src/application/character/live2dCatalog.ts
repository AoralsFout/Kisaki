/** 编辑器和运行时共用的 Live2D 表情与动作目录。 */
export interface Live2DExpressionInfo { id: string; desc: string }
export interface Live2DMotionInfo { group: string; count: number; desc: string }

export interface Live2DCatalog {
  /** 可用表情（自动发现 + 注解描述） */
  expressions: Live2DExpressionInfo[]
  /** 可用动作组（自动发现 + 注解描述） */
  motions: Live2DMotionInfo[]
  /** 空闲动作组 */
  idleGroup: string
  /** 点击反应动作组（可选） */
  tapGroup?: string
}
