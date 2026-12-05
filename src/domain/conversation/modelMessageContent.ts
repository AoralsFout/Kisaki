/** 用户附加或工具交给模型观察的图片。 */
export interface ConversationImage {
  id: string
  name: string
  mimeType: string
  size: number
  dataUrl: string
}

/** 发给模型的多模态正文。领域层只描述协议形状，不依赖 AI 适配器。 */
export type ModelContextContent = string | Array<
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: 'auto' } }
>

/** 实时请求与会话恢复共用的正文编码规则。 */
export function createModelMessageContent(
  text: string,
  images: readonly ConversationImage[],
): ModelContextContent {
  if (images.length === 0) return text
  return [
    { type: 'text', text },
    ...images.map(image => ({
      type: 'image_url' as const,
      image_url: { url: image.dataUrl, detail: 'auto' as const },
    })),
  ]
}
