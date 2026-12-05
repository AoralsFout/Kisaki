/**
 * Live2D 场景组合式 —— 加载/渲染/变换核心
 *
 * 把「CubismSetting+redirectPath 加载 + pixi app + sprite + 变换 + 生命周期」抽出，
 * 供桌宠（Live2DStage）与编辑器预览（Live2DPreview）共用。调用方通过 source 提供
 * 响应式的 id / live2d 配置 / 屏幕姿态；通过 options.onReady 叠加各自的副作用
 * （桌宠：注册控制器 + 穿透掩码；预览：无）。
 *
 * asset:// 加载必须用 CubismSetting + redirectPath（见设计 §10.1）；app 用
 * preserveDrawingBuffer 以便穿透掩码读取主画布 alpha（§10.2）。
 */
import { ref, watch, onMounted, onUnmounted, type Ref } from 'vue'
import { Config, CubismSetting, Live2DSprite, LogLevel, Priority } from 'easy-live2d'
import { Application, Ticker } from 'pixi.js'
import { loadLive2DManifest, live2dRedirect } from './manifest'
import type { Live2DManifest } from './manifest'
import type { Live2DCatalog } from '../../application/character/live2dCatalog'
import type { Live2DConfig } from '../../domain/character/definition'
import { getPose } from '../poses'
import type { PoseKey } from '../poses'
import { createLogger } from '../../utils/logger'
import { calculateLive2DLayout } from './layout'

const log = createLogger('Live2DScene')

export interface Live2DSceneSource {
  /** 当前角色 id */
  id: () => string
  /** 当前 live2d 配置（响应式 getter） */
  config: () => Live2DConfig | undefined
  /** 当前屏幕姿态预设 */
  screenPose: () => PoseKey
}

export interface Live2DSceneOptions {
  /** 模型 ready 后回调（桌宠用来注册控制器/掩码；预览不传） */
  onReady?: (sprite: Live2DSprite, catalog: Live2DCatalog) => void
  /** 卸载时回调（桌宠用来解绑控制器/掩码） */
  onDispose?: () => void
}

export function useLive2DScene(
  canvasRef: Ref<HTMLCanvasElement | undefined>,
  containerRef: Ref<HTMLElement | undefined>,
  source: Live2DSceneSource,
  options: Live2DSceneOptions = {},
) {
  const ready = ref(false)
  let app: Application | null = null
  let sprite: Live2DSprite | null = null
  let manifest: Live2DManifest | null = null
  let disposed = false
  let loadToken = 0
  let resizeObserver: ResizeObserver | null = null

  /** 按高度铺满（×scale），用中心锚点并让模型坐标偏移随显示比例缩放。 */
  function applyTransform() {
    if (!sprite || !containerRef.value) return
    const live2d = source.config()
    const preset = getPose(source.screenPose())
    const scale = live2d?.scale ?? 1
    const cw = containerRef.value.clientWidth || window.innerWidth
    const ch = containerRef.value.clientHeight || window.innerHeight
    const size = sprite.getModelCanvasSize?.()
    const aspect = size && size.height ? size.width / size.height : cw / ch
    const layout = calculateLive2DLayout({
      canvasWidth: cw,
      canvasHeight: ch,
      modelAspect: aspect,
      modelCanvasHeight: size?.height ?? ch,
      scale,
      pose: preset,
      offsetX: live2d?.offsetX,
      offsetY: live2d?.offsetY,
    })
    // easy-live2d 默认 anchor=(0,0)，显式使用模型中心；布局函数会把角色配置中的
    // 模型坐标偏移换算为当前显示像素，避免小窗口被固定大偏移推离画布。
    sprite.anchor.set(0.5)
    sprite.width = layout.width
    sprite.height = layout.height
    sprite.position.set(layout.x, layout.y)
  }

  async function setupModel() {
    const live2d = source.config()
    const id = source.id()
    if (!live2d?.model || !id) return
    const token = ++loadToken
    ready.value = false

    let mf: Live2DManifest
    try {
      mf = await loadLive2DManifest(id, { live2d })
    } catch (e) {
      log.error("live2_dscene.setup_model.error", `加载 Live2D 清单失败: ${(e as Error).message}`, e)
      return
    }
    if (disposed || token !== loadToken || !canvasRef.value) return
    manifest = mf

    if (sprite) {
      try { if (app) app.stage.removeChild(sprite); sprite.destroy() } catch { /* 忽略 */ }
      sprite = null
    }

    Config.MotionGroupIdle = mf.catalog.idleGroup
    Config.MouseFollow = live2d.mouseFollow ?? true
    Config.CubismLoggingLevel = LogLevel.LogLevel_Off

    const s = new Live2DSprite()
    const setting = new CubismSetting({ modelJSON: mf.modelJSON })
    setting.redirectPath(({ file }) => live2dRedirect(mf, file))
    s.init({ modelSetting: setting, ticker: Ticker.shared, draggable: false })
    sprite = s

    if (!app) {
      app = new Application()
      await app.init({
        canvas: canvasRef.value,
        backgroundAlpha: 0,
        preserveDrawingBuffer: true,
        autoDensity: true,
        resizeTo: containerRef.value,
        resolution: Math.max(window.devicePixelRatio || 1, 1),
      })
    }
    if (disposed || token !== loadToken) { try { s.destroy() } catch { /* 忽略 */ } return }

    app.stage.addChild(s)
    applyTransform()

    s.onLive2D('ready', () => {
      if (token !== loadToken) return
      ready.value = true
      applyTransform()
      options.onReady?.(s, mf.catalog)
      log.info("live2_dscene.setup_model.info", `Live2D scene ready: ${id} (idle=${mf.catalog.idleGroup})`, { id: id, mf_idle_group: mf.catalog.idleGroup })
    })
    s.onLive2D('hit', () => {
      if (manifest?.catalog.tapGroup && sprite) {
        void sprite.startMotion({ group: manifest.catalog.tapGroup, no: 0, priority: Priority.Normal })
      }
    })
  }

  // 模型/idle/tap/mouseFollow 或角色变化 → 重载；缩放/偏移/屏幕姿态 → 仅重排
  watch(
    () => [source.id(), source.config()?.model, source.config()?.idleMotionGroup,
      source.config()?.tapMotionGroup, source.config()?.mouseFollow],
    () => { void setupModel() },
  )
  watch(
    () => [source.config()?.scale, source.config()?.offsetX, source.config()?.offsetY, source.screenPose()],
    applyTransform,
  )
  window.addEventListener('resize', applyTransform)
  onMounted(() => {
    if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
      resizeObserver = new ResizeObserver(() => applyTransform())
      resizeObserver.observe(containerRef.value)
    }
  })

  void setupModel() // 初始加载

  onUnmounted(() => {
    disposed = true
    window.removeEventListener('resize', applyTransform)
    resizeObserver?.disconnect()
    resizeObserver = null
    options.onDispose?.()
    try { sprite?.destroy() } catch { /* 忽略 */ }
    try { app?.destroy() } catch { /* 忽略 */ }
    sprite = null
    app = null
  })

  return {
    ready,
    getSprite: () => sprite,
    reload: () => { void setupModel() },
  }
}
