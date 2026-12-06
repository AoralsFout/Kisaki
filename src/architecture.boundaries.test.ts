import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import * as ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import { parse as parseVue } from 'vue/compiler-sfc'

const SOURCE_ROOT = join(process.cwd(), 'src')
const DOMAIN_ROOT = join(SOURCE_ROOT, 'domain')
const AGENT_ROOT = join(SOURCE_ROOT, 'agent')
const APPLICATION_ROOT = join(SOURCE_ROOT, 'application')
const AI_ROOT = join(SOURCE_ROOT, 'ai')
const FRAMEWORK_IMPORT = /^(?:vue(?:-i18n)?(?:$|\/)|pinia(?:$|\/)|@(?:vue|tauri-apps)\/)/

function collectSourceFiles(root: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory() && entry.name !== '__tests__') files.push(...collectSourceFiles(path))
    else if (entry.isFile() && /\.(?:ts|tsx|vue)$/.test(entry.name) && !/\.(?:d|test|testkit)\.tsx?$/.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

const productionFiles = collectSourceFiles(SOURCE_ROOT).sort()
const contents = new Map<string, string>()

beforeAll(async () => {
  // 一次读取源码，所有架构规则复用同一批输入。
  await Promise.all(productionFiles.map(async file => {
    contents.set(file, await readFile(file, 'utf8'))
  }))
}, 30_000)

function sourceFiles(root: string): string[] {
  return productionFiles.filter(file => !relative(root, file).startsWith('..'))
}

function sourceOf(file: string): string {
  return contents.get(file) ?? readFileSync(file, 'utf8')
}

function scriptParts(source: string, file: string): { source: string; file: string; external?: string }[] {
  if (extname(file) !== '.vue') return [{ source, file }]
  const { descriptor } = parseVue(source, { filename: file, ignoreEmpty: false })
  return [descriptor.script, descriptor.scriptSetup].flatMap(block => block
    ? [{ source: block.content, file: file + '.' + (block.lang ?? 'js'), external: block.src }]
    : [])
}

function syntaxTree(source: string, file = 'architecture-guard.ts'): ts.SourceFile {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
}

function importsOf(source: string, file = 'architecture-guard.ts'): string[] {
  const specifiers: string[] = []
  const add = (value: ts.Node | undefined) => {
    if (value && ts.isStringLiteralLike(value)) specifiers.push(value.text)
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier)
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression)
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal)
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0])
    ts.forEachChild(node, visit)
  }
  for (const part of scriptParts(source, file)) {
    if (part.external) specifiers.push(part.external)
    visit(syntaxTree(part.source, part.file))
  }
  return specifiers
}

const productionPaths = new Set(productionFiles)
const configPath = join(process.cwd(), 'tsconfig.json')
const tsConfig = ts.readConfigFile(configPath, ts.sys.readFile)
if (tsConfig.error) throw new Error(ts.flattenDiagnosticMessageText(tsConfig.error.messageText, '\n'))
const { options: compilerOptions, errors: configErrors } = ts.convertCompilerOptionsFromJson(
  tsConfig.config.compilerOptions,
  dirname(configPath),
)
if (configErrors.length) throw new Error(ts.flattenDiagnosticMessageText(configErrors[0].messageText, '\n'))

const resolutionCache = ts.createModuleResolutionCache(
  dirname(configPath),
  file => ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(),
  compilerOptions,
)

function resolveProjectModule(importer: string, dependency: string): string | undefined {
  // Vite 查询参数只影响资源加载方式，依赖仍指向同一个文件。
  const specifier = dependency.split('?', 1)[0]
  const module = ts.resolveModuleName(specifier, importer, compilerOptions, ts.sys, resolutionCache)
    .resolvedModule
  if (module && !module.isExternalLibraryImport) return resolve(module.resolvedFileName)
  // Vue、样式及其他交给 Vite 的资源可通过显式路径引用。
  if (specifier.startsWith('.')) {
    const target = resolve(dirname(importer), specifier)
    if (ts.sys.fileExists(target)) return target
  }
}

function resolveProductionModule(importer: string, dependency: string): string | undefined {
  const target = resolveProjectModule(importer, dependency)
  return target && productionPaths.has(target) ? target : undefined
}

function localImportGraph(): Map<string, string[]> {
  return new Map(productionFiles.map(file => {
    const dependencies = importsOf(sourceOf(file), file)
      .map(dependency => resolveProductionModule(file, dependency))
      .filter((dependency): dependency is string => dependency !== undefined)
    return [file, dependencies]
  }))
}

function findDependencyCycle(graph: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const visited = new Set<string>()
  const stack: string[] = []
  const active = new Set<string>()
  function visit(file: string): string[] | undefined {
    if (active.has(file)) return [...stack.slice(stack.indexOf(file)), file]
    if (visited.has(file)) return
    visited.add(file)
    active.add(file)
    stack.push(file)
    for (const target of graph.get(file) ?? []) {
      const cycle = visit(target)
      if (cycle) return cycle
    }
    stack.pop()
    active.delete(file)
  }

  for (const file of graph.keys()) {
    const cycle = visit(file)
    if (cycle) return cycle
  }
}

type BoundaryLayer = 'tool' | 'application' | 'ai' | 'tool-contract'

/**
 * 把相对模块说明符解析为仓库内的层级路径。
 *
 * 架构规则只在这里按真实路径分类，不用 `source.includes('store')` 之类的
 * 关键词匹配；这样组合根和基础设施适配器可以合法读取 Store，而工具层不能。
 */
function localTarget(importer: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const target = resolve(dirname(importer), specifier).replace(/\\/g, '/')
  return relative(SOURCE_ROOT, target).replace(/\\/g, '/')
}

function isPathWithinRoot(target: string | null, root: string): boolean {
  return target === root || target?.startsWith(`${root}/`) === true
}

function boundaryViolation(layer: BoundaryLayer, importer: string, specifier: string): string | null {
  const target = localTarget(importer, specifier)
  const normalizedSpecifier = specifier.toLowerCase()

  if (layer === 'tool' && isPathWithinRoot(target, 'stores')) return '工具实现不得依赖界面 Store'
  if ((layer === 'application' || layer === 'ai') && isPathWithinRoot(target, 'agent')) {
    return 'application/AI 不得依赖 Agent 具体实现'
  }
  if (layer === 'tool-contract') {
    if (
      isPathWithinRoot(target, 'agent') ||
      isPathWithinRoot(target, 'application') ||
      isPathWithinRoot(target, 'ai') ||
      isPathWithinRoot(target, 'infrastructure') ||
      isPathWithinRoot(target, 'stores') ||
      isPathWithinRoot(target, 'components') ||
      normalizedSpecifier === 'vue' ||
      normalizedSpecifier === 'pinia' ||
      normalizedSpecifier.startsWith('@tauri-apps/')
    ) return '共享工具契约不得反向依赖实现层、应用层或界面层'
  }
  return null
}

function boundaryViolations(layer: BoundaryLayer, importer: string, source: string): string[] {
  return importsOf(source, importer)
    .map(specifier => {
      const reason = boundaryViolation(layer, importer, specifier)
      return reason ? `${relative(SOURCE_ROOT, importer)} -> ${specifier}: ${reason}` : null
    })
    .filter((violation): violation is string => violation !== null)
}

/**
 * 架构守卫只检查语法树中的标识符和成员调用，不把注释或字符串里的说明文字当成生产路径。
 * 这样新增日志、文档注释或错误文案时，不会误报为旧恢复 API 的重新引入。
 */
function identifiersOf(source: string, file = 'architecture-guard.ts'): Set<string> {
  const identifiers = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.add(node.text)
    ts.forEachChild(node, visit)
  }
  for (const part of scriptParts(source, file)) visit(syntaxTree(part.source, part.file))
  return identifiers
}

function accessPath(expression: ts.Expression): string | null {
  if (expression.kind === ts.SyntaxKind.ThisKeyword) return 'this'
  if (ts.isIdentifier(expression)) return expression.text
  if (!ts.isPropertyAccessExpression(expression)) return null
  const parent = accessPath(expression.expression)
  return parent ? `${parent}.${expression.name.text}` : null
}

function memberCallsOf(source: string): string[] {
  const calls: string[] = []
  const tree = syntaxTree(source)
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const path = accessPath(node.expression)
      if (path) calls.push(path)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return calls
}

function tauriMarkerUses(source: string, file: string, allowLegacyPlatform = false): string[] {
  const markers: string[] = []
  const visit = (node: ts.Node): void => {
    const parent = node.parent
    const staticName = ts.isIdentifier(node) || (ts.isStringLiteralLike(node) && parent && (
      ts.isElementAccessExpression(parent) || ts.isBindingElement(parent)
      || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InKeyword)
    ))
    if (staticName && (node.text === '__TAURI__' || node.text === '__TAURI_INTERNALS__')) {
      const legacyPlatform = allowLegacyPlatform && node.text === '__TAURI_INTERNALS__'
        && ts.isPropertyAccessExpression(parent) && ts.isPropertyAccessExpression(parent.parent)
        && parent.parent.expression === parent && parent.parent.name.text === 'platform'
      if (!legacyPlatform) markers.push(node.text)
    }
    ts.forEachChild(node, visit)
  }
  for (const part of scriptParts(source, file)) {
    visit(ts.createSourceFile(part.file, part.source, ts.ScriptTarget.Latest, true))
  }
  return markers
}

describe('architecture boundaries', () => {
  it('prevents cycles between production modules and keeps the composition root at the entry point', () => {
    const graph = localImportGraph()
    const cycle = findDependencyCycle(graph)
    expect(cycle?.map(file => relative(SOURCE_ROOT, file)).join(' -> ')).toBeUndefined()

    const root = join(SOURCE_ROOT, 'compositionRoot.ts')
    const boot = join(SOURCE_ROOT, 'main.ts')
    const rootConsumers = [...graph].filter(([, dependencies]) => dependencies.includes(root))
    expect(rootConsumers.map(([file]) => file)).toEqual([boot])
  })

  it('reads Vue script types and literal dynamic imports without matching comments', () => {
    const source = [
      "<script setup lang='ts'>",
      "// import './comment'",
      "import type { State } from './state'",
      "type Result = import('./result').Result",
      "const load = () => import('./lazy')",
      "</script>",
    ].join('\n')
    expect(importsOf(source, 'example.vue')).toEqual(['./state', './result', './lazy'])
    expect(resolveProductionModule(join(SOURCE_ROOT, 'stores', 'chat.ts'), '../compositionRoot.js'))
      .toBe(join(SOURCE_ROOT, 'compositionRoot.ts'))
    expect(resolveProductionModule(join(DOMAIN_ROOT, 'tools', 'contracts.ts'), '../../components/Character.vue?raw'))
      .toBe(join(SOURCE_ROOT, 'components', 'Character.vue'))
    expect(resolveProjectModule(join(DOMAIN_ROOT, 'tools', 'contracts.ts'), '../../utils/logSchema.generated'))
      .toBe(join(SOURCE_ROOT, 'utils', 'logSchema.generated.d.ts'))
    expect(findDependencyCycle(new Map([['a', ['b']], ['b', ['c']], ['c', ['a']]])))
      .toEqual(['a', 'b', 'c', 'a'])
  })

  it('keeps tool implementations away from UI stores', () => {
    const violations: string[] = []
    for (const file of sourceFiles(AGENT_ROOT)) {
      violations.push(...boundaryViolations('tool', file, sourceOf(file)))
    }
    expect(violations).toEqual([])
  })

  it('keeps application and AI layers away from concrete Agent implementations', () => {
    const violations: string[] = []
    for (const [layer, root] of [['application', APPLICATION_ROOT], ['ai', AI_ROOT]] as const) {
      for (const file of sourceFiles(root)) {
        violations.push(...boundaryViolations(layer, file, sourceOf(file)))
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps the shared tool contract independent from both sides of the boundary', () => {
    const violations: string[] = []
    const contractRoot = join(DOMAIN_ROOT, 'tools')
    for (const file of sourceFiles(contractRoot)) {
      violations.push(...boundaryViolations('tool-contract', file, sourceOf(file)))
    }
    expect(violations).toEqual([])
  })

  it('keeps execution policy and character behavior on the neutral tools port', () => {
    const policy = readFileSync(join(SOURCE_ROOT, 'agent', 'toolExecutionPolicy.ts'), 'utf8')
    expect(importsOf(policy).filter(specifier => specifier.includes('/application/'))).toEqual([])

    const contracts = readFileSync(join(DOMAIN_ROOT, 'tools', 'contracts.ts'), 'utf8')
    expect(contracts).not.toContain('ToolCharacterRuntimePort')
    expect(contracts).not.toMatch(/\b(?:setLook|setScreenPose|playMotion)\s*\(/)

    const ports = readFileSync(join(DOMAIN_ROOT, 'tools', 'ports.ts'), 'utf8')
    expect(ports).not.toContain('CharacterToolRuntimePort')
    expect(ports).toContain('ToolCharacterRuntimePort')
    expect(ports).not.toContain('/application/')
  })

  it('uses controlled violations to prove each boundary rule fails closed', () => {
    const toolFile = join(AGENT_ROOT, 'tools', 'controlled-violation.ts')
    const applicationFile = join(APPLICATION_ROOT, 'conversation', 'controlled-violation.ts')
    const aiFile = join(AI_ROOT, 'controlled-violation.ts')
    const contractFile = join(DOMAIN_ROOT, 'tools', 'controlled-violation.ts')

    expect(boundaryViolations(
      'tool',
      toolFile,
      "import { useChatStore } from '../../stores'",
    )).toHaveLength(1)
    expect(boundaryViolations(
      'application',
      applicationFile,
      "import { readFileTool } from '../../agent'",
    )).toHaveLength(1)
    expect(boundaryViolations(
      'ai',
      aiFile,
      "import { executeToolCall } from '../agent'",
    )).toHaveLength(1)
    expect(boundaryViolations(
      'tool-contract',
      contractFile,
      "import { agentService } from '../../agent'",
    )).toHaveLength(1)
  })

  it('keeps the domain independent from other local layers and UI frameworks', () => {
    const violations: string[] = []
    for (const file of sourceFiles(DOMAIN_ROOT)) {
      if (extname(file) === '.vue') violations.push(relative(SOURCE_ROOT, file))
      for (const dependency of importsOf(sourceOf(file), file)) {
        const target = resolveProjectModule(file, dependency)
        const leavesDomain = target !== undefined && relative(DOMAIN_ROOT, target).startsWith('..')
        if (leavesDomain || FRAMEWORK_IMPORT.test(dependency)) {
          violations.push(`${relative(SOURCE_ROOT, file)} -> ${dependency}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps application services independent from UI, stores, and character and TTS implementations', () => {
    const adapterRoots = ['stores', 'components', 'infrastructure', 'presentation', 'character']
    const violations: string[] = []
    for (const file of sourceFiles(APPLICATION_ROOT)) {
      if (extname(file) === '.vue') violations.push(relative(SOURCE_ROOT, file))
      for (const dependency of importsOf(sourceOf(file), file)) {
        const target = resolveProjectModule(file, dependency)
        const localPath = target ? relative(SOURCE_ROOT, target).replace(/\\/g, '/') : null
        const concreteTts = isPathWithinRoot(localPath, 'tts') && localPath !== 'tts/types.ts'
        if (concreteTts || FRAMEWORK_IMPORT.test(dependency) || adapterRoots.some(root => isPathWithinRoot(localPath, root))) {
          violations.push(`${relative(SOURCE_ROOT, file)} -> ${dependency}`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('keeps the ConversationSession round orchestrator free of framework dependencies', () => {
    // 这条缝是本次重构唯一新增的对外缝，值得一条具名的、可追溯的断言；
    // 其余越界（stores / components / infrastructure）由上面那条泛化规则覆盖。
    const source = readFileSync(
      join(SOURCE_ROOT, 'application', 'conversation', 'conversationSession.ts'),
      'utf8',
    )
    // importsOf 现在也返回动态 import() 的说明符，`await import('pinia')` 同样在此拦下。
    for (const forbidden of ['vue', 'pinia', '@tauri-apps/']) {
      expect(importsOf(source).filter(specifier => specifier.includes(forbidden))).toEqual([])
    }
  })

  it('does not allow ChatStore to import SessionStore', () => {
    const chatStore = join(SOURCE_ROOT, 'stores', 'chat.ts')
    expect(importsOf(readFileSync(chatStore, 'utf8'))).not.toContain('./session')
  })

  it('keeps SessionStore on the single v2 aggregate persistence path', () => {
    const source = readFileSync(join(SOURCE_ROOT, 'stores', 'session.ts'), 'utf8')
    // 仓储与服务的构造已上移到组合根；store 只剩下「消费装配结果」这一条路径，
    // 既选不了实现，也回不到旧版会话格式。正面的构造断言见下一条。
    expect(source).not.toContain('new SessionApplicationService(')
    expect(source).not.toContain('new TauriSessionRepository()')
    expect(source).not.toContain('new MemorySessionRepository()')
    expect(source).not.toContain("invoke('sessions_load'")
    expect(source).not.toContain("invoke('sessions_save'")
    expect(source).not.toContain('localStorage')
    expect(source).not.toContain('exportContext()')
    expect(source).not.toContain('saveCurrentSession')
    expect(source).not.toMatch(/session\.messages\s*=/)
    expect(source).not.toMatch(/session\.context\s*=/)
  })

  it('keeps model history out of protocol snapshot round trips', () => {
    const forbidden = ['exportSnapshot', 'importSnapshot', 'ChatContextSnapshot']
    const violations: string[] = []
    for (const file of sourceFiles(SOURCE_ROOT)) {
      const identifiers = identifiersOf(sourceOf(file), file)
      for (const name of forbidden) {
        if (identifiers.has(name)) violations.push(`${relative(SOURCE_ROOT, file)} -> ${name}`)
      }
    }
    expect(violations).toEqual([])

    const contextPath = join(SOURCE_ROOT, 'infrastructure', 'conversation', 'chatContextModelContext.ts')
    const context = readFileSync(contextPath, 'utf8')
    const calls = memberCallsOf(context)
    expect(calls).toContain('this.context.replaceHistory')
    expect(calls).toContain('this.context.inspect')
    for (const legacyCall of [
      'this.context.exportSnapshot',
      'this.context.importSnapshot',
      'this.context.restoreUserImages',
      'this.context.snapshot',
      'this.context.restore',
    ]) expect(calls).not.toContain(legacyCall)
  })

  it('keeps UI transcript separate from the timeline model-history projection', () => {
    const chat = readFileSync(join(SOURCE_ROOT, 'stores', 'chat.ts'), 'utf8')
    const session = readFileSync(join(SOURCE_ROOT, 'stores', 'session.ts'), 'utf8')
    const adapter = readFileSync(join(SOURCE_ROOT, 'infrastructure', 'conversation', 'chatContextModelContext.ts'), 'utf8')
    const chatCalls = memberCallsOf(chat)
    const sessionCalls = memberCallsOf(session)
    const adapterIdentifiers = identifiersOf(adapter)

    expect(chatCalls.filter(call => call === 'context.loadModelProjection')).toHaveLength(2)
    expect(chatCalls).not.toContain('context.restoreUserImages')
    expect(chatCalls).not.toContain('context.restore')
    expect(sessionCalls).toContain('aggregate.projectModelContext')
    expect(adapterIdentifiers).not.toContain('ConversationUserTurn')
    expect(adapterIdentifiers).not.toContain('restoreUserImages')
  })

  it('assembles the v2 session persistence path only in the composition root', () => {
    // 「真机持久化还是内存兜底」这个选择只允许出现在组合根；它同时是服务与两个仓储适配器
    // 的唯一构造点，SessionStore 通过注入的装配工厂消费结果。
    const root = readFileSync(join(SOURCE_ROOT, 'compositionRoot.ts'), 'utf8')
    expect(root).toContain('new SessionApplicationService(')
    expect(root).toContain('new TauriSessionRepository()')
    expect(root).toContain('new MemorySessionRepository()')
  })

  it('does not restore the legacy character controller registries', () => {
    const legacyModules = new Set([
      join(SOURCE_ROOT, 'character', 'commandBus'),
      join(SOURCE_ROOT, 'agent', 'context'),
    ].map(path => path.toLowerCase()))
    const violations: string[] = []

    for (const file of sourceFiles(SOURCE_ROOT)) {
      for (const dependency of importsOf(sourceOf(file), file)) {
        if (!dependency.startsWith('.')) continue
        const resolved = resolve(dirname(file), dependency).toLowerCase()
        if (legacyModules.has(resolved)) violations.push(`${relative(SOURCE_ROOT, file)} -> ${dependency}`)
      }
    }

    expect(violations).toEqual([])
  })

  it('keeps approval lifecycle and tool policy execution in the tool execution adapter', () => {
    // 批准生命周期与工具策略执行原先长在 ChatStore 里，随工具执行端口的适配器搬到了
    // 基础设施层；store 只剩「订阅待决状态 + 转发用户决策」。
    const store = readFileSync(join(SOURCE_ROOT, 'stores', 'chat.ts'), 'utf8')
    const factory = readFileSync(
      join(SOURCE_ROOT, 'infrastructure', 'conversation', 'toolExecutionCoordinatorFactory.ts'),
      'utf8',
    )
    expect(factory).toContain('new ToolExecutionCoordinator(')
    expect(store).not.toContain('new ToolExecutionCoordinator(')
    expect(store).not.toContain('new ApprovalGateway(')
    for (const legacy of [
      'confirmResolver',
      'commandConfirmResolver',
      'screenCaptureConfirmResolver',
      'waitUserConfirm(',
      'waitCommandConfirm(',
      'waitScreenCaptureConfirm(',
    ]) expect(store).not.toContain(legacy)
  })

  it('keeps conversation lifecycle and stream protocol parsing in ConversationSession', () => {
    // 回合编排整体搬到了 ConversationSession：ChatStore 不再认识状态机、流解码、
    // 工具批次与语音播放，只剩投影订阅与命令转发。
    const store = readFileSync(join(SOURCE_ROOT, 'stores', 'chat.ts'), 'utf8')
    const session = readFileSync(
      join(SOURCE_ROOT, 'application', 'conversation', 'conversationSession.ts'),
      'utf8',
    )
    for (const moved of [
      'new ConversationCoordinator(',
      'conversationCoordinator.runTurns(',
      'new ModelStreamDecoder()',
      'interpretModelTurn(',
      'new AssistantMessageCoordinator(',
      'conversationCoordinator.commitToolCalls(',
      'conversationCoordinator.commitToolResult(',
      'chatSessionPort.',
      'ttsPlaybackOrchestrator.',
    ]) expect(store).not.toContain(moved)
    expect(store).not.toContain('new AbortController()')
    expect(store).not.toContain('abortController ===')
    expect(store).not.toMatch(/for\s*\(let turn = 0;/)
    expect(store).not.toContain("result.type === 'done'")
    expect(store).not.toContain("result.type === 'tools'")
    expect(store).not.toContain('JSON.parse(tc.function.arguments')
    expect(store).not.toContain('function triggerTts(')
    expect(store).not.toContain('lastTtsText')
    expect(store).not.toContain('speakTextStreaming(')
    expect(store).not.toContain('cancelSpeak(')
    // 派生量各只有一个写入点：applyProjection 里的这两个赋值。
    expect(store.match(/isProcessing\.value\s*=/g)).toHaveLength(1)
    expect(store.match(/isUsingTools\.value\s*=/g)).toHaveLength(1)

    // 搬到新家之后，这些规则仍要被断言，只是换了文件。
    for (const owned of [
      'new ConversationCoordinator(',
      'this.coordinator.runTurns(',
      'new ModelStreamDecoder()',
      'interpretModelTurn(',
      'new AssistantMessageCoordinator(',
      'this.coordinator.commitToolCalls(',
      'this.coordinator.commitToolResult(',
      'this.ports.session.recordToolCalls(',
      'this.ports.session.recordToolResult(',
    ]) expect(session).toContain(owned)
    expect(session).not.toContain("result.type === 'done'")
    expect(session).not.toContain('JSON.parse(tc.function.arguments')
    // 语音不在这里直接播放：回合只把已提交的消息交给语音端口。
    expect(session).not.toContain('ttsPlaybackOrchestrator')
    expect(session).toContain('this.ports.voice.play(')
    // 原先对 ChatStore 的计数断言（工具调用/结果各写一次）随会话事实端口搬到新家：
    // 会话事实只有这一条写入路径，多一处就会打破「先落库再进模型上下文」的顺序。
    expect(session.match(/this\.ports\.session\.recordToolCalls\(/g)).toHaveLength(1)
    expect(session.match(/this\.ports\.session\.recordToolResult\(/g)).toHaveLength(1)
  })

  it('routes presentation playback through the TTS playback owner', () => {
    const violations: string[] = []
    for (const file of sourceFiles(SOURCE_ROOT)) {
      const path = relative(SOURCE_ROOT, file).replace(/\\/g, '/')
      if (path.startsWith('tts/') || path.startsWith('application/tts/')) continue
      const source = sourceOf(file)
      if (/\b(?:speakTextStreaming|cancelSpeak)\s*\(/.test(source)) violations.push(path)
    }
    expect(violations).toEqual([])
  })

  it('keeps buffered provider protocols out of the central TTS engine', () => {
    const source = readFileSync(join(SOURCE_ROOT, 'tts', 'speak.ts'), 'utf8')
    expect(source).toContain('provider.synthesize(')
    expect(source).not.toContain('synthesizeWithGptSoVits(')
    expect(source).not.toMatch(/invoke<[^>]+>\('cosyvoice_tts'/)
    expect(source).not.toContain('getGptSoVitsCharacterParams')
  })

  it('keeps buffered audio playback behind sink ports', () => {
    const engine = readFileSync(join(SOURCE_ROOT, 'tts', 'speak.ts'), 'utf8')
    expect(engine).toContain('selectAudioSink(')
    expect(engine).not.toContain('playAudioBlob(')
    expect(engine).not.toContain('URL.createObjectURL(source.blob)')

    const gptSoVits = readFileSync(join(SOURCE_ROOT, 'tts', 'gptsovits.ts'), 'utf8')
    expect(gptSoVits).not.toContain('export function playAudioBlob(')

    for (const directory of ['sinks', 'streams', 'providers']) {
      const files = sourceFiles(join(SOURCE_ROOT, 'tts', directory))
      expect(files.length).toBeGreaterThan(0)
      for (const file of files) {
        const source = sourceOf(file)
        expect(source).not.toContain('/stores/')
        expect(source).not.toMatch(/from 'pinia'/)
      }
    }
  })

  it('keeps streaming transport and playback out of the TTS engine', () => {
    const engine = readFileSync(join(SOURCE_ROOT, 'tts', 'speak.ts'), 'utf8')
    expect(engine).toContain('findAudioSink(')
    expect(engine).not.toContain('new MediaSource(')
    expect(engine).not.toContain('addSourceBuffer')
    expect(engine).not.toContain('SourceBuffer')
    expect(engine).not.toContain('new Audio(')
    expect(engine).not.toContain('atob(')
    expect(engine).not.toContain('listen(')
    expect(engine).not.toContain('tts-audio-chunk')

    // 只有请求级通道适配器可以直接碰 Tauri Channel。
    const channelAdapter = readFileSync(join(SOURCE_ROOT, 'tts', 'streams', 'tauriChunkChannel.ts'), 'utf8')
    expect(channelAdapter).toContain('new Channel<TtsChunkPayload>()')
    const channelStream = readFileSync(join(SOURCE_ROOT, 'tts', 'streams', 'channelAudioStream.ts'), 'utf8')
    expect(channelStream).not.toContain('@tauri-apps/')
  })

  it('replaces the global TTS audio event with a request-scoped channel', () => {
    const rustTts = readFileSync(join(process.cwd(), 'src-tauri', 'src', 'tts.rs'), 'utf8')
    expect(rustTts).not.toContain('tts-audio-chunk')
    expect(rustTts).toContain('Channel<TtsChunk>')
  })

  it('keeps cross-window configuration listening in a single adapter', () => {
    const violations: string[] = []
    for (const file of sourceFiles(SOURCE_ROOT)) {
      if (file.endsWith(join('infrastructure', 'settings', 'localSettingsStore.ts'))) continue
      const source = sourceOf(file)
      if (/addEventListener\(\s*'storage'/.test(source)) violations.push(relative(SOURCE_ROOT, file))
    }
    expect(violations).toEqual([])
  })

  it('keeps secret-backed settings on the shared repository', () => {
    for (const relativePath of ['ai/client.ts', 'tts/config.ts', 'agent/tools/searchConfig.ts']) {
      const source = readFileSync(join(SOURCE_ROOT, ...relativePath.split('/')), 'utf8')
      expect(source).toContain('SecretBackedSettings')
      expect(source).not.toContain('localStorage.getItem')
      expect(source).not.toContain('localStorage.setItem')
      expect(source).not.toContain('persistSecret(')
      expect(source).not.toContain('resolveSecret(')
      expect(source).not.toContain('keychainDelete(')
    }
  })

  it('keeps Tauri environment detection in one adapter', () => {
    const migrations = join(SOURCE_ROOT, 'utils', 'crypto.ts')
    const adapter = join(SOURCE_ROOT, 'infrastructure', 'tauriEnvironment.ts')
    const violations = productionFiles.flatMap(file => file === adapter ? [] : (
      // 旧密文需要原样保留平台指纹读取。
      tauriMarkerUses(sourceOf(file), file, file === migrations)
        .map(marker => `${relative(SOURCE_ROOT, file)} -> ${marker}`)
    ))
    expect(violations).toEqual([])
    expect(tauriMarkerUses("window['__TAURI__']; '__TAURI_INTERNALS__' in window", 'fixture.ts'))
      .toEqual(['__TAURI__', '__TAURI_INTERNALS__'])
    expect(tauriMarkerUses('window.__TAURI_INTERNALS__?.platform', migrations, true)).toEqual([])
  })

  it('routes credential writes and resets through secret-backed settings', () => {
    const gateway = join(SOURCE_ROOT, 'utils', 'secretStore.ts')
    const consumers = sourceFiles(SOURCE_ROOT)
      .filter(file => importsOf(sourceOf(file), file)
        .some(dependency => resolveProductionModule(file, dependency) === gateway))
      .map(file => relative(SOURCE_ROOT, file).split('\\').join('/'))
      .sort()
    expect(consumers).toEqual(['agent/tools/searchConfig.ts', 'ai/client.ts', 'tts/config.ts'])
  })

  it('keeps outbound request policy in the shared executor', () => {
    // 业务层不得再自行实现超时/重试/传输选择
    for (const relativePath of ['ai/client.ts', 'agent/tools/searchHttp.ts', 'agent/tools/weather.ts', 'tts/api.ts']) {
      const source = readFileSync(join(SOURCE_ROOT, ...relativePath.split('/')), 'utf8')
      expect(source).toMatch(/\b(?:requestExecutor|executor)\.run/)
      expect(source).not.toContain('AbortSignal.timeout')
      expect(source).not.toMatch(/for \(let attempt/)
    }

    // SSE 帧解析属于传输层：业务客户端不得自行解码流
    const aiClient = readFileSync(join(SOURCE_ROOT, 'ai', 'client.ts'), 'utf8')
    expect(aiClient).toContain('readServerSentEvents(')
    expect(aiClient).not.toContain('TextDecoder')

    expect(existsSync(join(SOURCE_ROOT, 'ai', 'apiClient.ts'))).toBe(false)
  })

  it('installs cross-module services only from the composition root', () => {
    // 工具注册只能在组合根触发，模块加载不得再顺手注册
    const violations: string[] = []
    for (const file of sourceFiles(SOURCE_ROOT)) {
      const path = relative(SOURCE_ROOT, file).replace(/\\/g, '/')
      const source = sourceOf(file)
      // agent/index.ts 只是定义，组合根是唯一的调用点
      if (/\binitTools\(\)/.test(source) && path !== 'agent/index.ts' && path !== 'compositionRoot.ts') {
        violations.push(path)
      }
      if (path !== 'infrastructure/settings/localSettingsStore.ts'
        && /addEventListener\(\s*'storage'/.test(source)) {
        violations.push(`${path}:storage-listener`)
      }
    }
    expect(violations).toEqual([])

    const root = readFileSync(join(SOURCE_ROOT, 'compositionRoot.ts'), 'utf8')
    for (const installer of [
      'initTools()',
      'installLocalSettingsBridge()',
      'installMotionPreferenceSync()',
      'installTtsPlaybackTelemetry()',
    ]) {
      expect(root).toContain(installer)
    }
  })

  it('keeps the TTS engine surface limited to what callers use', () => {
    const engine = readFileSync(join(SOURCE_ROOT, 'tts', 'speak.ts'), 'utf8')
    // 批次播放只剩内部回退路径；对外只保留流式入口
    expect(engine).not.toContain('async speakText(')
    expect(engine).not.toContain('isSpeaking(')
    expect(engine).not.toContain('export function cancelSpeak(')

    const voices = ['speakText', 'speakTextStreaming', 'cancelSpeak', 'isSpeaking']
    const index = readFileSync(join(SOURCE_ROOT, 'tts', 'index.ts'), 'utf8')
    for (const name of voices) expect(index).not.toContain(name)
  })
})
