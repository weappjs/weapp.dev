import type { Key } from 'node:readline'
import type { CreateProgress, CreateWizardHooks, ScaffoldPlan } from '../commands/create/plan.js'
import type { DiagnosticCheck, DiagnosticReport } from '../commands/doctor.js'
import type { PackageManagerName, ProjectContext } from '../project/context.js'
import type { CatalogProject, CliContext, CliOptions, CliOutput } from '../types.js'
import type { ProjectPreview } from './preview.js'
import type { MouseEvent, TerminalFinish } from './session.js'
import type { ThemeName } from './theme.js'
import type { DesktopText } from './ui-surface-raster.js'
import path from 'node:path'
import process from 'node:process'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { mainProjects } from '../catalog.js'
import { displayCommand, npmExecArgs, scaffoldPlan } from '../commands/create/plan.js'
import { issueLines } from '../project/presentation.js'
import { sanitize, t } from '../shared.js'
import { TEMPLATE_DETAILS, TEMPLATES } from '../templates.js'
import { projectPreview } from './preview.js'
import { renderProjectPreview, renderScene } from './scenes.js'
import { clipLine, graphemes, padLine, TerminalSession } from './session.js'
import { placeStarLabels, renderStarAtlasLayers } from './star-atlas-raster.js'
import { bgCode, cardHiBg, clipEllipsis, DEFAULT_THEME, dimTheme, fg, fixedPill, getTheme, highlightRow, hoverRowBg, keycap, linkOsc8, mixHex, paneFooter, paneHeader, paneRow, pill, renderLogoSprite, rule, saveTheme, subBox, surfaceLine, THEME_SPECS, themeDescription, themeLabel, THEMES } from './theme.js'
import { compileDesktopUiFrame } from './ui-surface-raster.js'

const projectId = (project: CatalogProject) => project.slug || project.id || project.packageName
const content = (ctx: CliContext, project?: CatalogProject): Partial<CatalogProject['locales']['zh-CN']> => project?.locales?.[ctx.lang] || project?.locales?.['zh-CN'] || {}
const printable = (value: string) => value && ![...value].some(char => char.codePointAt(0)! < 32 || (char.codePointAt(0)! >= 127 && char.codePointAt(0)! <= 159))

function wrap(value: string | undefined, width: number): string[] {
  const lines = []
  let row = ''
  for (const char of graphemes(sanitize(value || ''))) {
    if (clipLine(row + char, width) !== row + char && row) {
      lines.push(row)
      row = ''
    }
    row += char
  }
  if (row) {
    lines.push(row)
  }
  return lines
}

function inputLine(value: string, width: number): string {
  const text = sanitize(value)
  if (clipLine(`› ${text}▏`, width) === `› ${text}▏`) {
    return `› ${text}▏`
  }
  let tail = ''
  for (const char of [...graphemes(text)].reverse()) {
    if (clipLine(`› …${char}${tail}▏`, width) !== `› …${char}${tail}▏`) {
      break
    }
    tail = char + tail
  }
  return `› …${tail}▏`
}

const colorPattern = new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`, 'g')
function resultLines(lines: string[], width: number): string[] {
  return lines.flatMap((line) => {
    const rows = wrap(line.replace(colorPattern, ''), width)
    return rows.length ? rows : ['']
  })
}

export interface ProjectBrowserOptions { all?: boolean, filtered?: boolean }
export interface CreateWizardResult { args: [string, string], options: CliOptions }
export type WorkbenchDispatch = (argv: string[]) => unknown | Promise<unknown>
interface ScreenBase {
  title?: string
  subtitle?: string
  selected?: number
  project?: CatalogProject
  preview?: { directory: string, template: string }
  parent?: WorkbenchScreen
}
export interface MenuEntry { value: string, label: string, description?: string, project?: undefined }
export interface ProjectEntry { value: CatalogProject, label: string, description?: string, project: CatalogProject }
export type WorkbenchEntry = MenuEntry | ProjectEntry
export interface MenuScreen extends ScreenBase { type: 'menu', entries: MenuEntry[], templates?: boolean, complete?: (value: string | null) => void }
export interface ProjectsScreen extends ScreenBase {
  type: 'projects'
  projects: CatalogProject[]
  allProjects: CatalogProject[]
  all: boolean
  filtered?: boolean
  query: string
  searchFocused?: boolean
  browse: boolean
  complete?: (value: CatalogProject | null) => void
}
export interface InputScreen extends ScreenBase { type: 'input', hint?: string, value: string, error?: string, complete?: (value: string | null) => void }
export interface SummaryScreen extends ScreenBase { type: 'summary', confirmation?: string, lines: string[], scroll?: number, complete?: (value: boolean | null) => void }
export interface DetailScreen extends ScreenBase { type: 'detail', project: CatalogProject, complete?: undefined }
export interface ResultScreen extends ScreenBase { type: 'result', context?: ProjectContext, labUrl?: string, lines: string[], scroll?: number, successAt?: number, complete?: undefined }
export interface PreparingScreen extends ScreenBase { type: 'preparing', cancel: () => void, complete?: undefined }
export interface ThemeScreen extends ScreenBase { type: 'theme', previousTheme: ThemeName, complete?: undefined }
export interface DoctorScreen extends ScreenBase {
  type: 'doctor'
  directory: string
  report: DiagnosticReport
  filter: 'all' | 'warn' | 'ok'
  jsonMode: boolean
  elapsedMs: number
  complete?: undefined
}
export interface LabLogRow { method: string, path: string, status: number, mime: string, ms: string }
export interface LabScreen extends ScreenBase {
  type: 'lab'
  url: string
  port: string
  feedback: string
  previewIndex: number
  tab: 'logs' | 'routes'
  running: boolean
  noOpen: boolean
  logs: LabLogRow[]
  complete?: undefined
}
export interface ProjectScreen extends ScreenBase {
  type: 'project'
  context: ProjectContext
  tab: 'scripts' | 'overview'
  query: string
  searchFocused?: boolean
  complete?: undefined
}
export type WorkbenchScreen = MenuScreen | ProjectsScreen | InputScreen | SummaryScreen | DetailScreen | ResultScreen | PreparingScreen | ThemeScreen | DoctorScreen | LabScreen | ProjectScreen
export type RequestScreen = MenuScreen | ProjectsScreen | InputScreen | SummaryScreen
export type RequestValue = string | CatalogProject | boolean
interface HitZone {
  x0: number
  x1: number
  y0: number
  y1: number
  action: () => void | Promise<void>
  id?: string
}

const LAB_PREVIEW_EMBLEMS = ['weapp-vite', 'weapp-tailwindcss', 'varo', 'weapp-sqlite', 'weapp'] as const
const TEMPLATE_EMBLEMS: Record<string, string> = {
  default: 'weapp-vite',
  wevu: 'vue-mini',
  tailwindcss: 'weapp-tailwindcss',
  react: 'rezor',
  rezor: 'rezor',
}
const TEMPLATE_ENTRY_FILES: Record<string, string> = {
  default: 'src/app.ts + index.wxml',
  wevu: 'src/app.vue (Wevu SFC)',
  tailwindcss: 'src/app.css (@import "tailwindcss")',
  react: 'src/App.tsx (React TSX)',
  rezor: 'src/App.tsx (React TSX)',
}
const TEMPLATE_BADGES: Record<string, [string, 'ok' | 'accent' | 'warn']> = {
  default: ['base', 'accent'],
  wevu: ['推荐', 'ok'],
  tailwindcss: ['css', 'accent'],
  react: ['tsx', 'warn'],
}

export class Workbench {
  readonly ctx: CliContext
  readonly dispatch: WorkbenchDispatch
  readonly session: TerminalSession
  readonly started: number
  readonly hall: MenuScreen
  readonly requests: Set<() => void>
  readonly abortController: AbortController
  readonly abortSignal: AbortSignal
  time: number
  lastTime: number
  paused: boolean
  focus: number
  focusFrom: number
  focusTo: number
  focusAt: number
  busy: boolean
  screen: WorkbenchScreen
  createProgress?: CreateProgress
  projectContext?: ProjectContext
  projectPending = true
  createInstall = false
  createDryRun = true
  createDirEditing = false
  hallQuery = ''
  hallSearchFocused = false
  hoveredKey = ''
  private hallTouched = false
  private progressAt = 0
  private previewFrom: ProjectPreview = projectPreview()
  private previewTo: ProjectPreview = projectPreview()
  private previewAt = 0
  private hitZones: HitZone[] = []
  private createCancellations = new Set<() => void>()
  private layoutCache?: {
    width: number
    height: number
    screen: WorkbenchScreen
    lang: CliContext['lang']
    theme: ThemeName
    color: boolean
    motion: boolean
    progressLabel: string
    hoveredKey: string
    value: ReturnType<Workbench['layout']>
  }

  finish: TerminalFinish = () => {}

  constructor(ctx: CliContext, dispatch: WorkbenchDispatch = () => 0) {
    this.ctx = ctx
    this.dispatch = dispatch
    this.session = new TerminalSession(ctx, { inlineImages: true })
    this.started = performance.now()
    this.time = 0
    this.lastTime = this.started
    this.paused = false
    this.focus = 0
    this.focusFrom = 0
    this.focusTo = 0
    this.focusAt = 0
    this.busy = false
    this.requests = new Set()
    this.abortController = new AbortController()
    this.abortSignal = this.abortController.signal
    this.hall = {
      type: 'menu',
      selected: 0,
      title: t(ctx, '开发工作台', 'WORKBENCH'),
      subtitle: t(ctx, '从一个小程序，开始。', 'Start with a mini-app.'),
      entries: [
        { value: 'create', label: t(ctx, '创建 weapp-vite 项目', 'Create with weapp-vite'), description: t(ctx, '原生、Wevu、React。选择你的起点。', 'Native, Wevu, React. Choose your starting point.') },
        { value: 'ecosystem', label: t(ctx, '探索 weapp 生态', 'Explore the weapp ecosystem'), description: t(ctx, '构建、样式、组件与存储。', 'Builds, styling, components, and storage.') },
        { value: 'doctor', label: t(ctx, '检查当前项目', 'Inspect your project'), description: t(ctx, '只读检查环境和工程配置。', 'Read-only environment and configuration checks.') },
        { value: 'lab', label: t(ctx, '打开视觉实验室', 'Open the visual lab'), description: t(ctx, '在浏览器里触碰粒子与星系。', 'Explore particles and galaxies in your browser.') },
        { value: 'more', label: t(ctx, '更多工具', 'More tools'), description: t(ctx, '其他生态、二维码、配色与特效。', 'Other ecosystems, QR codes, palettes, and effects.') },
      ],
    }
    this.screen = this.hall
  }

  private currentTheme(): ThemeName {
    return this.ctx.theme || DEFAULT_THEME
  }

  accent(value: string, selected = false): string {
    const theme = getTheme(this.currentTheme())
    return fg(selected ? theme.accent1 : theme.accent2, value, this.ctx.color, selected)
  }

  private canSearch(screen: WorkbenchScreen): boolean {
    if (!this.ctx.interactive) {
      return false
    }
    if (screen === this.hall) {
      return !this.busy
    }
    if (screen.type === 'projects') {
      return (screen.all ? screen.allProjects : screen.projects).length > 0
    }
    return screen.type === 'project' && screen.tab === 'scripts'
      && Object.keys(screen.context.manifest?.scripts || {}).length > 0
  }

  entries(screen: ProjectsScreen): ProjectEntry[]
  entries(screen: MenuScreen): WorkbenchEntry[]
  entries(screen?: WorkbenchScreen): WorkbenchEntry[]
  entries(screen: WorkbenchScreen = this.screen): WorkbenchEntry[] {
    if (screen.type === 'projects') {
      const pool = screen.all ? screen.allProjects : screen.projects
      const rawQuery = this.canSearch(screen) ? screen.query.trim().toLowerCase() : ''
      const query = rawQuery === 'tw' ? 'tailwind' : rawQuery
      return pool.filter(project => !query || JSON.stringify([projectId(project), project.locales, project.keywords]).toLowerCase().includes(query)).map(project => ({ value: project, label: content(this.ctx, project).name || projectId(project), description: content(this.ctx, project).tagline, project }))
    }
    if (screen.type !== 'menu') {
      return []
    }
    if (screen !== this.hall || !this.canSearch(screen) || !this.hallQuery.trim()) {
      return screen.entries
    }
    const query = this.hallQuery.trim().toLowerCase()
    const matchedCommands: WorkbenchEntry[] = screen.entries.filter(entry =>
      `${entry.value} ${entry.label} ${entry.description || ''}`.toLowerCase().includes(query),
    )
    const matchedProjects: WorkbenchEntry[] = (this.ctx.catalog || [])
      .filter(project => JSON.stringify([projectId(project), project.ecosystem, project.locales, project.keywords]).toLowerCase().includes(query))
      .map(project => ({
        value: project,
        label: content(this.ctx, project).name || projectId(project),
        description: content(this.ctx, project).tagline,
        project,
      }))
    return [...matchedCommands, ...matchedProjects]
  }

  private hideVisual(height: number): boolean {
    const screen = this.screen
    return ((screen.type === 'result' || screen.type === 'input' || screen.type === 'summary') && !screen.preview && !('labUrl' in screen && screen.labUrl))
      || ((screen.type === 'summary' || screen.type === 'result') && height < 24)
  }

  private formatHeaderLine(left: string, right: string, width: number): string {
    const gap = width - stringWidth(left) - stringWidth(right)
    return gap >= 1 ? `${left}${' '.repeat(gap)}${right}` : left
  }

  private statusDot(status: string | undefined, theme = getTheme(this.currentTheme())): string {
    if (status === 'beta') {
      return fg(theme.warn, '◐', this.ctx.color, true)
    }
    if (status === 'planned') {
      return fg(theme.muted, '○', this.ctx.color)
    }
    return fg(theme.ok, '●', this.ctx.color, true)
  }

  private menuBadge(value: string, theme = getTheme(this.currentTheme())): string {
    const map: Record<string, [string, string, string]> = {
      'project-status': ['status', theme.ok, theme.okBg],
      'project-install': ['install', theme.accent3, theme.skyBg],
      'project-scripts': ['scripts', theme.accent2, theme.accentBg],
      'create': ['create', theme.ok, theme.okBg],
      'ecosystem': ['6/11', theme.accent3, theme.skyBg],
      'doctor': [
        this.projectContext?.issues.length ? `${this.projectContext.issues.length} warn` : 'doctor',
        this.projectContext?.issues.length ? theme.warn : theme.accent2,
        this.projectContext?.issues.length ? theme.warnBg : theme.accentBg,
      ],
      'lab': ['lab', theme.accent3, theme.skyBg],
      'more': ['tools', theme.muted, theme.paneDeep],
      'all': ['11', theme.accent3, theme.skyBg],
      'qr': ['svg', theme.accent2, theme.accentBg],
      'palette': ['hex', theme.accent1, theme.accentBg],
      'fx': ['60fps', theme.ok, theme.okBg],
    }
    const item = map[value]
    return item ? pill(item[1], item[2], ` ${item[0]} `, this.ctx.color, false) : ''
  }

  private stageNodes(selectedValue: string | undefined, current?: CatalogProject, template?: string): readonly string[] | undefined {
    if (template) {
      const tplMap: Record<string, readonly string[]> = {
        default: ['weapp-vite', 'hmr', 'ts', 'wevu', 'tailwind', 'pack'],
        wevu: ['wevu', 'vue3', 'vite', 'ts', 'tailwind', 'miniapp'],
        tailwindcss: ['tailwind', 'wxss', 'vite', 'postcss', 'wevu', 'tokens'],
        react: ['rezor', 'react', 'hooks', 'tsx', 'vite', 'miniapp'],
        rezor: ['rezor', 'react', 'hooks', 'tsx', 'vite', 'miniapp'],
      }
      return tplMap[template] || tplMap.default
    }
    if (current) {
      const slug = current.slug
      const map: Record<string, readonly string[]> = {
        'weapp-vite': ['weapp-vite', 'hmr', 'ts', 'wevu', 'tailwind', 'pack'],
        'weapp-tailwindcss': ['tailwind', 'wxss', 'vite', 'postcss', 'wevu', 'tokens'],
        'weapp-pandacss': ['pandacss', 'tokens', 'zero-rt', 'wxss', 'ts', 'vite'],
        'weapp-stylex': ['stylex', 'atomic', 'wxss', 'meta', 'beta', 'vite'],
        'varo': ['varo', 'registry', 'dual-ui', 'copy-src', 'tokens', 'weapp'],
        'weapp-sqlite': ['sqlite', 'weapp-vite', 'sql', 'devtools', 'web', 'local'],
        'vite-plugin-taro': ['vpt', 'taro', 'vite', 'fast-hmr', 'plugins', 'build'],
        'vue-mini': ['vue-mini', 'vue3', 'reactivity', 'ts', 'miniapp', 'light'],
        'rezor': ['rezor', 'react', 'hooks', 'tsx', 'vite', 'miniapp'],
        'uni-helper': ['uni-helper', 'uni-app', 'vite', 'ts-types', 'vscode', 'dx'],
        'wot-ui': ['wot-ui', '70+ comps', 'dark-mode', 'ai-docs', 'uni-app', 'vue3'],
        'weapp': ['weapp-vite', 'tailwind', 'pandacss', 'stylex', 'varo', 'sqlite'],
      }
      return map[slug]
    }
    if (selectedValue === 'create') {
      return ['weapp-vite', 'hmr', 'ts', 'wevu', 'tailwind', 'pack']
    }
    if (selectedValue === 'doctor' || selectedValue === 'project-status') {
      const hasIssues = Boolean(this.projectContext?.issues.length)
      return [hasIssues ? 'lockfiles ▲' : 'lockfiles ✓', 'node ✓', 'manifest ✓', 'engines ✓', 'vite ✓', 'cfg ✓']
    }
    if (selectedValue === 'lab') {
      return ['weapp-vite', 'tailwind', 'pandacss', 'stylex', 'varo', 'sqlite']
    }
    if (selectedValue === 'more') {
      return ['qr svg', 'palette', 'wcag', 'matrix', 'fireworks', 'offline']
    }
    return ['weapp-vite', 'tailwind', 'pandacss', 'stylex', 'varo', 'sqlite']
  }

  private renderKeycapFooter(leftParts: string[], rightParts: string[], width: number, height: number, theme: ReturnType<typeof getTheme>, addHit: (x0: number, x1: number, y0: number, y1: number, action: () => void | Promise<void>) => void): string {
    const footerKeyAction = (token: string): (() => void | Promise<void>) | undefined => {
      const lower = token.toLowerCase()
      if (lower === 'enter' || lower === '↵' || lower === 'enter/c') {
        return () => this.key('', { name: 'return' }, this.finish)
      }
      if (lower === 'esc') {
        return () => this.key('', { name: 'escape' }, this.finish)
      }
      if (lower === 'tab') {
        return () => this.key('', { name: 'tab' }, this.finish)
      }
      if (lower === 'space' || token === '空格') {
        return () => this.key(' ', { name: 'space' }, this.finish)
      }
      if (lower === '←/→') {
        return () => this.key('', { name: 'right' }, this.finish)
      }
      if (/^[a-z]$/.test(lower)) {
        return () => this.key(lower, { name: lower }, this.finish)
      }
      return undefined
    }
    const color = this.ctx.color
    const inset = width >= 100 ? 3 : 1
    const separator = color ? (width >= 100 ? '   ' : '  ') : ' · '
    const separatorWidth = stringWidth(separator)
    const renderGroup = (parts: string[], maxWidth: number) => {
      const items: { text: string, action: ReturnType<typeof footerKeyAction>, start: number, width: number }[] = []
      let groupWidth = 0
      for (const part of parts) {
        const split = part.indexOf(' ')
        const token = split < 0 ? part : part.slice(0, split)
        const action = footerKeyAction(token)
        const caption = split < 0 ? '' : part.slice(split + 1)
        const keyLabel = this.session.asciiGlyphs && token === '↵' ? 'Enter' : token
        const key = color && (caption || action) ? keycap(keyLabel, true, theme) : fg(theme.muted, keyLabel, color)
        const text = caption ? `${key} ${fg(theme.muted, caption, color)}` : key
        const itemWidth = stringWidth(text)
        const start = groupWidth + (items.length ? separatorWidth : 0)
        if (start + itemWidth > maxWidth) {
          break
        }
        items.push({ text, action, start, width: itemWidth })
        groupWidth = start + itemWidth
      }
      return { items, text: items.map(item => item.text).join(separator), width: groupWidth }
    }
    const available = Math.max(0, width - 2 * inset)
    const right = renderGroup(rightParts, available)
    const left = renderGroup(leftParts, available - right.width - (right.width ? separatorWidth : 0))
    const rightStart = width - inset - right.width
    const registerGroup = (group: ReturnType<typeof renderGroup>, offset: number) => {
      for (const item of group.items) {
        if (color && item.action) {
          const firstCol = offset + item.start + 1
          addHit(firstCol, firstCol + item.width - 1, height, height, item.action)
        }
      }
    }
    registerGroup(left, inset)
    registerGroup(right, rightStart)
    const text = `${' '.repeat(inset)}${left.text}`
    return right.width ? `${text}${' '.repeat(rightStart - inset - left.width)}${right.text}${' '.repeat(inset)}` : text
  }

  private spliceOverlayRow(base: string, overlay: string, leftCol: number, totalWidth: number, bgHex: string): string {
    const ovWidth = stringWidth(overlay)
    const esc = String.fromCharCode(27)
    const slice = (line: string, from: number, to: number): string => {
      if (to <= from) {
        return ''
      }
      let col = 0
      let out = ''
      let activeSgr = ''
      const tokens = (line.match(new RegExp(`${esc}\\[[\\d;]*m|[^${esc}]+`, 'gu')) || [])
        .flatMap(token => token.startsWith('\u001B[') ? [token] : graphemes(token))
      for (const token of tokens) {
        if (token.startsWith('\u001B[')) {
          activeSgr = token === '\u001B[0m' ? '' : token
          if (col >= from && col < to) {
            out += token
          }
          continue
        }
        const w = stringWidth(token)
        if (w === 0) {
          if (col >= from && col < to) {
            out += token
          }
          continue
        }
        if (col >= from && col + w <= to) {
          if (!out && activeSgr) {
            out += activeSgr
          }
          out += token
        }
        else if (col < from && col + w > from) {
          out += ' '.repeat(Math.min(to, col + w) - from)
        }
        else if (col < to && col + w > to) {
          out += ' '.repeat(to - Math.max(from, col))
        }
        col += w
      }
      const pad = Math.max(0, (to - from) - stringWidth(out))
      return `${out}${' '.repeat(pad)}\u001B[0m`
    }
    const left = slice(base, 0, leftCol)
    const right = slice(base, leftCol + ovWidth, totalWidth)
    const bg = this.ctx.color ? bgCode(bgHex) : ''
    return `${left}${bg}${overlay}${right}`
  }

  private renderThemeModal(width: number, height: number, selectedIndex: number, theme = getTheme(this.currentTheme())): { rows: string[], width: number, itemRowRanges: Array<[number, number]> } {
    const modalWidth = Math.max(68, Math.min(90, width - 8))
    const inner = modalWidth - 4
    const roomy = height >= 28
    const extraBreath = height >= 32
    const topBorder = surfaceLine(fg(theme.borderFocus, `╭${'─'.repeat(Math.max(1, modalWidth - 2))}╮`, this.ctx.color), theme.bg, modalWidth, this.ctx.color)
    const rows: string[] = [topBorder]
    if (extraBreath) {
      rows.push(paneRow('', modalWidth, this.ctx.color, theme, true, theme.bg))
    }
    rows.push(
      paneRow(
        this.formatHeaderLine(
          `  ${fg(theme.text, t(this.ctx, '◆ 选择终端主题 · /theme', '◆ Select Theme · /theme'), this.ctx.color, true)}`,
          `${fg(theme.muted, t(this.ctx, '实时预览 · 回车持久化', 'Live Preview · Enter Save'), this.ctx.color)}  `,
          inner,
        ),
        modalWidth,
        this.ctx.color,
        theme,
        true,
        theme.bg,
      ),
      paneRow(` ${rule(Math.max(1, inner - 2), this.ctx.color, theme)} `, modalWidth, this.ctx.color, theme, true, theme.bg),
    )
    if (extraBreath) {
      rows.push(paneRow('', modalWidth, this.ctx.color, theme, true, theme.bg))
    }
    // Visible 4-color palette swatches matching theme-studio.html (1st dark canvas swatch tinted so it reads cleanly on paneHi).
    const swatchMap: Record<ThemeName, readonly [string, string, string, string]> = {
      prism: ['#2d3654', '#f472b6', '#a78bfa', '#60a5fa'],
      aurora: ['#1e3832', '#34d399', '#2dd4bf', '#60a5fa'],
      amber: ['#382e24', '#fbbf24', '#fb923c', '#4ade80'],
      paper: ['#f6f7f5', '#34405c', '#6d28d9', '#059669'],
    }
    const itemRowRanges: Array<[number, number]> = []
    const cardWidth = inner - 2
    const cardInner = cardWidth - 4
    const nameColWidth = Math.min(24, Math.max(18, Math.floor(cardInner * 0.30)))
    for (let index = 0; index < THEMES.length; index++) {
      const spec = THEME_SPECS[THEMES[index]]
      const active = index === selectedIndex
      const hovered = !active && this.hoveredKey === `theme:${index}`
      const startRow = rows.length
      const marker = active
        ? fg(theme.accent1, '›  ', this.ctx.color, true)
        : hovered
          ? fg(theme.accent2, '›  ', this.ctx.color, true)
          : fg(theme.muted, '·  ', this.ctx.color)
      const labelText = clipEllipsis(themeLabel(spec, this.ctx.lang), nameColWidth - 1)
      const nameCell = `${fg(active || hovered ? theme.text : theme.body, labelText, this.ctx.color, active)}${' '.repeat(Math.max(1, nameColWidth - stringWidth(labelText)))}`
      const sw = swatchMap[spec.id]
      const firstSwatch = theme.light && spec.id === 'paper' ? mixHex(sw[0], theme.border, 0.22) : sw[0]
      const swatches = this.ctx.color
        ? `${fg(firstSwatch, '■■', true)} ${fg(sw[1], '■■', true)} ${fg(sw[2], '■■', true)} ${fg(sw[3], '■■', true)}`
        : ''
      const badgeFg = spec.id === 'aurora' ? theme.ok : spec.id === 'amber' ? theme.warn : theme.accent2
      const activeBg = cardHiBg(theme)
      const rawBadgeBg = spec.id === 'aurora' ? theme.okBg : spec.id === 'amber' ? theme.warnBg : theme.accentBg
      const badgeBg = active ? mixHex(activeBg, badgeFg, theme.light ? 0.16 : 0.22) : rawBadgeBg
      const badge = pill(badgeFg, badgeBg, ` ${spec.badge} `, this.ctx.color, true)

      const descMax = Math.max(10, cardInner - 3 - nameColWidth - stringWidth(swatches) - 2)
      const descCell = fg(active || hovered ? theme.text : theme.body, clipEllipsis(themeDescription(spec, this.ctx.lang), descMax), this.ctx.color)
      const row1 = this.formatHeaderLine(`${marker}${nameCell} ${descCell}`, swatches, cardInner)
      // Align badge directly underneath the first letter of the theme title (3 cols after marker).
      const row2 = `   ${badge}`

      if (active) {
        const cardRows = subBox([row1, row2], cardWidth, this.ctx.color, theme, {
          bg: activeBg,
          border: theme.light ? mixHex(theme.border, theme.muted, 0.22) : mixHex(theme.border, theme.muted, 0.30),
          leftAccent: theme.accent1,
          outerBg: theme.bg,
        })
        for (const cr of cardRows) {
          rows.push(paneRow(` ${cr} `, modalWidth, this.ctx.color, theme, true, theme.bg))
        }
      }
      else if (hovered && this.ctx.color) {
        const hBg = hoverRowBg(theme)
        const hBar = surfaceLine(fg(theme.borderFocus, '▎', true), hBg, 1, true)
        const pad1 = ' '.repeat(Math.max(0, cardInner - stringWidth(row1)))
        const pad2 = ' '.repeat(Math.max(0, cardInner - stringWidth(row2)))
        const hr1 = `${hBar}${surfaceLine(` ${row1}${pad1}  `, hBg, cardWidth - 1, true)}`
        const hr2 = `${hBar}${surfaceLine(` ${row2}${pad2}  `, hBg, cardWidth - 1, true)}`
        rows.push(
          paneRow(` ${hr1} `, modalWidth, this.ctx.color, theme, true, theme.bg),
          paneRow(` ${hr2} `, modalWidth, this.ctx.color, theme, true, theme.bg),
        )
      }
      else {
        rows.push(
          paneRow(`   ${row1}   `, modalWidth, this.ctx.color, theme, true, theme.bg),
          paneRow(`   ${row2}   `, modalWidth, this.ctx.color, theme, true, theme.bg),
        )
      }
      if (roomy && index < THEMES.length - 1) {
        rows.push(paneRow('', modalWidth, this.ctx.color, theme, true, theme.bg))
      }
      itemRowRanges.push([startRow, rows.length - 1])
    }
    if (extraBreath) {
      rows.push(paneRow('', modalWidth, this.ctx.color, theme, true, theme.bg))
    }
    rows.push(
      paneRow(` ${rule(Math.max(1, inner - 2), this.ctx.color, theme)} `, modalWidth, this.ctx.color, theme, true, theme.bg),
      paneRow(
        this.formatHeaderLine(
          `  ${fg(theme.muted, t(this.ctx, '保存至 ', 'Saved to '), this.ctx.color)}${fg(theme.ok, '~/.config/weapp/theme.json', this.ctx.color)}`,
          `${fg(theme.muted, t(this.ctx, '↑↓ 实时切换 · Enter 确认 · Esc 还原', '↑↓ preview · Enter save · Esc cancel'), this.ctx.color)}  `,
          inner,
        ),
        modalWidth,
        this.ctx.color,
        theme,
        true,
        theme.bg,
      ),
    )
    if (extraBreath) {
      rows.push(paneRow('', modalWidth, this.ctx.color, theme, true, theme.bg))
    }
    rows.push(paneFooter(modalWidth, this.ctx.color, theme, true, theme.bg))
    return { rows, width: modalWidth, itemRowRanges }
  }

  private hallInspector(selectedValue: string | undefined, innerWidth: number, theme = getTheme(this.currentTheme())): { tag: string, title: string, pills: string[], tree: string[], cmd: string, captionSub: string } {
    const project = this.projectContext
    const pm = project?.packageManager.name || 'pnpm'
    const repoName = sanitize(project?.manifest?.name || (project?.projectRoot ? path.basename(project.projectRoot) : 'weapp'))
    if (selectedValue === 'project-status' && project) {
      const frameworks = project.frameworks.length ? project.frameworks.join(' · ') : project.kind
      const scriptCount = Object.keys(project.manifest?.scripts || {}).length
      return {
        tag: 'PROJECT',
        title: `${repoName} · ${t(this.ctx, '当前项目概览', 'Current project overview')}`,
        pills: [frameworks, pm, `Node ${process.versions.node}`],
        tree: [
          t(this.ctx, `目录：${sanitize(project.projectRoot)}`, `Root: ${sanitize(project.projectRoot)}`),
          t(this.ctx, `脚本：${scriptCount} 个可运行脚本 · 锁文件：${project.lockfiles.length} 个`, `Scripts: ${scriptCount} runnable · Lockfiles: ${project.lockfiles.length}`),
          t(this.ctx, `状态：${project.issues.length ? `${project.issues.length} 项待关注提示` : '结构正常，支持只读体检与脚本执行'}`, `Health: ${project.issues.length ? `${project.issues.length} notice(s)` : 'Healthy · read-only diagnostics ready'}`),
        ],
        cmd: '$ npx weapp doctor .',
        captionSub: t(this.ctx, '已识别本地工程上下文', 'Local project context detected'),
      }
    }
    if (selectedValue === 'project-install' && project) {
      return {
        tag: 'INSTALL',
        title: `${pm} install · ${t(this.ctx, '安全依赖安装', 'Safe dependency install')}`,
        pills: [pm, t(this.ctx, '先确认后执行', 'confirm-first')],
        tree: [
          t(this.ctx, `目录：${sanitize(project.projectRoot)}`, `Working dir: ${sanitize(project.projectRoot)}`),
          t(this.ctx, '执行前自动校验 Node 与包管理器版本及锁文件冲突', 'Validates Node, package manager version, and lockfile conflicts first'),
          t(this.ctx, '任务接管终端输出；按 Ctrl+C 可随时取消并安全返回', 'Streams directly in terminal; Ctrl+C cancels cleanly and returns'),
        ],
        cmd: `$ ${pm} install`,
        captionSub: t(this.ctx, '执行前展示完整确认页', 'Shows confirmation summary before running'),
      }
    }
    if (selectedValue === 'project-scripts' && project) {
      const scripts = Object.keys(project.manifest?.scripts || {})
      return {
        tag: 'SCRIPTS',
        title: `${repoName} · ${t(this.ctx, '项目脚本运行器', 'Project script runner')}`,
        pills: [`${scripts.length} scripts`, pm],
        tree: [
          t(this.ctx, `可用脚本：${scripts.slice(0, 6).join(' · ') || '无'}`, `Available: ${scripts.slice(0, 6).join(' · ') || 'none'}`),
          t(this.ctx, '选中脚本后预览完整命令与脚本内容，二次确认后执行', 'Previews full command and script body before confirmation'),
          t(this.ctx, '支持 Ctrl+C 清理子进程树并返回当前工作台', 'Cleans up child process trees cleanly on Ctrl+C'),
        ],
        cmd: `$ ${pm} run ${scripts[0] || 'dev'}`,
        captionSub: t(this.ctx, '交互式选择并运行 package.json 脚本', 'Pick and run declared package.json scripts'),
      }
    }
    if (selectedValue === 'ecosystem') {
      return {
        tag: 'CATALOG',
        title: `weapp projects · ${t(this.ctx, '11 个小程序生态项目', '11 mini-app ecosystem projects')}`,
        pills: ['6 weapp', '5 cross', '--json'],
        tree: [
          t(this.ctx, '核心构建与样式：weapp-vite / weapp-tailwindcss / weapp-pandacss', 'Core builds & styles: weapp-vite / tailwindcss / pandacss'),
          t(this.ctx, '前沿组件与数据：Varo (stable) / weapp-stylex / weapp-sqlite (beta)', 'UI & storage: Varo (stable) / weapp-stylex / weapp-sqlite (beta)'),
          t(this.ctx, '快捷键：Tab 切换全生态 · 输入关键词实时过滤 · D/R 打开文档与源码', 'Keys: Tab all ecosystems · Type to filter · D docs · R repo'),
        ],
        cmd: '$ npx weapp projects --ecosystem weapp',
        captionSub: t(this.ctx, '6 核心项目 · 按 Tab 探索全部 11 生态', '6 core projects · Tab for all 11'),
      }
    }
    if (selectedValue === 'doctor') {
      return {
        tag: 'DOCTOR',
        title: `weapp doctor · ${t(this.ctx, '严格只读工程体检', 'Read-only project diagnostics')}`,
        pills: ['read-only', 'zero-exec', '--json'],
        tree: [
          t(this.ctx, `环境检测：Node ${process.versions.node} · 包管理器版本与 engines 范围校验`, `Environment: Node ${process.versions.node} · manager & engines check`),
          t(this.ctx, '静态检查：锁文件一致性、依赖声明完整性、JSON/Vite 配置探测', 'Static audit: lockfiles, declared deps, JSON & Vite configs'),
          t(this.ctx, '只读保证：绝不加载执行用户配置代码、绝不修改项目文件', 'Read-only: never executes user configs or modifies project files'),
        ],
        cmd: '$ npx weapp doctor . --json',
        captionSub: t(this.ctx, '零副作用只读环境与配置诊断', 'Zero-side-effect environment & config checks'),
      }
    }
    if (selectedValue === 'lab') {
      return {
        tag: 'BROWSER',
        title: `weapp lab · ${t(this.ctx, '本地离线视觉实验室', 'Offline browser visual lab')}`,
        pills: ['127.0.0.1', '4 themes', 'PNG'],
        tree: [
          t(this.ctx, '仅绑定 127.0.0.1 封闭路由表，100% 离线加载字体与 11 个官方 Logo', 'Loopback 127.0.0.1 closed routes · 100% offline fonts & 11 logos'),
          t(this.ctx, '支持 3 套交互场景（生态星系 / 粒子字标 / 指针流场）与高清 PNG 导出', '3 interactive scenes (Ecosystem / Particles / Flow) + PNG export'),
          t(this.ctx, '自动同步当前终端主题（Prism / Aurora / Amber / Paper）到浏览器', 'Syncs active terminal theme (Prism / Aurora / Amber / Paper)'),
        ],
        cmd: `$ npx weapp lab --theme ${theme.id}`,
        captionSub: t(this.ctx, '浏览器三区空间星系与 Logo 粒子变形', '3-zone spatial galaxy & logo morph in browser'),
      }
    }
    if (selectedValue === 'more') {
      return {
        tag: 'TOOLS',
        title: `qr / palette / fx · ${t(this.ctx, '零依赖终端小工具箱', 'Zero-dependency terminal tools')}`,
        pills: ['QR SVG', 'WCAG', 'fx'],
        tree: [
          t(this.ctx, 'weapp qr：终端直接渲染可扫码二维码，支持管道与 --output svg', 'weapp qr: scannable terminal QR with stdin & --output svg'),
          t(this.ctx, 'weapp palette：输入 HEX 主色生成五阶色板与黑白字 WCAG 对比度', 'weapp palette: 5-step color scale with WCAG contrast grades'),
          t(this.ctx, 'weapp fx：logo / orbit / matrix / fireworks 四套确定性种子特效', 'weapp fx: deterministic logo / orbit / matrix / fireworks'),
        ],
        cmd: '$ npx weapp palette \'#a78bfa\' --format css',
        captionSub: t(this.ctx, '二维码 · 配色对比度 · 终端粒子特效', 'QR codes · contrast palettes · terminal fx'),
      }
    }
    if (selectedValue === 'all') {
      return {
        tag: 'CATALOG',
        title: `weapp projects --all · ${t(this.ctx, '全部 11 个小程序生态', 'All 11 mini-app ecosystems')}`,
        pills: ['11 projects', 'cross-stack', 'offline'],
        tree: [
          t(this.ctx, '涵盖 weapp 核心 6 项 + Vue Mini / Rezor / Taro / Uni / Wot UI', 'Covers 6 weapp core + Vue Mini / Rezor / Taro / Uni / Wot UI'),
          t(this.ctx, '内置实时关键词过滤，按 D 打开官方文档、按 R 打开源码仓库', 'Live keyword search; press D for docs or R for source repo'),
          t(this.ctx, '100% 离线快照数据，无需联网即可检索对比全部生态', '100% offline bundled catalog snapshot with instant search'),
        ],
        cmd: '$ npx weapp projects --all',
        captionSub: t(this.ctx, '全生态 11 项目离线目录与实时星图', 'Offline browser for all 11 mini-app projects'),
      }
    }
    if (selectedValue === 'qr') {
      return {
        tag: 'QR SVG',
        title: `weapp qr · ${t(this.ctx, '终端二维码与矢量导出', 'Terminal QR & SVG generator')}`,
        pills: ['UTF-8', '--output svg', 'stdin'],
        tree: [
          t(this.ctx, '直接在终端输出高对比度半块字符二维码，手机扫码即开', 'Renders scannable half-block QR codes directly in terminal'),
          t(this.ctx, '支持从管道 stdin 读取链接/文本，并导出无损矢量 SVG 文件', 'Supports stdin piping and lossless SVG file export'),
          t(this.ctx, '纯本地零网络生成，适合分享体验版链接与文档地址', 'Pure local zero-network generation for links & previews'),
        ],
        cmd: '$ npx weapp qr "https://weapp.dev" --output qr.svg',
        captionSub: t(this.ctx, '零依赖终端二维码与 SVG 导出', 'Zero-dependency terminal QR & SVG export'),
      }
    }
    if (selectedValue === 'palette') {
      return {
        tag: 'WCAG',
        title: `weapp palette · ${t(this.ctx, '五阶色板与对比度审计', '5-step palette & WCAG contrast')}`,
        pills: ['HEX', 'WCAG AA/AAA', '--format css'],
        tree: [
          t(this.ctx, '输入任意 HEX 主色，自动生成 50–900 五阶协调色板', 'Enter any HEX seed to build a balanced 5-step color scale'),
          t(this.ctx, '实时计算黑白文字 WCAG 对比度与 AA / AAA 达标评级', 'Computes live WCAG contrast ratios for light & dark text'),
          t(this.ctx, '支持 --format css / json 直接导出到小程序样式变量', 'Exports directly via --format css / json for mini-app tokens'),
        ],
        cmd: '$ npx weapp palette "#2ba245" --format css',
        captionSub: t(this.ctx, '主色阶梯生成与无障碍对比度检查', 'Color scale generation & WCAG contrast check'),
      }
    }
    if (selectedValue === 'fx') {
      return {
        tag: '60FPS',
        title: `weapp fx · ${t(this.ctx, '确定性终端视觉粒子特效', 'Deterministic terminal particle fx')}`,
        pills: ['logo', 'orbit', 'matrix', 'fireworks'],
        tree: [
          t(this.ctx, '内置 logo / orbit / matrix / fireworks 四套确定性种子动效', 'Includes 4 deterministic seeded effects: logo / orbit / matrix / fireworks'),
          t(this.ctx, '支持鼠标与键盘交互切换特效，按 Space 暂停、Q 安全退出', 'Interactive keyboard controls; Space pauses and Q exits cleanly'),
          t(this.ctx, '零外部依赖纯终端渲染，自动适配当前选中主题色板', 'Zero-dependency rendering adapting to your active theme palette'),
        ],
        cmd: '$ npx weapp fx fireworks',
        captionSub: t(this.ctx, '终端粒子特效演示与主题色板预览', 'Terminal particle showcase synced with active theme'),
      }
    }
    if (selectedValue?.startsWith('script:')) {
      const scriptName = selectedValue.slice('script:'.length)
      const scriptCmd = project?.manifest?.scripts?.[scriptName] || ''
      return {
        tag: 'SCRIPT',
        title: `${scriptName} · ${t(this.ctx, '项目脚本预览', 'Project script preview')}`,
        pills: [pm, 'package.json', 'confirm-first'],
        tree: [
          t(this.ctx, `脚本内容：${clipEllipsis(sanitize(scriptCmd || '—'), Math.max(12, innerWidth - 10))}`, `Command: ${clipEllipsis(sanitize(scriptCmd || '—'), Math.max(12, innerWidth - 10))}`),
          t(this.ctx, `执行目录：${clipEllipsis(sanitize(project?.projectRoot || '.'), Math.max(12, innerWidth - 10))}`, `Workdir: ${clipEllipsis(sanitize(project?.projectRoot || '.'), Math.max(12, innerWidth - 10))}`),
          t(this.ctx, '回车后进入二次确认页，确认才接管终端并支持 Ctrl+C 安全中止', 'Opens confirm-first summary; Ctrl+C cleans child processes'),
        ],
        cmd: `$ ${pm} run ${scriptName}`,
        captionSub: t(this.ctx, `选择并确认执行 ${pm} run ${scriptName}`, `Select and confirm ${pm} run ${scriptName}`),
      }
    }
    return {
      tag: 'CREATE',
      title: `weapp create · ${t(this.ctx, '引导式官方脚手架', 'Guided official scaffold')}`,
      pills: ['default', 'wevu', 'react'],
      tree: [
        t(this.ctx, '流程：目录校验 → 模板选择 → 摘要确认 → 产物验证', 'Flow: directory check → template picker → summary → verify'),
        t(this.ctx, '策略：默认仅创建不安装，追加 --install 显式安装依赖', 'Policy: creates cleanly first; pass --install to install deps'),
        t(this.ctx, '离线：--dry-run 零网络预览完整创建计划与实时项目星图', 'Offline: --dry-run previews full plan & constellation offline'),
      ],
      cmd: '$ npx weapp create weapp-vite my-app',
      captionSub: clipLine(t(this.ctx, '你的项目星图与实时模板预览', 'Project constellation & live template preview'), innerWidth),
    }
  }

  private doctorChecks(screen: DoctorScreen): DiagnosticCheck[] {
    const checks = screen.report.checks
    if (screen.filter === 'warn') {
      return checks.filter(item => item.severity === 'warning' || item.severity === 'error')
    }
    if (screen.filter === 'ok') {
      return checks.filter(item => item.severity === 'ok' || item.severity === 'info')
    }
    return checks
  }

  private projectScripts(screen: ProjectScreen): Array<[string, string]> {
    const all = Object.entries(screen.context.manifest?.scripts || {})
    const query = this.canSearch(screen) ? screen.query.trim().toLowerCase() : ''
    if (!query) {
      return all
    }
    return all.filter(([name, cmd]) => `${name} ${cmd}`.toLowerCase().includes(query))
  }

  private scriptBadge(name: string, theme: ReturnType<typeof getTheme>): string {
    const lower = name.toLowerCase()
    if (/(?:^|[:\-_])(?:dev|preview|start|serve|watch)(?:$|[:\-_])/.test(lower)) {
      return pill(theme.ok, theme.okBg, ' dev ', this.ctx.color, false)
    }
    if (/(?:^|[:\-_])(?:build|pack|deploy|release|publish|bundle|dist)(?:$|[:\-_])/.test(lower)) {
      return pill(theme.accent2, theme.accentBg, ' build ', this.ctx.color, false)
    }
    if (/(?:^|[:\-_])(?:test|check|verify|lint|typecheck|ci|e2e|smoke)(?:$|[:\-_])/.test(lower)) {
      return pill(theme.accent3, theme.skyBg, ' check ', this.ctx.color, false)
    }
    if (/(?:^|[:\-_])(?:prepare|sync|install|setup|init|stage|postinstall)(?:$|[:\-_])/.test(lower)) {
      return pill(theme.warn, theme.warnBg, ' setup ', this.ctx.color, false)
    }
    return pill(theme.muted, theme.paneDeep, ' run ', this.ctx.color, false)
  }

  private projectEmblem(context: ProjectContext): { slug: string, title: string } {
    const fw = context.frameworks[0] || ''
    const slug = fw === 'weapp-vite'
      ? 'weapp-vite'
      : fw === 'weapp-tailwindcss'
        ? 'weapp-tailwindcss'
        : fw === '@vue-mini/core'
          ? 'vue-mini'
          : fw === 'rezor'
            ? 'rezor'
            : fw === 'vite-plugin-taro'
              ? 'vite-plugin-taro'
              : 'weapp'
    const rawName = sanitize(context.manifest?.name || path.basename(context.projectRoot) || 'PROJECT')
    const shortName = rawName.replace(/^@[^/]+\//, '').toUpperCase().slice(0, 14) || 'PROJECT'
    return { slug, title: shortName }
  }

  private layout(width: number, viewportHeight: number, progressLabel: string) {
    const screen = this.screen
    const fullTheme = getTheme(this.currentTheme())
    const isThemeModal = screen.type === 'theme'
    const theme = isThemeModal ? dimTheme(fullTheme) : fullTheme
    const underlyingScreen = isThemeModal && screen.parent ? screen.parent : screen
    const searchable = this.canSearch(underlyingScreen)
    const entries = this.entries(underlyingScreen)
    if (isThemeModal) {
      screen.selected = Math.max(0, Math.min(screen.selected || 0, THEMES.length - 1))
    }
    else if (underlyingScreen.type === 'doctor') {
      const visibleChecks = this.doctorChecks(underlyingScreen)
      underlyingScreen.selected = Math.max(0, Math.min(underlyingScreen.selected || 0, Math.max(0, visibleChecks.length - 1)))
    }
    else if (underlyingScreen.type === 'project') {
      const visibleScripts = this.projectScripts(underlyingScreen)
      underlyingScreen.selected = Math.max(0, Math.min(underlyingScreen.selected || 0, Math.max(0, visibleScripts.length - 1)))
    }
    else {
      screen.selected = Math.max(0, Math.min(screen.selected || 0, entries.length - 1))
    }
    const current = underlyingScreen.project || entries[underlyingScreen.selected || 0]?.project
    const detail = content(this.ctx, current)
    const projects = mainProjects(this.ctx.catalog || [])
    const doctorList = underlyingScreen.type === 'doctor' ? this.doctorChecks(underlyingScreen) : []
    const activeCheck = underlyingScreen.type === 'doctor' ? doctorList[underlyingScreen.selected || 0] : undefined
    const projectScriptList = underlyingScreen.type === 'project' ? this.projectScripts(underlyingScreen) : []
    const activeScript = underlyingScreen.type === 'project' ? projectScriptList[underlyingScreen.selected || 0] : undefined
    const focusTo = underlyingScreen.type === 'doctor'
      ? (underlyingScreen.selected || 0) % 6
      : underlyingScreen.type === 'project'
        ? (underlyingScreen.selected || 0) % 6
        : underlyingScreen.type === 'lab'
          ? underlyingScreen.previewIndex % 6
          : current
            ? Math.max(0, projects.indexOf(current))
            : 0
    const hideVisual = this.hideVisual(viewportHeight)
    const wide = width >= 87 && viewportHeight >= 24 && !hideVisual
    const chromePadding = wide && viewportHeight >= 36 ? 1 : 0
    const height = viewportHeight - 2 * chromePadding
    const chromeGap = wide && height >= 32 ? 1 : 0
    const compact = width < 60 || height < 18
    const boxedLeft = wide && underlyingScreen.type !== 'result'
    const leftWidth = wide
      ? (boxedLeft ? Math.min(64, Math.max(36, Math.floor(width / 3))) : Math.min(38, Math.floor(width * 0.36)))
      : width - 2
    const leftBoxWidth = boxedLeft ? leftWidth + 4 : leftWidth
    const rightBoxWidth = wide ? Math.max(24, width - leftBoxWidth - 3) : width - 2
    const visualWidth = wide ? Math.max(18, rightBoxWidth - 4) : width - 2
    // Match constellation.css grid-template-rows: 1.04fr 1fr (~54% top stage / ~46% bottom inspector).
    const cockpitHeight = Math.max(8, height - 2 - 2 * chromeGap)
    const inspectorBoxHeight = wide ? Math.max(10, Math.min(14, Math.floor(cockpitHeight * 0.44))) : 0
    const stageBoxHeight = wide ? Math.max(8, cockpitHeight - inspectorBoxHeight) : 0
    const visualHeight = wide ? Math.max(4, stageBoxHeight - 4) : compact ? 3 : Math.min(underlyingScreen.preview ? 5 : 7, height - 13)
    const compactContentRow = 4 + (hideVisual ? 0 : Math.max(1, visualHeight))
    const available = Math.max(1, (wide ? cockpitHeight - (boxedLeft ? 2 : 3) : height - 5 - (hideVisual ? 0 : Math.max(1, visualHeight))))
    const progress = underlyingScreen.preview && underlyingScreen.type !== 'preparing' && this.createProgress ? ['', ...wrap(progressLabel, leftWidth)] : []
    const contentAvailable = Math.max(1, available - progress.length)

    const preview = underlyingScreen.preview && projectPreview(
      underlyingScreen.type === 'input' ? underlyingScreen.value : underlyingScreen.preview.directory,
      underlyingScreen.type === 'menu' && underlyingScreen.templates ? underlyingScreen.entries[underlyingScreen.selected || 0]?.value : underlyingScreen.preview.template,
    )
    const isWizard = Boolean(preview && underlyingScreen.type !== 'result')
    const wizardStep = underlyingScreen.type === 'input' ? 1 : underlyingScreen.type === 'menu' && underlyingScreen.templates ? 2 : 3

    const protocol = this.session.graphicsProtocol
    const repoLabel = this.projectContext && this.projectContext.kind !== 'unknown'
      ? sanitize(this.projectContext.manifest?.name || path.basename(this.projectContext.projectRoot))
      : sanitize(screen.subtitle || this.hall.subtitle || '')
    const themeBadge = pill(fullTheme.accent2, fullTheme.pillBg, ` ${fullTheme.label} `, this.ctx.color, true)
    let chromeTitle = `weapp · constellation-workbench${repoLabel ? ` · ${clipEllipsis(repoLabel, 24)}` : ''}`
    const motionBadge = this.session.asciiGlyphs ? ' * ASCII STAGE ' : ' ◆ 60fps BRAILLE STAGE '
    let rightChip = this.ctx.motion
      ? (this.paused ? pill(theme.warn, theme.warnBg, ' ⏸ PAUSED ', this.ctx.color, true) : pill(theme.accent2, theme.accentBg, motionBadge, this.ctx.color, true))
      : pill(theme.muted, theme.paneDeep, ' ○ STATIC ', this.ctx.color, false)

    if (isThemeModal) {
      chromeTitle = t(this.ctx, 'weapp · /theme picker · T 键呼出实时预览', 'weapp · /theme picker · T live preview')
      rightChip = pill(fullTheme.accent2, fullTheme.accentBg, ` THEME: ${fullTheme.label} (${fullTheme.badge}) `, this.ctx.color, true)
    }
    else if (underlyingScreen.type === 'doctor') {
      chromeTitle = `weapp doctor . · read-only diagnostics${repoLabel ? ` · ${clipEllipsis(repoLabel, 24)}` : ''}`
      const okCount = underlyingScreen.report.checks.filter(item => item.severity === 'ok').length
      const warnCount = underlyingScreen.report.checks.filter(item => item.severity === 'warning' || item.severity === 'error').length
      rightChip = pill(warnCount ? theme.warn : theme.ok, warnCount ? theme.warnBg : theme.okBg, ` ${okCount} OK · ${warnCount} WARN · ${underlyingScreen.elapsedMs}ms `, this.ctx.color, true)
    }
    else if (underlyingScreen.type === 'project') {
      const pCtx = underlyingScreen.context
      const pName = sanitize(pCtx.manifest?.name || path.basename(pCtx.projectRoot))
      const totalScripts = Object.keys(pCtx.manifest?.scripts || {}).length
      const pmTag = pCtx.packageManager.name
        ? `${pCtx.packageManager.name}${pCtx.packageManager.version ? `@${pCtx.packageManager.version}` : ''}`
        : pCtx.kind
      chromeTitle = `weapp project · ${clipEllipsis(pName, 26)} · ${pCtx.kind}`
      const issueCount = pCtx.issues.length + pCtx.packageManager.conflicts.length
      rightChip = pCtx.kind === 'invalid' || issueCount > 0
        ? pill(theme.warn, theme.warnBg, ` ▲ ${issueCount || 1} ISSUE · ${totalScripts} SCRIPTS `, this.ctx.color, true)
        : pill(theme.ok, theme.okBg, ` ● ${pmTag} · ${totalScripts} SCRIPTS `, this.ctx.color, true)
    }
    else if (underlyingScreen.type === 'lab') {
      chromeTitle = 'weapp lab · offline ecosystem galaxy · 127.0.0.1 loopback'
      rightChip = underlyingScreen.running
        ? pill(theme.ok, theme.okBg, ` ● SERVING :${underlyingScreen.port} · 19 ASSETS `, this.ctx.color, true)
        : pill(theme.err, theme.warnBg, ' ○ SERVER STOPPED ', this.ctx.color, true)
    }
    else if (underlyingScreen.type === 'projects') {
      chromeTitle = 'weapp projects · catalog browser · offline snapshot'
      rightChip = pill(theme.accent2, theme.accentBg, ` ${entries.length} / ${underlyingScreen.allProjects.length} PROJECTS `, this.ctx.color, true)
    }
    else if (isWizard) {
      chromeTitle = 'weapp create · guided-scaffold · create-weapp-vite'
      rightChip = pill(theme.accent2, theme.accentBg, ` ✓ PREFLIGHT READY `, this.ctx.color, true)
    }

    const hitZones: HitZone[] = []
    let cursorPos: { row: number, col: number } | undefined
    const addFrameHit = (x0: number, x1: number, y0: number, y1: number, action: () => void | Promise<void>, id?: string) => {
      if (x1 >= x0 && y1 >= y0) {
        hitZones.push({ x0, x1, y0: y0 + chromePadding, y1: y1 + chromePadding, action, id })
      }
    }
    const addHit: typeof addFrameHit = (x0, x1, y0, y1, action, id) =>
      addFrameHit(x0, x1, y0 + chromeGap, y1 + chromeGap, action, id)
    const chromeInset = width >= 100 && wide ? 3 : 1
    const rightChrome = `${isThemeModal ? rightChip : `${themeBadge} ${rightChip}`}${' '.repeat(chromeInset)}`
    const rightChromeWidth = stringWidth(rightChrome)
    const dots = `${' '.repeat(chromeInset)}${fg(theme.border, '● ● ●', this.ctx.color)}`
    const dotsWidth = stringWidth(dots)
    const titleEnd = width - rightChromeWidth - 2
    const title = clipEllipsis(chromeTitle, titleEnd - dotsWidth - 2)
    const titleWidth = stringWidth(title)
    const titleStart = Math.max(dotsWidth + 2, Math.min(Math.floor((width - titleWidth) / 2), titleEnd - titleWidth))
    const leftChrome = wide
      ? `${dots}${' '.repeat(titleStart - dotsWidth)}${fg(isThemeModal ? fullTheme.body : theme.body, title, this.ctx.color)}`
      : ` ${fg(theme.accent1, '◆', this.ctx.color, true)} ${fg(theme.accent2, 'WEAPP', this.ctx.color, true)} / ${fg(theme.text, screen.title || this.hall.title || '', this.ctx.color, true)}`
    const rightFits = width - stringWidth(leftChrome) - rightChromeWidth >= 1
    if (!isThemeModal && rightFits) {
      const themeBadgeW = stringWidth(themeBadge)
      const themeBadgeStart = Math.max(1, width - rightChromeWidth + 1)
      addFrameHit(themeBadgeStart, themeBadgeStart + themeBadgeW - 1, 1, 1, () => this.openThemeModal())
      const rightChipStart = themeBadgeStart + themeBadgeW + 1
      addFrameHit(rightChipStart, width - chromeInset, 1, 1, () => {
        if (underlyingScreen.type === 'doctor') {
          return this.key('w', { name: 'w' }, this.finish)
        }
        if (underlyingScreen.type === 'project') {
          return this.key('', { name: 'tab' }, this.finish)
        }
        if (underlyingScreen.type === 'lab') {
          return this.key('o', { name: 'o' }, this.finish)
        }
        if (underlyingScreen.type === 'projects' && !underlyingScreen.filtered) {
          return this.key('', { name: 'tab' }, this.finish)
        }
        return this.key(' ', { name: 'space' }, this.finish)
      })
    }

    const heading = surfaceLine(
      this.formatHeaderLine(leftChrome, rightChrome, width),
      isThemeModal ? fullTheme.chrome : theme.chrome,
      width,
      this.ctx.color,
    )
    const lines = wide
      ? [heading, ...(chromeGap ? [surfaceLine('', chromePadding ? fullTheme.chrome : theme.bg, width, this.ctx.color)] : [])]
      : [
          heading,
          surfaceLine(` ${fg(theme.muted, screen.subtitle || this.hall.subtitle || '', this.ctx.color)}`, theme.bg, width, this.ctx.color),
          surfaceLine(` ${rule(Math.max(1, width - 2), this.ctx.color, theme)}`, theme.bg, width, this.ctx.color),
        ]

    const renderStepper = (step: number) => {
      const segW = Math.max(8, Math.floor((leftWidth - 2) / 3))
      const lastW = Math.max(8, leftWidth - 2 - segW * 2)
      const chip = (idx: number, label: string, w: number) => {
        if (idx < step) {
          return fixedPill(`✓ ${idx} ${label}`, w, theme.ok, theme.okBg, this.ctx.color, false)
        }
        if (idx === step) {
          return fixedPill(`● ${idx} ${label}`, w, theme.text, theme.pillBg, this.ctx.color, true)
        }
        return fixedPill(`${idx} ${label}`, w, theme.muted, theme.paneDeep, this.ctx.color, false)
      }
      return `${chip(1, t(this.ctx, '目录', 'Dir'), segW)} ${chip(2, t(this.ctx, '模板', 'Tpl'), segW)} ${chip(3, t(this.ctx, '摘要', 'Plan'), lastW)}`
    }

    let left: string[] = []
    if (isThemeModal && !wide) {
      left.push(fg(fullTheme.muted, t(this.ctx, '↑/↓ 实时预览 · Enter 保存 · Esc 还原', '↑/↓ preview · Enter save · Esc cancel'), this.ctx.color), '')
      for (let index = 0; index < THEMES.length; index++) {
        const spec = THEME_SPECS[THEMES[index]]
        const active = index === (screen.selected || 0)
        const swatches = this.ctx.color
          ? ` ${fg(spec.accent1, '■', true)}${fg(spec.accent2, '■', true)}${fg(spec.accent3, '■', true)}`
          : ''
        const label = themeLabel(spec, this.ctx.lang)
        left.push(active ? `${this.accent(`› ${label}`, true)}${swatches}` : `  ${fg(fullTheme.body, label, this.ctx.color)}${swatches}`)
      }
      const focusedSpec = THEME_SPECS[THEMES[screen.selected || 0]]
      left.push('', ...wrap(themeDescription(focusedSpec, this.ctx.lang), leftWidth).map(row => fg(fullTheme.muted, row, this.ctx.color)))
      left.push('', fg(fullTheme.muted, '~/.config/weapp/theme.json', this.ctx.color))
    }
    else if (underlyingScreen.type === 'doctor') {
      const allCount = underlyingScreen.report.checks.length
      const warnCount = underlyingScreen.report.checks.filter(item => item.severity === 'warning' || item.severity === 'error').length
      const okCount = underlyingScreen.report.checks.filter(item => item.severity === 'ok' || item.severity === 'info').length
      const segW = Math.max(8, Math.floor((leftWidth - 2) / 3))
      const lastW = Math.max(8, leftWidth - 2 - segW * 2)
      const tabPill = (active: boolean, label: string, w: number) => active
        ? fixedPill(label, w, theme.text, theme.pillBg, this.ctx.color, true)
        : fixedPill(label, w, theme.muted, theme.paneDeep, this.ctx.color, false)
      const allTab = tabPill(underlyingScreen.filter === 'all', `${t(this.ctx, '全部', 'All')} ${allCount}`, segW)
      const warnTab = tabPill(underlyingScreen.filter === 'warn', `${t(this.ctx, '警告', 'Warn')} ${warnCount}`, segW)
      const okTab = tabPill(underlyingScreen.filter === 'ok', `${t(this.ctx, '通过', 'OK')} ${okCount}`, lastW)
      const docSpaced = Boolean(boxedLeft && this.ctx.color && cockpitHeight >= 28)
      if (docSpaced) {
        left.push('')
      }
      if (boxedLeft) {
        const tabY = 3 + left.length
        const setFilter = (filter: DoctorScreen['filter']) => () => {
          underlyingScreen.filter = filter
          underlyingScreen.selected = 0
          this.render()
        }
        addHit(4, 4 + segW - 1, tabY, tabY, setFilter('all'))
        addHit(4 + segW + 1, 4 + segW * 2, tabY, tabY, setFilter('warn'))
        addHit(4 + segW * 2 + 2, 4 + leftWidth - 1, tabY, tabY, setFilter('ok'))
      }
      left.push(`${allTab} ${warnTab} ${okTab}`, '')
      const listLimit = Math.max(1, Math.floor((cockpitHeight - (docSpaced ? 11 : 10)) / (docSpaced ? 3 : 2)))
      const first = Math.max(0, Math.min((underlyingScreen.selected || 0) - Math.floor(listLimit / 2), doctorList.length - listLimit))
      for (let index = first; index < Math.min(doctorList.length, first + listLimit); index++) {
        const check = doctorList[index]
        const active = index === underlyingScreen.selected
        const hovered = !active && this.hoveredKey === `doctor:${index}`
        const isWarn = check.severity === 'warning'
        const isErr = check.severity === 'error'
        const icon = isErr ? fg(theme.err, '✗', this.ctx.color, true) : isWarn ? fg(theme.warn, '▲', this.ctx.color, true) : fg(theme.ok, '✓', this.ctx.color, true)
        const badge = isErr
          ? pill(theme.err, theme.warnBg, ' err ', this.ctx.color, false)
          : isWarn
            ? pill(theme.warn, theme.warnBg, ' warn ', this.ctx.color, false)
            : pill(theme.ok, theme.okBg, check.severity === 'info' ? ' info ' : ' ok ', this.ctx.color, false)
        const bar = active
          ? fg(isWarn ? theme.warn : isErr ? theme.err : theme.accent1, '▎', this.ctx.color, true)
          : hovered
            ? fg(theme.borderFocus, '▎', this.ctx.color)
            : ' '
        const rightPad = boxedLeft && this.ctx.color ? ' ' : ''
        const idText = clipEllipsis(sanitize(check.id), Math.max(8, leftWidth - stringWidth(badge) - 6 - rightPad.length))
        const row1 = this.formatHeaderLine(`${bar} ${icon}  ${fg(active || hovered ? theme.text : theme.body, idText, this.ctx.color, active)}`, `${badge}${rightPad}`, leftWidth)
        const row2 = `${bar}    ${fg(theme.muted, clipEllipsis(sanitize(check.message), Math.max(8, leftWidth - 5)), this.ctx.color)}`
        const y0 = 3 + left.length
        if (boxedLeft) {
          addHit(2, 1 + leftBoxWidth, y0, y0 + 1, () => {
            underlyingScreen.selected = index
            this.render()
          }, `doctor:${index}`)
        }
        left.push(active ? highlightRow(row1, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(row1, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : row1)
        left.push(active ? highlightRow(row2, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(row2, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : row2)
        if (docSpaced && index + 1 < Math.min(doctorList.length, first + listLimit)) {
          left.push('')
        }
      }
      if (!doctorList.length) {
        left.push(fg(theme.ok, t(this.ctx, '✓ 当前筛选下无警告或错误项', '✓ No warnings or errors in this filter'), this.ctx.color))
      }
    }
    else if (underlyingScreen.type === 'project') {
      const pCtx = underlyingScreen.context
      const allScripts = Object.entries(pCtx.manifest?.scripts || {})
      const pSpaced = Boolean(boxedLeft && this.ctx.color && cockpitHeight >= 26)
      if (pSpaced) {
        left.push('')
      }
      const tabY = 3 + left.length
      const halfW = Math.max(12, Math.floor((leftWidth - 1) / 2))
      const halfW2 = Math.max(12, leftWidth - 1 - halfW)
      const scriptsTab = underlyingScreen.tab === 'scripts'
        ? fixedPill(t(this.ctx, `项目脚本 (${allScripts.length})`, `Scripts (${allScripts.length})`), halfW, theme.accent2, theme.pillBg, this.ctx.color, true)
        : fixedPill(t(this.ctx, `项目脚本 (${allScripts.length})`, `Scripts (${allScripts.length})`), halfW, theme.muted, theme.paneDeep, this.ctx.color, false)
      const overviewTab = underlyingScreen.tab === 'overview'
        ? fixedPill(t(this.ctx, '项目概览', 'Overview'), halfW2, theme.accent2, theme.pillBg, this.ctx.color, true)
        : fixedPill(t(this.ctx, '项目概览', 'Overview'), halfW2, theme.muted, theme.paneDeep, this.ctx.color, false)
      if (boxedLeft) {
        addHit(4, 4 + halfW - 1, tabY, tabY, () => {
          underlyingScreen.tab = 'scripts'
          underlyingScreen.selected = 0
          this.render()
        })
        addHit(4 + halfW + 1, 4 + leftWidth - 1, tabY, tabY, () => {
          underlyingScreen.tab = 'overview'
          underlyingScreen.searchFocused = false
          this.render()
        })
      }
      left.push(`${scriptsTab} ${overviewTab}`, '')

      if (underlyingScreen.tab === 'scripts') {
        const rawQuery = searchable ? sanitize(underlyingScreen.query) : ''
        if (searchable) {
          const searchFocused = Boolean(underlyingScreen.searchFocused)
          const searchInnerW = Math.max(8, leftWidth - 4)
          const cursorBar = this.ctx.color && searchFocused ? fg(theme.accent1, '▏', true, true) : ''
          const clearBtn = rawQuery ? fg(theme.muted, '×', this.ctx.color) : ''
          const searchBody = boxedLeft && this.ctx.color
            ? (rawQuery
                ? this.formatHeaderLine(
                    `${fg(theme.accent1, '›', true, true)} ${fg(theme.text, clipEllipsis(rawQuery, Math.max(6, searchInnerW - 5)), true)}${cursorBar}`,
                    clearBtn,
                    searchInnerW,
                  )
                : `${fg(searchFocused ? theme.accent1 : theme.accent3, '›', true, true)} ${cursorBar}${fg(theme.muted, clipEllipsis(t(this.ctx, `/ 筛选 ${allScripts.length} 个脚本…`, `/ Filter ${allScripts.length} scripts…`), Math.max(8, searchInnerW - 4)), true)}`)
            : `${t(this.ctx, '筛选脚本', 'Filter')}: ${rawQuery}`
          if (boxedLeft) {
            const searchY0 = 3 + left.length
            if (searchFocused && !isThemeModal) {
              cursorPos = { row: searchY0 + 1 + chromeGap, col: Math.min(leftBoxWidth - 3, 8 + stringWidth(clipEllipsis(rawQuery, Math.max(6, searchInnerW - 5)))) }
            }
            addHit(2, 1 + leftBoxWidth, searchY0, searchY0 + 2, () => {
              underlyingScreen.searchFocused = true
              this.render()
            }, 'project-search')
            if (rawQuery) {
              addHit(Math.max(4, leftBoxWidth - 3), 1 + leftBoxWidth, searchY0, searchY0 + 2, () => {
                underlyingScreen.query = ''
                underlyingScreen.selected = 0
                underlyingScreen.searchFocused = true
                this.render()
              }, 'project-search-clear')
            }
            const searchBorder = searchFocused
              ? theme.borderFocus
              : this.hoveredKey === 'project-search'
                ? mixHex(theme.border, theme.borderFocus, 0.55)
                : theme.border
            left.push(...subBox([clipLine(searchBody, searchInnerW)], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: searchBorder }), '')
          }
          else {
            const searchRow = compactContentRow + left.length
            addHit(1, width, searchRow, searchRow, () => {
              underlyingScreen.searchFocused = true
              this.render()
            }, 'project-search')
            left.push(searchBody, '')
          }
        }

        const listSpace = Math.max(4, cockpitHeight - 2 - left.length - 5)
        const itemStride = pSpaced ? 3 : 2
        const listLimit = Math.max(1, Math.floor((listSpace + (pSpaced ? 1 : 0)) / itemStride))
        const first = Math.max(0, Math.min((underlyingScreen.selected || 0) - Math.floor(listLimit / 2), projectScriptList.length - listLimit))
        const endIdx = Math.min(projectScriptList.length, first + listLimit)
        for (let index = first; index < endIdx; index++) {
          const [name, cmd] = projectScriptList[index]
          const active = index === (underlyingScreen.selected || 0)
          const hovered = !active && this.hoveredKey === `pscript:${index}`
          const badge = this.scriptBadge(name, theme)
          const bar = active
            ? fg(theme.accent1, '▎', this.ctx.color, true)
            : hovered
              ? fg(theme.borderFocus, '▎', this.ctx.color)
              : ' '
          const pointer = active
            ? fg(theme.accent1, '›', this.ctx.color, true)
            : hovered
              ? fg(theme.accent2, '›', this.ctx.color)
              : fg(theme.muted, '·', this.ctx.color)
          const rightPad = boxedLeft && this.ctx.color ? ' ' : ''
          const nameW = Math.max(8, leftWidth - stringWidth(badge) - 6 - rightPad.length)
          const row1 = this.formatHeaderLine(
            `${bar} ${pointer} ${fg(active || hovered ? theme.text : theme.body, clipEllipsis(sanitize(name), nameW), this.ctx.color, active)}`,
            `${badge}${rightPad}`,
            leftWidth,
          )
          const row2 = `${bar}   ${fg(theme.muted, clipEllipsis(sanitize(cmd), Math.max(8, leftWidth - 4)), this.ctx.color)}`
          const y0 = 3 + left.length
          if (boxedLeft) {
            addHit(2, 1 + leftBoxWidth, y0, y0 + 1, () => {
              underlyingScreen.searchFocused = false
              if (underlyingScreen.selected === index) {
                return this.projectAction(pCtx, 'scripts', name)
              }
              underlyingScreen.selected = index
              this.render()
            }, `pscript:${index}`)
          }
          left.push(active ? highlightRow(row1, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(row1, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : row1)
          left.push(active ? highlightRow(row2, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(row2, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : row2)
          if (pSpaced && index + 1 < endIdx) {
            left.push('')
          }
        }
        if (!projectScriptList.length) {
          left.push(fg(theme.muted, rawQuery
            ? t(this.ctx, '没有匹配的脚本 · 按 Esc 清除筛选', 'No matching scripts · Esc to clear')
            : t(this.ctx, 'package.json 尚未声明可运行脚本', 'No runnable scripts declared in package.json'), this.ctx.color))
        }
      }
      else {
        const innerW = Math.max(12, leftWidth - 4)
        const pName = sanitize(pCtx.manifest?.name || path.basename(pCtx.projectRoot))
        const pmLabel = pCtx.packageManager.name
          ? `${pCtx.packageManager.name}${pCtx.packageManager.version ? `@${pCtx.packageManager.version}` : ''} (${pCtx.packageManager.source})`
          : pCtx.packageManager.source
        const kindBadge = pCtx.kind === 'invalid'
          ? pill(theme.err, theme.warnBg, ' invalid ', this.ctx.color, false)
          : pill(theme.ok, theme.okBg, ` ${pCtx.kind} `, this.ctx.color, false)
        const idCard = subBox([
          this.formatHeaderLine(
            `${fg(pCtx.kind === 'invalid' ? theme.err : theme.ok, '●', this.ctx.color, true)} ${fg(theme.text, clipEllipsis(pName, Math.max(8, innerW - stringWidth(kindBadge) - 3)), this.ctx.color, true)}`,
            kindBadge,
            innerW,
          ),
          `${fg(theme.muted, t(this.ctx, '目录 ', 'Root '), this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(pCtx.projectRoot), Math.max(8, innerW - 6)), this.ctx.color)}`,
          `${fg(theme.muted, t(this.ctx, '包管 ', 'PM   '), this.ctx.color)}${fg(theme.accent3, clipEllipsis(pmLabel, Math.max(8, innerW - 6)), this.ctx.color)}`,
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })

        const depCount = Object.keys(pCtx.manifest?.dependencies || {}).length
        const devDepCount = Object.keys(pCtx.manifest?.devDependencies || {}).length
        const fwText = pCtx.frameworks.length ? pCtx.frameworks.join(' · ') : t(this.ctx, '标准工程（未识别框架）', 'Standard (no framework detected)')
        const lockText = pCtx.lockfiles.length ? pCtx.lockfiles.map(item => path.basename(item.path)).join(', ') : t(this.ctx, '无锁文件', 'none')
        const cfgText = pCtx.configs.length ? pCtx.configs.map(item => path.basename(item.path)).slice(0, 3).join(', ') : 'package.json'
        const stackCard = subBox([
          `${fg(theme.muted, t(this.ctx, '框架 ', 'Stack '), this.ctx.color)}${fg(theme.body, clipEllipsis(fwText, Math.max(8, innerW - 6)), this.ctx.color)}`,
          `${fg(theme.muted, t(this.ctx, '锁文 ', 'Lock  '), this.ctx.color)}${fg(theme.body, clipEllipsis(lockText, Math.max(8, innerW - 6)), this.ctx.color)}`,
          `${fg(theme.muted, t(this.ctx, '配置 ', 'Cfg   '), this.ctx.color)}${fg(theme.body, clipEllipsis(cfgText, Math.max(8, innerW - 6)), this.ctx.color)}`,
          `${fg(theme.muted, t(this.ctx, '统计 ', 'Stats '), this.ctx.color)}${fg(theme.text, `${allScripts.length} scripts`, this.ctx.color, true)}${fg(theme.muted, ` · ${depCount} deps · ${devDepCount} devDeps`, this.ctx.color)}`,
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })

        const allIssues = [...pCtx.issues, ...pCtx.packageManager.conflicts]
        const issueRows = allIssues.length
          ? allIssues.slice(0, 3).flatMap((iss) => {
              const sevColor = iss.severity === 'error' ? theme.err : iss.severity === 'warning' ? theme.warn : theme.accent3
              const icon = iss.severity === 'error' ? '✗' : iss.severity === 'warning' ? '▲' : '●'
              const text = this.ctx.lang === 'zh-CN' && iss.messageZh ? iss.messageZh : iss.message
              return wrap(`${icon} ${sanitize(text)}`, innerW).map((line, i) => fg(i === 0 ? sevColor : theme.body, line, this.ctx.color, i === 0))
            })
          : [
              fg(theme.ok, t(this.ctx, '✓ 未检测到配置冲突或严重告警', '✓ No config conflicts or fatal warnings'), this.ctx.color, true),
              fg(theme.muted, t(this.ctx, '按 D 可运行完整只读工程体检', 'Press D for full read-only diagnostics'), this.ctx.color),
            ]
        const healthCard = subBox(issueRows, leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: allIssues.some(i => i.severity === 'error') ? theme.err : theme.border })

        left.push(...idCard, '', ...stackCard, '', ...healthCard)
      }
    }
    else if (underlyingScreen.type === 'lab') {
      const ctxName = this.projectContext && this.projectContext.kind !== 'unknown'
        ? sanitize(this.projectContext.manifest?.name || path.basename(this.projectContext.projectRoot))
        : t(this.ctx, '无本地项目', 'no-project')
      const cleanDisplayUrl = `http://127.0.0.1:${underlyingScreen.port}/?lang=${this.ctx.lang}`
      const srvInnerW = Math.max(12, leftWidth - 4)
      const srvTop = this.formatHeaderLine(
        underlyingScreen.running
          ? fg(theme.ok, '● LISTENING · 127.0.0.1', this.ctx.color, true)
          : fg(theme.err, '○ STOPPED · CLEAN EXIT', this.ctx.color, true),
        pill(underlyingScreen.running ? theme.ok : theme.err, underlyingScreen.running ? theme.okBg : theme.warnBg, ` :${underlyingScreen.port} `, this.ctx.color, true),
        srvInnerW,
      )
      const srvUrl = highlightRow(
        ` ${fg(theme.accent3, linkOsc8(underlyingScreen.url, clipEllipsis(cleanDisplayUrl, Math.max(12, srvInnerW - 2)), this.ctx.color), this.ctx.color)}`,
        srvInnerW,
        this.ctx.color,
        theme,
        theme.bg,
      )
      const srvCtx = this.formatHeaderLine(
        fg(theme.muted, clipEllipsis(`${t(this.ctx, '上下文', 'Context')}：${ctxName}`, Math.max(10, srvInnerW - 16)), this.ctx.color),
        fg(theme.ok, clipEllipsis(underlyingScreen.feedback, 15), this.ctx.color),
        srvInnerW,
      )
      const srvCard = subBox([srvTop, srvUrl, srvCtx], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })

      const halfW = Math.max(10, Math.floor((leftWidth - 1) / 2))
      const halfW2 = Math.max(10, leftWidth - 1 - halfW)
      const btnOpen = fixedPill(t(this.ctx, '打开浏览器', 'Open'), halfW, theme.light ? '#ffffff' : theme.bg, theme.accent2, this.ctx.color, true, 'spread', 'O')
      const btnCopy = fixedPill(t(this.ctx, '复制地址', 'Copy URL'), halfW2, theme.text, theme.pillBg, this.ctx.color, false, 'spread', 'C')
      const btnRebind = fixedPill(t(this.ctx, '换随机端口', 'Rebind'), halfW, theme.text, theme.pillBg, this.ctx.color, false, 'spread', 'R')
      const btnStop = fixedPill(underlyingScreen.running ? t(this.ctx, '停止服务', 'Stop') : t(this.ctx, '重新启动', 'Start'), halfW2, theme.text, theme.pillBg, this.ctx.color, false, 'spread', 'Q')

      const labSpaced = Boolean(boxedLeft && this.ctx.color && cockpitHeight >= 28)
      const optInnerW = Math.max(12, leftWidth - 4)
      const optRowItems = [
        this.formatHeaderLine(
          `${fg(theme.body, t(this.ctx, '界面语言 ', 'Language '), this.ctx.color)}${fg(theme.muted, '--lang', this.ctx.color)}`,
          pill(theme.accent2, theme.accentBg, ` ${this.ctx.lang} `, this.ctx.color, false),
          optInnerW,
        ),
        this.formatHeaderLine(
          `${fg(theme.body, t(this.ctx, '粒子动效 ', 'Motion '), this.ctx.color)}${fg(theme.muted, 'motion', this.ctx.color)}`,
          pill(this.ctx.motion && !this.paused ? theme.ok : theme.muted, this.ctx.motion && !this.paused ? theme.okBg : theme.pane, this.ctx.motion && !this.paused ? ' ON · 60fps ' : ' OFF ', this.ctx.color, false),
          optInnerW,
        ),
        this.formatHeaderLine(
          `${fg(theme.body, t(this.ctx, '启动策略 ', 'Launch '), this.ctx.color)}${fg(theme.muted, '--no-open', this.ctx.color)}`,
          pill(underlyingScreen.noOpen ? theme.ok : theme.accent2, underlyingScreen.noOpen ? theme.okBg : theme.accentBg, underlyingScreen.noOpen ? ' --no-open ' : ' AUTO OPEN ', this.ctx.color, false),
          optInnerW,
        ),
      ]
      const optRows = labSpaced ? [optRowItems[0], '', optRowItems[1], '', optRowItems[2]] : optRowItems
      const optCard = subBox(optRows, leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })

      if (boxedLeft) {
        const midX = 4 + halfW
        // Server URL row click -> open browser
        addHit(4, 3 + leftWidth, 5, 5, () => this.key('o', { name: 'o' }, this.finish))
        // 2x2 action buttons
        const btnY1 = 3 + srvCard.length + 1
        const btnY2 = btnY1 + (labSpaced ? 2 : 1)
        addHit(4, midX - 1, btnY1, btnY1, () => this.key('o', { name: 'o' }, this.finish))
        addHit(midX + 1, 3 + leftWidth, btnY1, btnY1, () => this.key('c', { name: 'c' }, this.finish))
        addHit(4, midX - 1, btnY2, btnY2, () => this.key('r', { name: 'r' }, this.finish))
        addHit(midX + 1, 3 + leftWidth, btnY2, btnY2, () => this.key('q', { name: 'q' }, this.finish))
        // Options card rows
        const optY = btnY2 + 3
        const optStep = labSpaced ? 2 : 1
        addHit(4, 3 + leftWidth, optY, optY, () => this.key('l', { name: 'l' }, this.finish))
        addHit(4, 3 + leftWidth, optY + optStep, optY + optStep, () => this.key('m', { name: 'm' }, this.finish))
        addHit(4, 3 + leftWidth, optY + optStep * 2, optY + optStep * 2, () => {
          underlyingScreen.noOpen = !underlyingScreen.noOpen
          this.render()
        })
      }
      left.push(
        ...srvCard,
        '',
        `${btnOpen} ${btnCopy}`,
        ...(labSpaced ? [''] : []),
        `${btnRebind} ${btnStop}`,
        '',
        ...optCard,
      )
    }
    else if (underlyingScreen.type === 'input') {
      if (isWizard && boxedLeft) {
        const stepTopPad = Boolean(this.ctx.color && cockpitHeight >= 26)
        const dirInnerW = Math.max(10, leftWidth - 4)
        const dirBox = subBox([this.accent(inputLine(underlyingScreen.value, dirInnerW), true)], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.borderFocus })
        const dirY0 = stepTopPad ? 7 : 6
        if (!isThemeModal) {
          cursorPos = { row: dirY0 + 1, col: Math.min(leftBoxWidth - 3, 8 + stringWidth(sanitize(underlyingScreen.value))) }
        }
        addHit(2, 1 + leftBoxWidth, dirY0, dirY0 + 2, () => this.render(), 'create-input')
        left = [
          ...(stepTopPad ? [''] : []),
          renderStepper(1),
          '',
          this.formatHeaderLine(
            fg(theme.muted, 'TARGET DIRECTORY', this.ctx.color, true),
            fg(underlyingScreen.error ? theme.err : theme.ok, underlyingScreen.error ? t(this.ctx, '需修正', 'fix') : t(this.ctx, '空目录 ✓', 'empty ✓'), this.ctx.color),
            leftWidth,
          ),
          ...dirBox,
          '',
          ...wrap(underlyingScreen.hint, leftWidth).map(row => fg(theme.muted, row, this.ctx.color)),
          ...(underlyingScreen.error ? ['', ...wrap(underlyingScreen.error, leftWidth).map(row => fg(theme.err, row, this.ctx.color))] : []),
        ]
      }
      else {
        left = [
          ...wrap(underlyingScreen.hint, leftWidth).map(row => fg(theme.body, row, this.ctx.color)),
          '',
          this.accent(inputLine(underlyingScreen.value, leftWidth), true),
          '',
          ...(underlyingScreen.error ? wrap(underlyingScreen.error, leftWidth).map(row => fg(theme.err, row, this.ctx.color)) : []),
        ]
      }
    }
    else if (underlyingScreen.type === 'preparing') {
      left = [
        fg(theme.accent2, t(this.ctx, '正在准备创建项目', 'Preparing your project'), this.ctx.color, true),
        '',
        ...wrap(progressLabel, leftWidth).map(row => fg(theme.body, row, this.ctx.color)),
        '',
        fg(theme.muted, t(this.ctx, 'Esc 取消本次创建', 'Esc cancels this creation'), this.ctx.color),
      ]
    }
    else if (underlyingScreen.type === 'result') {
      const rows = resultLines(underlyingScreen.lines, leftWidth)
      underlyingScreen.scroll = Math.max(0, Math.min(underlyingScreen.scroll || 0, rows.length - contentAvailable))
      left = rows.slice(underlyingScreen.scroll, underlyingScreen.scroll + contentAvailable)
      if (underlyingScreen.preview && underlyingScreen.scroll === 0 && left.length) {
        left[0] = this.accent(left[0], true)
      }
    }
    else if (underlyingScreen.type === 'summary') {
      const summaryBody = underlyingScreen.lines.flatMap(line => wrap(line, leftWidth))
      if (isWizard && boxedLeft) {
        summaryBody.unshift(renderStepper(3), '')
      }
      summaryBody.push('', this.accent(underlyingScreen.confirmation || t(this.ctx, '› Enter 创建项目', '› Enter creates the project'), true))
      underlyingScreen.scroll = Math.max(0, Math.min(underlyingScreen.scroll || 0, summaryBody.length - contentAvailable))
      left = summaryBody.slice(underlyingScreen.scroll, underlyingScreen.scroll + contentAvailable)
    }
    else if (underlyingScreen.type === 'detail') {
      left = [
        this.accent(detail.name || projectId(current!), true),
        `${this.statusDot(current!.status, theme)} ${fg(theme.body, current!.status, this.ctx.color)}`,
        '',
        ...wrap(`${t(this.ctx, '能力', 'Capabilities')}: ${(detail.capabilities || []).join(' · ')}`, leftWidth),
        '',
        ...wrap(detail.description, leftWidth).map(row => fg(theme.body, row, this.ctx.color)),
        '',
        ...wrap(`${t(this.ctx, '适合', 'Best for')}: ${detail.audience}`, leftWidth).map(row => fg(theme.muted, row, this.ctx.color)),
      ]
    }
    else {
      if (underlyingScreen.type === 'projects') {
        const projTopPad = Boolean(boxedLeft && this.ctx.color && cockpitHeight >= 26)
        if (boxedLeft && !underlyingScreen.filtered) {
          if (projTopPad) {
            left.push('')
          }
          const tabY = 3 + left.length
          const halfW = Math.max(12, Math.floor((leftWidth - 1) / 2))
          const halfW2 = Math.max(12, leftWidth - 1 - halfW)
          const coreTab = !underlyingScreen.all
            ? fixedPill(t(this.ctx, `weapp 核心 (${underlyingScreen.projects.length})`, `weapp core (${underlyingScreen.projects.length})`), halfW, theme.accent2, theme.pillBg, this.ctx.color, true)
            : fixedPill(t(this.ctx, `weapp 核心 (${underlyingScreen.projects.length})`, `weapp core (${underlyingScreen.projects.length})`), halfW, theme.muted, theme.paneDeep, this.ctx.color, false)
          const allTab = underlyingScreen.all
            ? fixedPill(t(this.ctx, `全部生态 (${underlyingScreen.allProjects.length})`, `All (${underlyingScreen.allProjects.length})`), halfW2, theme.accent2, theme.pillBg, this.ctx.color, true)
            : fixedPill(t(this.ctx, `全部生态 (${underlyingScreen.allProjects.length})`, `All (${underlyingScreen.allProjects.length})`), halfW2, theme.muted, theme.paneDeep, this.ctx.color, false)
          addHit(4, 4 + halfW - 1, tabY, tabY, () => {
            underlyingScreen.all = false
            underlyingScreen.selected = 0
            this.render()
          })
          addHit(4 + halfW + 1, 4 + leftWidth - 1, tabY, tabY, () => {
            underlyingScreen.all = true
            underlyingScreen.selected = 0
            this.render()
          })
          left.push(`${coreTab} ${allTab}`)
          if (projTopPad) {
            left.push('')
          }
        }
        if (searchable) {
          const rawQuery = sanitize(underlyingScreen.query)
          const searchFocused = underlyingScreen.searchFocused !== false
          const searchInnerW = Math.max(8, leftWidth - 4)
          const cursorBar = this.ctx.color && searchFocused ? fg(theme.accent1, '▏', true, true) : ''
          const clearBtn = rawQuery ? fg(theme.muted, '×', this.ctx.color) : ''
          const searchBody = boxedLeft && this.ctx.color
            ? (rawQuery
                ? this.formatHeaderLine(
                    `${fg(theme.accent1, '›', true, true)} ${fg(theme.text, clipEllipsis(rawQuery, Math.max(6, searchInnerW - 5)), true)}${cursorBar}`,
                    clearBtn,
                    searchInnerW,
                  )
                : `${fg(searchFocused ? theme.accent1 : theme.accent3, '›', true, true)} ${cursorBar}${fg(theme.muted, clipEllipsis(t(this.ctx, '输入 vue / tw / sqlite 过滤…', 'Type to filter 11 projects…'), Math.max(8, searchInnerW - 4)), true)}`)
            : `${t(this.ctx, '搜索', 'Search')}: ${rawQuery}`
          if (boxedLeft) {
            const searchY0 = 3 + left.length
            if (searchFocused && !isThemeModal) {
              cursorPos = { row: searchY0 + 1, col: Math.min(leftBoxWidth - 3, 8 + stringWidth(clipEllipsis(rawQuery, Math.max(6, searchInnerW - 5)))) }
            }
            addHit(2, 1 + leftBoxWidth, searchY0, searchY0 + 2, () => {
              underlyingScreen.searchFocused = true
              this.render()
            }, 'projects-search')
            if (rawQuery) {
              addHit(Math.max(4, leftBoxWidth - 3), 1 + leftBoxWidth, searchY0, searchY0 + 2, () => {
                underlyingScreen.query = ''
                underlyingScreen.selected = 0
                underlyingScreen.searchFocused = true
                this.render()
              }, 'projects-search-clear')
            }
            const searchBorder = searchFocused
              ? theme.borderFocus
              : this.hoveredKey === 'projects-search'
                ? mixHex(theme.border, theme.borderFocus, 0.55)
                : theme.border
            left.push(...subBox([clipLine(searchBody, searchInnerW)], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: searchBorder }), '')
          }
          else {
            const searchRow = compactContentRow + left.length
            addHit(1, width, searchRow, searchRow, () => {
              underlyingScreen.searchFocused = true
              this.render()
            }, 'projects-search')
            left.push(`${t(this.ctx, '搜索', 'Search')}: ${rawQuery}`, '')
          }
        }
      }
      if (boxedLeft && underlyingScreen.type === 'menu' && underlyingScreen.templates && preview) {
        const dirInnerW = Math.max(10, leftWidth - 4)
        const dirText = sanitize(underlyingScreen.preview?.directory || preview.name)
        const dirCursor = this.ctx.color && this.createDirEditing ? fg(theme.accent1, '▏', true, true) : ''
        const dirValid = Boolean(dirText.trim())
        const dirBadge = this.createDirEditing
          ? pill(theme.accent2, theme.accentBg, t(this.ctx, ' 编辑中 ', ' edit '), this.ctx.color, false)
          : dirValid
            ? pill(theme.ok, theme.okBg, ' valid ', this.ctx.color, false)
            : pill(theme.err, theme.warnBg, ' empty ', this.ctx.color, false)
        const dirBorder = this.createDirEditing
          ? theme.borderFocus
          : this.hoveredKey === 'create-dir'
            ? mixHex(theme.border, theme.borderFocus, 0.55)
            : theme.border
        const dirBox = subBox([
          this.formatHeaderLine(
            `${fg(theme.accent1, '›', this.ctx.color, true)} ${fg(theme.text, clipEllipsis(dirText, Math.max(8, dirInnerW - stringWidth(dirBadge) - 4)), this.ctx.color, true)}${dirCursor}`,
            dirBadge,
            dirInnerW,
          ),
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: dirBorder })
        const stepTopPad = Boolean(this.ctx.color && cockpitHeight >= 26)
        const dirY0 = 3 + left.length + (stepTopPad ? 4 : 3)
        if (this.createDirEditing && !isThemeModal) {
          cursorPos = { row: dirY0 + 1, col: Math.min(leftBoxWidth - 3, 8 + stringWidth(clipEllipsis(dirText, Math.max(8, dirInnerW - stringWidth(dirBadge) - 4)))) }
        }
        addHit(2, 1 + leftBoxWidth, dirY0, dirY0 + 2, () => {
          this.createDirEditing = true
          this.render()
        }, 'create-dir')
        left.push(
          ...(stepTopPad ? [''] : []),
          renderStepper(2),
          '',
          this.formatHeaderLine(
            fg(theme.muted, 'TARGET DIRECTORY', this.ctx.color, true),
            fg(dirValid ? theme.ok : theme.err, dirValid ? t(this.ctx, '空目录 ✓', 'empty ✓') : t(this.ctx, '请输入目录', 'required'), this.ctx.color),
            leftWidth,
          ),
          ...dirBox,
          '',
          this.formatHeaderLine(
            fg(theme.muted, 'WEAPP-VITE TEMPLATES', this.ctx.color, true),
            fg(theme.muted, t(this.ctx, '↑↓ 选择', '↑↓ pick'), this.ctx.color),
            leftWidth,
          ),
        )
      }
      const isTemplatePicker = Boolean(boxedLeft && underlyingScreen.type === 'menu' && underlyingScreen.templates)
      const isGenericMenu = Boolean(boxedLeft && underlyingScreen.type === 'menu' && underlyingScreen !== this.hall && !isTemplatePicker)
      const reserveBottom = boxedLeft && (underlyingScreen === this.hall || isTemplatePicker) ? 5 : 1
      const twoLine = boxedLeft && (
        ((underlyingScreen === this.hall || isTemplatePicker) && entries.length * 2 + 10 <= cockpitHeight)
        || (isGenericMenu && entries.some(entry => Boolean(entry.description)) && cockpitHeight >= 22)
      )
      const hallSearchPrompt = (this.ctx.catalog?.length ?? 0) > 0
        ? t(this.ctx, '/ 搜索指令或项目…', '/ Search commands or projects…')
        : t(this.ctx, '/ 搜索指令…', '/ Search commands…')
      if (boxedLeft && underlyingScreen === this.hall && searchable) {
        const filterInnerW = Math.max(10, leftWidth - 4)
        const rawHallQuery = sanitize(this.hallQuery)
        const hallCursor = this.ctx.color && this.hallSearchFocused ? fg(theme.accent1, '▏', true, true) : ''
        const hallFilterContent = rawHallQuery
          ? this.formatHeaderLine(
              `${fg(theme.accent1, '›', this.ctx.color, true)} ${fg(theme.text, clipEllipsis(rawHallQuery, Math.max(6, filterInnerW - 6)), this.ctx.color, true)}${hallCursor}`,
              fg(theme.muted, '×', this.ctx.color),
              filterInnerW,
            )
          : this.hallSearchFocused
            ? this.formatHeaderLine(
                `${fg(theme.accent1, '›', this.ctx.color, true)} ${hallCursor}${fg(theme.muted, clipEllipsis(t(this.ctx, '输入关键词搜索…', 'Type to filter…'), Math.max(8, filterInnerW - 8)), this.ctx.color)}`,
                fg(theme.muted, 'Esc', this.ctx.color),
                filterInnerW,
              )
            : `${fg(theme.accent3, '›', this.ctx.color, true)} ${fg(theme.muted, clipEllipsis(hallSearchPrompt, Math.max(10, filterInnerW - 3)), this.ctx.color)}`
        const hallFilterBorder = this.hallSearchFocused
          ? theme.borderFocus
          : this.hoveredKey === 'hall-search'
            ? mixHex(theme.border, theme.borderFocus, 0.55)
            : theme.border
        const filterBox = subBox([hallFilterContent], leftWidth, this.ctx.color, theme, {
          bg: theme.paneDeep,
          border: hallFilterBorder,
        })
        const filterY0 = 3 + left.length
        if (this.hallSearchFocused && !isThemeModal) {
          cursorPos = { row: filterY0 + 1, col: Math.min(leftBoxWidth - 3, 8 + stringWidth(clipEllipsis(rawHallQuery, Math.max(6, filterInnerW - 6)))) }
        }
        addHit(2, 1 + leftBoxWidth, filterY0, filterY0 + 2, () => {
          this.hallSearchFocused = true
          this.render()
        }, 'hall-search')
        if (rawHallQuery) {
          addHit(Math.max(4, leftBoxWidth - 3), 1 + leftBoxWidth, filterY0, filterY0 + 2, () => {
            this.hallQuery = ''
            this.hall.selected = 0
            this.render()
          }, 'hall-search-clear')
        }
        left.push(...filterBox)
      }
      else if (underlyingScreen === this.hall && searchable) {
        const label = `${t(this.ctx, '搜索', 'Search')}: `
        const queryWidth = Math.max(3, leftWidth - stringWidth(label))
        const query = this.hallSearchFocused ? inputLine(this.hallQuery, queryWidth) : clipEllipsis(sanitize(this.hallQuery), queryWidth)
        const searchRow = compactContentRow + left.length
        addHit(1, width, searchRow, searchRow, () => {
          this.hallSearchFocused = true
          this.render()
        }, 'hall-search')
        left.push(fg(theme.muted, query ? `${label}${query}` : hallSearchPrompt, this.ctx.color))
      }
      if (boxedLeft && underlyingScreen === this.hall) {
        const filtering = searchable && this.hallQuery.trim()
        left.push(this.formatHeaderLine(
          fg(theme.muted, filtering ? `MATCHES (${entries.length})` : 'WORKBENCH', this.ctx.color, true),
          fg(theme.muted, filtering ? 'Esc 清除' : `↑↓ / 1–${Math.min(9, entries.length)}`, this.ctx.color),
          leftWidth,
        ))
      }
      const rowSpan = twoLine ? 2 : 1
      const spacedList = Boolean(
        boxedLeft
        && this.ctx.color
        && (underlyingScreen.type === 'menu' || underlyingScreen.type === 'projects')
        && entries.length > 0
        && cockpitHeight >= 26,
      )
      if (spacedList && underlyingScreen.type === 'menu') {
        left.push('')
      }
      const headerOffset = left.length
      const compactHeader = underlyingScreen.type === 'projects' && searchable ? 3 : headerOffset
      const limit = Math.max(1, (wide ? Math.floor((cockpitHeight - 2 - reserveBottom - headerOffset) / (spacedList ? rowSpan + 1 : rowSpan)) : height - visualHeight - 8 - compactHeader))
      const first = Math.max(0, Math.min((underlyingScreen.selected || 0) - Math.floor(limit / 2), entries.length - limit))
      for (let index = first; index < Math.min(entries.length, first + limit); index++) {
        const entry = entries[index]
        const labelText = sanitize(entry.label)
        const active = index === underlyingScreen.selected
        const hovered = !active && boxedLeft && this.hoveredKey === `item:${index}`
        let badge = ''
        if (boxedLeft && underlyingScreen.type === 'projects' && entry.project) {
          const st = entry.project.status
          badge = st === 'stable'
            ? pill(theme.ok, theme.okBg, ' stable ', this.ctx.color, false)
            : pill(theme.warn, theme.warnBg, ` ${st} `, this.ctx.color, false)
        }
        else if (isTemplatePicker && typeof entry.value === 'string') {
          const tb = TEMPLATE_BADGES[entry.value]
          if (tb) {
            const c = tb[1] === 'ok' ? theme.ok : tb[1] === 'warn' ? theme.warn : theme.accent2
            const b = tb[1] === 'ok' ? theme.okBg : tb[1] === 'warn' ? theme.warnBg : theme.accentBg
            const badgeText = entry.value === 'wevu' ? t(this.ctx, '推荐', 'top') : tb[0]
            badge = pill(c, b, ` ${badgeText} `, this.ctx.color, false)
          }
        }
        else if (boxedLeft && typeof entry.value === 'string') {
          badge = entry.value.startsWith('script:')
            ? this.scriptBadge(entry.label, theme)
            : this.menuBadge(entry.value, theme)
        }
        let numPrefix = ''
        if (boxedLeft && underlyingScreen === this.hall) {
          const padLeft = this.ctx.color ? ' ' : ''
          numPrefix = active
            ? `${fg(theme.accent1, '▎', this.ctx.color, true)}${padLeft}${fg(theme.accent1, String(index + 1), this.ctx.color, true)} `
            : hovered
              ? `${fg(theme.borderFocus, '▎', this.ctx.color)}${padLeft}${fg(theme.accent2, String(index + 1), this.ctx.color)} `
              : ` ${padLeft}${fg(theme.muted, String(index + 1), this.ctx.color)} `
        }
        else if (boxedLeft) {
          numPrefix = active
            ? `${fg(theme.accent1, '▎', this.ctx.color, true)} `
            : hovered
              ? `${fg(theme.borderFocus, '▎', this.ctx.color)} `
              : '  '
        }
        const ecoSuffix = boxedLeft && underlyingScreen.type === 'projects' && entry.project
          ? ` ${fg(theme.muted, entry.project.ecosystem, this.ctx.color)}`
          : ''
        const pointer = isTemplatePicker
          ? (active ? fg(theme.accent1, '●', this.ctx.color, true) : hovered ? fg(theme.accent2, '○', this.ctx.color) : fg(theme.muted, '○', this.ctx.color))
          : (boxedLeft && underlyingScreen === this.hall && this.ctx.color)
              ? ''
              : (active ? fg(theme.accent1, '›', this.ctx.color, true) : hovered ? fg(theme.accent2, '›', this.ctx.color) : (underlyingScreen.type === 'projects' || isGenericMenu ? fg(theme.muted, '·', this.ctx.color) : ' '))
        const pointerPart = pointer ? `${pointer} ` : ''
        const rightPad = boxedLeft && this.ctx.color ? ' ' : ''
        const maxLabelW = Math.max(8, leftWidth - stringWidth(numPrefix) - stringWidth(pointerPart) - stringWidth(ecoSuffix) - (badge ? stringWidth(badge) + 1 + rightPad.length : 0))
        const clippedLabel = clipEllipsis(labelText, maxLabelW)
        const base = active
          ? `${numPrefix}${pointerPart}${fg(theme.text, clippedLabel, this.ctx.color, true)}${ecoSuffix}`
          : `${numPrefix}${pointerPart}${fg(hovered ? theme.text : theme.body, clippedLabel, this.ctx.color)}${ecoSuffix}`
        const gap = badge ? leftWidth - stringWidth(base) - stringWidth(badge) - rightPad.length : 0
        const combined = badge && gap >= 1 ? `${base}${' '.repeat(gap)}${badge}${rightPad}` : base
        const itemY0 = (boxedLeft ? 3 : compactContentRow) + left.length
        const itemSpan = twoLine && entry.description ? 2 : 1
        addHit(2, boxedLeft ? 1 + leftBoxWidth : width, itemY0, itemY0 + itemSpan - 1, () => {
          const alreadySelected = underlyingScreen.selected === index
          underlyingScreen.selected = index
          if (underlyingScreen === this.hall) {
            this.hallTouched = true
            this.hallSearchFocused = false
          }
          if (underlyingScreen.type === 'projects') {
            underlyingScreen.searchFocused = false
          }
          if (isTemplatePicker) {
            this.createDirEditing = false
          }
          if (alreadySelected) {
            return this.key('', { name: 'return' }, this.finish)
          }
          this.render()
        }, `item:${index}`)
        left.push(active && boxedLeft ? highlightRow(combined, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(combined, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : combined)
        if (twoLine && entry.description) {
          const labelIndentCols = stringWidth(numPrefix) + stringWidth(pointerPart)
          const indent = active
            ? `${fg(theme.accent1, '▎', this.ctx.color, true)}${' '.repeat(Math.max(1, labelIndentCols - 1))}`
            : hovered
              ? `${fg(theme.borderFocus, '▎', this.ctx.color)}${' '.repeat(Math.max(1, labelIndentCols - 1))}`
              : ' '.repeat(labelIndentCols)
          const sub = `${indent}${fg(theme.muted, clipEllipsis(sanitize(entry.description), Math.max(6, leftWidth - labelIndentCols - 1)), this.ctx.color)}`
          left.push(active ? highlightRow(sub, leftWidth, this.ctx.color, theme) : hovered ? highlightRow(sub, leftWidth, this.ctx.color, theme, hoverRowBg(theme)) : sub)
        }
        if (spacedList && index + 1 < Math.min(entries.length, first + limit)) {
          left.push('')
        }
      }
      if (!entries.length) {
        const emptyMessage = underlyingScreen.type === 'projects'
          ? (searchable ? t(this.ctx, '没有匹配项目', 'No matching projects') : t(this.ctx, '暂无可浏览项目', 'No projects available'))
          : t(this.ctx, '没有匹配结果', 'No matching results')
        left.push(fg(theme.warn, emptyMessage, this.ctx.color))
      }
      if (!twoLine && underlyingScreen.type !== 'projects') {
        left.push('', ...wrap(entries[underlyingScreen.selected || 0]?.description || '', leftWidth).map(row => fg(theme.muted, row, this.ctx.color)))
      }
      if (current && !wide) {
        left.push(`${t(this.ctx, '状态', 'Status')}: ${current.status}`, ...wrap(current.status === 'planned' ? t(this.ctx, '暂无安装命令', 'No installation command') : current.quickStart?.command || current.installCommand || '', leftWidth))
      }
    }
    if (progress.length) {
      left = [...left.slice(0, contentAvailable), ...progress]
    }

    // Build full-height left box on wide screens (keeping ResultScreen borderless on col 0 for scroll test compatibility).
    let leftColumn: string[]
    if (boxedLeft) {
      const innerRows = Math.max(1, cockpitHeight - 2)
      const leftTitle = underlyingScreen.type === 'projects'
        ? 'Ecosystem'
        : underlyingScreen.type === 'doctor'
          ? 'Diagnostics'
          : underlyingScreen.type === 'project'
            ? 'Project Hub'
            : underlyingScreen.type === 'lab'
              ? 'Lab Loopback Server'
              : isWizard
                ? 'Create Wizard'
                : underlyingScreen === this.hall
                  ? 'Commands'
                  : underlyingScreen.title || 'Menu'
      const leftRight = underlyingScreen === this.hall
        ? `1–${Math.min(9, entries.length)}`
        : underlyingScreen.type === 'projects'
          ? (underlyingScreen.filtered ? `${entries.length}` : t(this.ctx, 'Tab 切换', 'Tab scope'))
          : underlyingScreen.type === 'doctor'
            ? `${underlyingScreen.report.checks.length} checks`
            : underlyingScreen.type === 'project'
              ? (underlyingScreen.tab === 'scripts' && projectScriptList.length
                  ? `${(underlyingScreen.selected || 0) + 1}/${projectScriptList.length}`
                  : underlyingScreen.context.kind)
              : underlyingScreen.type === 'lab'
                ? 'OSC 8 Link'
                : isWizard
                  ? `Step ${wizardStep}/3`
                  : underlyingScreen.type === 'menu' && entries.length
                    ? `${(underlyingScreen.selected || 0) + 1}/${entries.length}`
                    : theme.label
      const bodyLines = left.slice(0, innerRows)
      // Pin contextual bordered footer cards inside left rail (matching Round 2 HTML artifacts).
      const cardInnerW = Math.max(10, leftWidth - 4)
      if (underlyingScreen === this.hall && innerRows >= bodyLines.length + 4) {
        while (bodyLines.length < innerRows - 4) {
          bodyLines.push('')
        }
        const ctxName = this.projectContext && this.projectContext.kind !== 'unknown'
          ? sanitize(this.projectContext.manifest?.name || path.basename(this.projectContext.projectRoot))
          : t(this.ctx, '未检测到项目', 'No local project')
        const ctxKind = this.projectContext && this.projectContext.kind !== 'unknown'
          ? (this.projectContext.frameworks[0] || this.projectContext.kind)
          : 'empty'
        const ctxPm = this.projectContext?.packageManager.name || 'npm'
        const scriptCount = Object.keys(this.projectContext?.manifest?.scripts || {}).length
        const projCard = subBox([
          this.formatHeaderLine(
            `${this.projectContext && this.projectContext.kind !== 'unknown' ? fg(theme.ok, '●', this.ctx.color) : fg(theme.muted, '○', this.ctx.color)} ${fg(theme.text, clipEllipsis(ctxName, Math.max(8, cardInnerW - 14)), this.ctx.color, true)}`,
            fg(theme.ok, ctxKind, this.ctx.color),
            cardInnerW,
          ),
          fg(theme.muted, clipEllipsis(`⎇ ${ctxPm} · Node v${process.versions.node}${scriptCount ? ` · ${scriptCount} scripts` : ''}`, cardInnerW), this.ctx.color),
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        bodyLines.push(...projCard)
      }
      else if (underlyingScreen.type === 'project' && innerRows >= bodyLines.length + 4) {
        const pCtx = underlyingScreen.context
        while (bodyLines.length < innerRows - 4) {
          bodyLines.push('')
        }
        const pName = sanitize(pCtx.manifest?.name || path.basename(pCtx.projectRoot))
        const pmTag = pCtx.packageManager.name
          ? `${pCtx.packageManager.name}${pCtx.packageManager.version ? `@${pCtx.packageManager.version}` : ''}`
          : pCtx.kind
        const totalScripts = Object.keys(pCtx.manifest?.scripts || {}).length
        const depTotal = Object.keys(pCtx.manifest?.dependencies || {}).length + Object.keys(pCtx.manifest?.devDependencies || {}).length
        const issueCnt = pCtx.issues.length + pCtx.packageManager.conflicts.length
        const footerCard = subBox([
          this.formatHeaderLine(
            `${fg(pCtx.kind === 'invalid' ? theme.err : theme.ok, '●', this.ctx.color, true)} ${fg(theme.text, clipEllipsis(pName, Math.max(8, cardInnerW - pmTag.length - 4)), this.ctx.color, true)}`,
            fg(theme.ok, pmTag, this.ctx.color),
            cardInnerW,
          ),
          fg(theme.muted, clipEllipsis(`⎇ ${totalScripts} scripts · ${depTotal} deps · ${issueCnt ? `${issueCnt} warn` : '0 warn'}`, cardInnerW), this.ctx.color),
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        bodyLines.push(...footerCard)
      }
      else if (underlyingScreen.type === 'doctor' && innerRows >= bodyLines.length + 4) {
        while (bodyLines.length < innerRows - 4) {
          bodyLines.push('')
        }
        const roCard = subBox([
          `${fg(theme.ok, t(this.ctx, '● 严格只读模式', '● Strict Read-Only'), this.ctx.color, true)}${fg(theme.muted, clipEllipsis(t(this.ctx, '：不加载项目配置代码、', ': never loads configs,'), Math.max(4, cardInnerW - 15)), this.ctx.color)}`,
          fg(theme.muted, clipEllipsis(t(this.ctx, '不执行脚本、不修改锁文件。', 'runs scripts, or writes lockfiles.'), cardInnerW), this.ctx.color),
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        bodyLines.push(...roCard)
      }
      else if (underlyingScreen.type === 'lab' && innerRows >= bodyLines.length + 4) {
        while (bodyLines.length < innerRows - 4) {
          bodyLines.push('')
        }
        const guardCard = subBox([
          `${fg(theme.ok, t(this.ctx, '● 封闭路由安全边界', '● Loopback Security'), this.ctx.color, true)}${fg(theme.muted, clipEllipsis(t(this.ctx, '：仅绑定 127.0.0.1、', ': 127.0.0.1 only,'), Math.max(4, cardInnerW - 19)), this.ctx.color)}`,
          fg(theme.muted, clipEllipsis(t(this.ctx, '严格 CSP \'self\' 与 GET-only。', 'strict CSP \'self\' & GET-only.'), cardInnerW), this.ctx.color),
        ], leftWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        bodyLines.push(...guardCard)
      }
      else if (isWizard && underlyingScreen.type === 'menu' && underlyingScreen.templates && innerRows >= bodyLines.length + 4) {
        const flagsSpaced = Boolean(this.ctx.color && innerRows >= bodyLines.length + 6)
        const flagsHeight = flagsSpaced ? 5 : 4
        while (bodyLines.length < innerRows - flagsHeight) {
          bodyLines.push('')
        }
        const flagRowY = 3 + bodyLines.length + 1
        const flagRow2Y = flagRowY + (flagsSpaced ? 2 : 1)
        addHit(4, 3 + leftWidth, flagRowY, flagRowY, () => {
          this.createInstall = !this.createInstall
          if (this.createInstall) {
            this.createDryRun = false
          }
          this.render()
        })
        addHit(4, 3 + leftWidth, flagRow2Y, flagRow2Y, () => {
          this.createDryRun = !this.createDryRun
          if (this.createDryRun) {
            this.createInstall = false
          }
          this.render()
        })
        const flagRow1 = this.formatHeaderLine(
          `${fg(theme.body, t(this.ctx, '安装依赖 ', 'Install '), this.ctx.color)}${fg(theme.muted, '--install', this.ctx.color)}`,
          pill(this.createInstall ? theme.ok : theme.muted, this.createInstall ? theme.okBg : theme.pane, this.createInstall ? ' ON · pnpm ' : ' OFF ', this.ctx.color, false),
          cardInnerW,
        )
        const flagRow2 = this.formatHeaderLine(
          `${fg(theme.body, t(this.ctx, '离线演练 ', 'Dry-run '), this.ctx.color)}${fg(theme.muted, '--dry-run', this.ctx.color)}`,
          pill(this.createDryRun ? theme.ok : theme.muted, this.createDryRun ? theme.okBg : theme.pane, this.createDryRun ? ' ON · OFFLINE ' : ' OFF ', this.ctx.color, false),
          cardInnerW,
        )
        const flagsCard = subBox(
          flagsSpaced ? [flagRow1, '', flagRow2] : [flagRow1, flagRow2],
          leftWidth,
          this.ctx.color,
          theme,
          { bg: theme.paneDeep, border: theme.border },
        )
        bodyLines.push(...flagsCard)
      }
      while (bodyLines.length < innerRows) {
        bodyLines.push('')
      }
      leftColumn = [
        paneHeader(leftTitle, leftRight, leftBoxWidth, this.ctx.color, theme, !isThemeModal && underlyingScreen.type === 'lab', theme.bg),
        ...bodyLines.map(row => paneRow(clipLine(row, leftWidth), leftBoxWidth, this.ctx.color, theme, !isThemeModal && underlyingScreen.type === 'lab', theme.bg)),
        paneFooter(leftBoxWidth, this.ctx.color, theme, !isThemeModal && underlyingScreen.type === 'lab', theme.bg),
      ]
    }
    else if (wide) {
      const innerRows = Math.max(1, cockpitHeight - 1)
      const padded = left.slice(0, innerRows).map(line => padLine(line, leftWidth))
      while (padded.length < innerRows) {
        padded.push(' '.repeat(leftWidth))
      }
      leftColumn = [rule(leftWidth, this.ctx.color, theme), ...padded]
    }
    else {
      leftColumn = left.map(line => ` ${line}`)
    }

    const selectedHallValue = underlyingScreen.type === 'menu' && !underlyingScreen.templates && typeof entries[underlyingScreen.selected || 0]?.value === 'string'
      ? entries[underlyingScreen.selected || 0].value as string
      : undefined
    const hallDeck = this.hallInspector(selectedHallValue, visualWidth, theme)

    let stageTitle = 'Living Constellation'
    let stageMeta = 'weapp-vite focus'
    let emblemSlug = 'weapp-vite'
    let emblemTitle = 'WEAPP-VITE'
    let nodeLabels = this.stageNodes(selectedHallValue, current)
    let stageCaptionLeft = `${fg(theme.text, 'weapp-vite', this.ctx.color, true)} ${fg(theme.muted, `· ${clipEllipsis(hallDeck.captionSub, Math.max(12, visualWidth - 36))}`, this.ctx.color)}`
    let stageCaptionRight = fg(theme.accent2, `● ${projects.length} nodes · 100% offline`, this.ctx.color)

    if (underlyingScreen.type === 'doctor') {
      stageTitle = 'Health Constellation'
      stageMeta = `focus: ${activeCheck?.id || 'checks'} ${activeCheck?.severity === 'warning' ? '▲' : activeCheck?.severity === 'error' ? '✗' : '✓'}`
      emblemSlug = 'weapp'
      emblemTitle = 'DOCTOR · RO'
      nodeLabels = underlyingScreen.report.checks.slice(0, 6).map(item => `${item.id.split(':')[0].slice(0, 10)} ${item.severity === 'warning' ? '▲' : item.severity === 'error' ? '✗' : '✓'}`)
      const okCnt = underlyingScreen.report.checks.filter(item => item.severity === 'ok').length
      const warnCnt = underlyingScreen.report.checks.filter(item => item.severity === 'warning' || item.severity === 'error').length
      stageCaptionLeft = `${fg(theme.text, activeCheck?.id || 'doctor', this.ctx.color, true)} ${fg(theme.muted, `· ${t(this.ctx, `${underlyingScreen.report.checks.length} 项检查节点实时映射（${okCnt} 绿 · ${warnCnt} 琥珀）`, `${underlyingScreen.report.checks.length} checks (${okCnt} ok · ${warnCnt} warn)`)}`, this.ctx.color)}`
      stageCaptionRight = fg(underlyingScreen.report.ok ? theme.ok : theme.err, underlyingScreen.report.ok ? 'ok: true (no fatal errors)' : 'ok: false', this.ctx.color)
    }
    else if (underlyingScreen.type === 'project') {
      const pCtx = underlyingScreen.context
      const pName = sanitize(pCtx.manifest?.name || path.basename(pCtx.projectRoot))
      const pmName = pCtx.packageManager.name || 'npm'
      const emblemInfo = this.projectEmblem(pCtx)
      const totalScripts = Object.keys(pCtx.manifest?.scripts || {}).length
      const depTotal = Object.keys(pCtx.manifest?.dependencies || {}).length + Object.keys(pCtx.manifest?.devDependencies || {}).length
      stageTitle = 'Project Constellation'
      emblemSlug = emblemInfo.slug
      emblemTitle = emblemInfo.title
      if (underlyingScreen.tab === 'scripts' && projectScriptList.length) {
        const selIdx = underlyingScreen.selected || 0
        const groupStart = Math.floor(selIdx / 6) * 6
        const slice = projectScriptList.slice(groupStart, groupStart + 6)
        const padded = slice.map(([name]) => sanitize(name).slice(0, 12))
        while (padded.length < 6 && projectScriptList.length >= 6) {
          padded.push(sanitize(projectScriptList[(groupStart + padded.length) % projectScriptList.length][0]).slice(0, 12))
        }
        nodeLabels = padded
        stageMeta = activeScript ? `script: ${clipEllipsis(activeScript[0], 18)}` : `${totalScripts} scripts`
        stageCaptionLeft = `${fg(theme.text, activeScript ? activeScript[0] : pName, this.ctx.color, true)} ${fg(theme.muted, `· ${clipEllipsis(activeScript ? `${pmName} run ${activeScript[0]}` : sanitize(pCtx.projectRoot), Math.max(12, visualWidth - 34))}`, this.ctx.color)}`
      }
      else {
        const issueCnt = pCtx.issues.length + pCtx.packageManager.conflicts.length
        nodeLabels = [
          pCtx.manifest ? 'manifest ✓' : 'manifest ✗',
          `${pmName} ✓`,
          pCtx.lockfiles.length ? 'lockfile ✓' : 'lockfile',
          `${totalScripts} scripts`,
          `${depTotal} deps`,
          issueCnt ? `${issueCnt} warn ▲` : 'health ✓',
        ]
        stageMeta = `${pCtx.kind} · ${pmName}`
        stageCaptionLeft = `${fg(theme.text, clipEllipsis(pName, 24), this.ctx.color, true)} ${fg(theme.muted, `· ${clipEllipsis(sanitize(pCtx.projectRoot), Math.max(12, visualWidth - 36))}`, this.ctx.color)}`
      }
      stageCaptionRight = fg(theme.accent2, `● ${totalScripts} scripts · ${depTotal} deps`, this.ctx.color)
    }
    else if (underlyingScreen.type === 'lab') {
      const labEmblem = LAB_PREVIEW_EMBLEMS[underlyingScreen.previewIndex % LAB_PREVIEW_EMBLEMS.length]
      stageTitle = 'Browser Galaxy Preview'
      stageMeta = `${labEmblem} · 11 logos`
      emblemSlug = labEmblem
      emblemTitle = labEmblem.toUpperCase()
      nodeLabels = this.stageNodes(undefined, { slug: labEmblem } as CatalogProject)
      const miniLabels = ['weapp-vite', 'tailwind', 'varo', 'sqlite', 'weapp']
      const miniTabs = LAB_PREVIEW_EMBLEMS.map((_slug, idx) => {
        const short = miniLabels[idx]
        return idx === underlyingScreen.previewIndex % LAB_PREVIEW_EMBLEMS.length
          ? pill(theme.text, theme.pillBg, ` ${short} `, this.ctx.color, true)
          : pill(theme.muted, theme.paneDeep, ` ${short} `, this.ctx.color, false)
      })
      if (wide) {
        const capY = 1 + stageBoxHeight - 1
        let mx = leftBoxWidth + 5
        miniTabs.forEach((chip, idx) => {
          const cw = stringWidth(chip)
          addHit(mx, mx + cw - 1, capY, capY, () => {
            underlyingScreen.previewIndex = idx
            const slug = LAB_PREVIEW_EMBLEMS[idx]
            underlyingScreen.logs = [{ method: 'GET', path: `/logos/${slug}.svg`, status: 200, mime: 'image/svg+xml', ms: '0.2ms' }, ...underlyingScreen.logs].slice(0, 6)
            this.render()
          })
          mx += cw + 1
        })
      }
      stageCaptionLeft = miniTabs.join(' ')
      stageCaptionRight = fg(theme.ok, t(this.ctx, 'PNG 导出 · 指针流场', 'PNG · Pointer Flow'), this.ctx.color)
    }
    else if (preview) {
      stageTitle = 'Project Constellation'
      stageMeta = `${preview.name} · ${preview.template}`
      emblemSlug = TEMPLATE_EMBLEMS[preview.template] || 'weapp-vite'
      emblemTitle = preview.template === 'wevu' ? 'WEVU · SFC' : preview.template === 'tailwindcss' ? 'TAILWIND v4' : preview.template === 'react' ? 'REZOR · TSX' : 'WEAPP-VITE'
      nodeLabels = this.stageNodes(undefined, undefined, preview.template)
      stageCaptionLeft = `${fg(theme.text, preview.name, this.ctx.color, true)} ${fg(theme.muted, `· ${preview.template} · ${t(this.ctx, '模板星图实时 morph', 'Your project constellation')}`, this.ctx.color)}`
      stageCaptionRight = fg(theme.ok, `● Node >=18 ✓ · v${process.versions.node}`, this.ctx.color)
    }
    else if (current) {
      const starNum = (underlyingScreen.selected || 0) + 1
      stageTitle = 'Ecosystem Galaxy'
      stageMeta = `star #${starNum} · ${current.slug}`
      emblemSlug = current.slug
      emblemTitle = current.slug.toUpperCase()
      nodeLabels = this.stageNodes(undefined, current)
      const domain = (current.docsUrl || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '')
      stageCaptionLeft = `${fg(theme.text, detail.name || current.slug, this.ctx.color, true)} ${fg(theme.muted, `· ${clipEllipsis(detail.tagline || '', Math.max(12, visualWidth - domain.length - 18))}`, this.ctx.color)}`
      stageCaptionRight = fg(theme.accent2, domain || current.ecosystem, this.ctx.color)
    }
    else {
      stageMeta = selectedHallValue === 'doctor'
        ? 'diagnostics · read-only'
        : selectedHallValue === 'ecosystem'
          ? 'ecosystem 6/11'
          : selectedHallValue === 'lab'
            ? 'local lab · offline'
            : selectedHallValue === 'more'
              ? 'utilities · offline'
              : 'weapp-vite focus'
      emblemSlug = selectedHallValue === 'create' || selectedHallValue === 'project-status' || selectedHallValue === 'lab'
        ? 'weapp-vite'
        : selectedHallValue === 'more'
          ? 'varo'
          : 'weapp'
      emblemTitle = selectedHallValue === 'create'
        ? 'WEAPP-VITE'
        : selectedHallValue === 'doctor'
          ? 'DOCTOR · RO'
          : selectedHallValue === 'lab'
            ? 'VISUAL LAB'
            : selectedHallValue === 'more'
              ? 'TOOLS'
              : selectedHallValue === 'ecosystem'
                ? 'WEAPP CLI'
                : 'WEAPP-VITE'
      stageCaptionLeft = `${fg(theme.text, selectedHallValue === 'ecosystem' ? 'weapp' : 'weapp-vite', this.ctx.color, true)} ${fg(theme.muted, `· ${clipEllipsis(hallDeck.captionSub, Math.max(12, visualWidth - 36))}`, this.ctx.color)}`
    }

    const stageTop = wide
      ? paneHeader(stageTitle, stageMeta, rightBoxWidth, this.ctx.color, theme, false, theme.bg)
      : ''
    const stageCaption = wide ? this.formatHeaderLine(stageCaptionLeft, stageCaptionRight, visualWidth) : ''

    let inspectorBox: string[] = []
    if (wide) {
      const innerInspectorRows = Math.max(1, inspectorBoxHeight - 2)
      const insLines: string[] = []
      let insTitle = 'Inspector Deck'
      let insTag = preview ? (this.createDryRun ? 'DRY-RUN' : 'EXECUTE') : current?.ecosystem || hallDeck.tag
      let bottomCmdBox: string[] = []
      const boxInnerW = Math.max(12, visualWidth - 4)

      if (underlyingScreen.type === 'doctor') {
        insTitle = 'Evidence & Advice'
        insTag = underlyingScreen.jsonMode ? t(this.ctx, '返回卡片', 'Card View') : t(this.ctx, '切换 --json', 'Toggle --json')
        if (underlyingScreen.jsonMode && activeCheck) {
          const jsonText = JSON.stringify({
            ok: underlyingScreen.report.ok,
            projectRoot: underlyingScreen.report.projectRoot,
            check: {
              id: activeCheck.id,
              severity: activeCheck.severity,
              message: activeCheck.message,
              evidence: activeCheck.evidence?.slice(0, 2),
              advice: activeCheck.advice,
            },
          }, null, 2).split('\n')
          insLines.push(...subBox(jsonText.slice(0, Math.max(3, innerInspectorRows - 3)).map(line => fg(theme.body, clipEllipsis(line, boxInnerW), this.ctx.color)), visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))
        }
        else if (activeCheck) {
          const isWarn = activeCheck.severity === 'warning'
          const isErr = activeCheck.severity === 'error'
          const sevBadge = isErr
            ? pill(theme.err, theme.warnBg, ' error ', this.ctx.color, true)
            : isWarn
              ? pill(theme.warn, theme.warnBg, ' warning ', this.ctx.color, true)
              : pill(theme.ok, theme.okBg, ' passed ', this.ctx.color, true)
          insLines.push(this.formatHeaderLine(
            fg(isErr ? theme.err : isWarn ? theme.warn : theme.text, `${isErr ? '✗' : isWarn ? '▲' : '✓'} ${activeCheck.id} · ${clipEllipsis(sanitize(activeCheck.message), Math.max(12, visualWidth - 28))}`, this.ctx.color, true),
            sevBadge,
            visualWidth,
          ))
          const evRows: string[] = [
            `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, 'message  ', this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(activeCheck.message), Math.max(10, boxInnerW - 13)), this.ctx.color)}`,
          ]
          for (const ev of (activeCheck.evidence || []).slice(0, 2)) {
            evRows.push(`${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, 'evidence ', this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(ev), Math.max(10, boxInnerW - 13)), this.ctx.color)}`)
          }
          const adv = activeCheck.advice || t(this.ctx, '当前检查项状态正常，无需改动。', 'Check passed cleanly; no action required.')
          evRows.push(`${fg(theme.border, '└─', this.ctx.color)} ${fg(theme.muted, 'advice   ', this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(adv), Math.max(10, boxInnerW - 13)), this.ctx.color)}`)
          insLines.push(...subBox(evRows, visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))

          const barBg = isWarn || isErr ? theme.warnBg : theme.okBg
          const barFg = isWarn || isErr ? theme.warn : theme.ok
          const barBorder = isWarn || isErr ? theme.warn : theme.ok
          const barHint = isWarn || isErr
            ? t(this.ctx, '推荐核对后清理冲突项（只读检查未改动磁盘）', 'Read-only check · review evidence above')
            : t(this.ctx, '当前项目此项检查通过，无需操作', 'This diagnostic check passed cleanly')
          const cmdPill = pill(barFg, theme.bg, ' weapp doctor . --json ', this.ctx.color, true)
          bottomCmdBox = subBox([
            this.formatHeaderLine(
              fg(theme.text, clipEllipsis(barHint, Math.max(12, boxInnerW - stringWidth(cmdPill) - 2)), this.ctx.color),
              cmdPill,
              boxInnerW,
            ),
          ], visualWidth, this.ctx.color, theme, { bg: barBg, border: mixHex(barBg, barBorder, 0.50), leftAccent: barBorder, outerBg: theme.bg })
        }
      }
      else if (underlyingScreen.type === 'project') {
        const pCtx = underlyingScreen.context
        const pmName = pCtx.packageManager.name || 'npm'
        const pName = sanitize(pCtx.manifest?.name || path.basename(pCtx.projectRoot))
        const pmFull = pCtx.packageManager.name
          ? `${pCtx.packageManager.name}${pCtx.packageManager.version ? `@${pCtx.packageManager.version}` : ''} (${pCtx.packageManager.source})`
          : pCtx.packageManager.source
        if (underlyingScreen.tab === 'scripts' && activeScript) {
          const [scriptName, scriptCmd] = activeScript
          insTitle = 'Script Inspector'
          insTag = 'package.json'
          const sBadge = this.scriptBadge(scriptName, theme)
          insLines.push(this.formatHeaderLine(
            `${fg(theme.text, clipEllipsis(sanitize(scriptName), Math.max(10, visualWidth - stringWidth(sBadge) - 18)), this.ctx.color, true)} ${sBadge}`,
            fg(theme.muted, `${pmName} · scripts`, this.ctx.color),
            visualWidth,
          ))
          const cmdWrapW = Math.max(14, boxInnerW - 12)
          const wrappedCmd = wrap(sanitize(scriptCmd), cmdWrapW).slice(0, 3)
          const detailRows: string[] = wrappedCmd.map((line, i) =>
            i === 0
              ? `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '脚本内容 ', 'command  '), this.ctx.color)}${fg(theme.text, line, this.ctx.color)}`
              : `${fg(theme.border, '│ ', this.ctx.color)} ${' '.repeat(9)}${fg(theme.text, line, this.ctx.color)}`,
          )
          detailRows.push(
            `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '执行目录 ', 'workdir  '), this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(pCtx.projectRoot), cmdWrapW), this.ctx.color)}`,
            `${fg(theme.border, '└─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '执行策略 ', 'policy   '), this.ctx.color)}${fg(theme.body, clipEllipsis(t(this.ctx, '先确认后接管终端 · Ctrl+C 安全清理子进程', 'Confirm-first · Ctrl+C cleans child processes'), cmdWrapW), this.ctx.color)}`,
          )
          insLines.push(...subBox(detailRows, visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))
          const runBtn = pill(theme.light ? '#ffffff' : theme.bg, theme.accent2, ` ${t(this.ctx, '↵ 运行脚本', '↵ Run Script')} `, this.ctx.color, true)
          bottomCmdBox = subBox([
            this.formatHeaderLine(
              fg(theme.ok, clipEllipsis(`$ ${pmName} run ${scriptName}`, Math.max(14, boxInnerW - stringWidth(runBtn) - 2)), this.ctx.color, true),
              runBtn,
              boxInnerW,
            ),
          ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        }
        else {
          insTitle = 'Project Metadata'
          insTag = pCtx.kind.toUpperCase()
          const allIssues = [...pCtx.issues, ...pCtx.packageManager.conflicts]
          const statusBadge = pCtx.kind === 'invalid'
            ? pill(theme.err, theme.warnBg, ' invalid ', this.ctx.color, true)
            : allIssues.length
              ? pill(theme.warn, theme.warnBg, ` ${allIssues.length} warn `, this.ctx.color, true)
              : pill(theme.ok, theme.okBg, ' healthy ', this.ctx.color, true)
          insLines.push(this.formatHeaderLine(
            `${fg(theme.text, clipEllipsis(pName, Math.max(12, visualWidth - stringWidth(statusBadge) - 20)), this.ctx.color, true)} ${statusBadge}`,
            fg(theme.muted, clipEllipsis(pmFull, 22), this.ctx.color),
            visualWidth,
          ))
          const metaW = Math.max(14, boxInnerW - 12)
          const totalScripts = Object.keys(pCtx.manifest?.scripts || {}).length
          const depCount = Object.keys(pCtx.manifest?.dependencies || {}).length
          const devDepCount = Object.keys(pCtx.manifest?.devDependencies || {}).length
          const firstIssue = allIssues[0]
          const healthText = firstIssue
            ? (this.ctx.lang === 'zh-CN' && firstIssue.messageZh ? firstIssue.messageZh : firstIssue.message)
            : t(this.ctx, '结构完整，支持只读体检、依赖安装与脚本执行', 'Healthy · ready for doctor, install & scripts')
          const metaRows = [
            `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '项目目录 ', 'workdir  '), this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(pCtx.projectRoot), metaW), this.ctx.color)}`,
            `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '包管理器 ', 'manager  '), this.ctx.color)}${fg(theme.accent3, clipEllipsis(pmFull, metaW), this.ctx.color)}`,
            `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '工程规模 ', 'summary  '), this.ctx.color)}${fg(theme.body, clipEllipsis(`${totalScripts} scripts · ${depCount} deps · ${devDepCount} devDeps`, metaW), this.ctx.color)}`,
            `${fg(theme.border, '└─', this.ctx.color)} ${fg(theme.muted, t(this.ctx, '诊断状态 ', 'health   '), this.ctx.color)}${fg(firstIssue ? theme.warn : theme.ok, clipEllipsis(sanitize(healthText), metaW), this.ctx.color)}`,
          ]
          insLines.push(...subBox(metaRows, visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))
          const docBtn = pill(theme.ok, theme.okBg, ` ${t(this.ctx, 'D 工程体检', 'D Doctor')} `, this.ctx.color, true)
          bottomCmdBox = subBox([
            this.formatHeaderLine(
              fg(theme.ok, clipEllipsis('$ npx weapp doctor .', Math.max(14, boxInnerW - stringWidth(docBtn) - 2)), this.ctx.color, true),
              docBtn,
              boxInnerW,
            ),
          ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        }
      }
      else if (underlyingScreen.type === 'lab') {
        insTitle = 'Loopback Telemetry'
        insTag = 'CSP \'self\''
        const logTab = underlyingScreen.tab === 'logs'
          ? pill(theme.text, theme.pillBg, ` ${t(this.ctx, '实时请求流', 'Live Stream')} `, this.ctx.color, true)
          : pill(theme.muted, theme.paneDeep, ` ${t(this.ctx, '实时请求流', 'Live Stream')} `, this.ctx.color, false)
        const routeTab = underlyingScreen.tab === 'routes'
          ? pill(theme.text, theme.pillBg, ` ${t(this.ctx, '封闭路由表 (19)', 'Closed Routes (19)')} `, this.ctx.color, true)
          : pill(theme.muted, theme.paneDeep, ` ${t(this.ctx, '封闭路由表 (19)', 'Closed Routes (19)')} `, this.ctx.color, false)
        insLines.push(this.formatHeaderLine(`${logTab} ${routeTab}`, pill(theme.accent2, theme.accentBg, ` ${underlyingScreen.logs.length} req · 1 blocked `, this.ctx.color, false), visualWidth))
        if (underlyingScreen.tab === 'logs') {
          const logRows = underlyingScreen.logs.slice(0, Math.max(3, innerInspectorRows - 4)).map((row) => {
            const okStatus = row.status === 200
            const method = fg(okStatus ? theme.accent3 : theme.warn, row.method.padEnd(4), this.ctx.color, true)
            const code = fg(okStatus ? theme.ok : theme.warn, String(row.status), this.ctx.color, true)
            const leftLog = `${method}  ${fg(theme.text, clipEllipsis(row.path, Math.max(10, boxInnerW - 31)), this.ctx.color)}`
            const rightLog = `${code}   ${fg(theme.muted, `${row.mime.slice(0, 14).padEnd(14)} ${row.ms.padStart(5)}`, this.ctx.color)}`
            return this.formatHeaderLine(leftLog, rightLog, boxInnerW)
          })
          insLines.push(...subBox(logRows, visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))
        }
        else {
          const halfCol = Math.max(16, Math.floor((boxInnerW - 3) / 2))
          const colPair = (a: string, av: string, b: string, bv: string) =>
            `${this.formatHeaderLine(fg(theme.body, a, this.ctx.color), fg(theme.muted, av, this.ctx.color), halfCol)}   ${this.formatHeaderLine(fg(theme.body, b, this.ctx.color), fg(theme.muted, bv, this.ctx.color), boxInnerW - halfCol - 3)}`
          insLines.push(...subBox([
            colPair('/ & /index.html', 'HTML', '/data.json', 'Catalog + Logo'),
            colPair('/style.css & /app.js', 'Lab UI', '/logos/*.svg|png', '11 Brands'),
            colPair('/syne-*.woff2', 'OFL Font', '/geist-*.woff2', 'OFL Font'),
            colPair('Cache-Control', 'no-store', 'X-Content-Type', 'nosniff'),
          ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border }))
        }
        bottomCmdBox = [
          this.formatHeaderLine(
            fg(theme.muted, clipEllipsis(t(this.ctx, '提示：支持 npx weapp lab --no-open 仅输出本机地址', 'Tip: npx weapp lab --no-open prints loopback URL only'), Math.max(16, visualWidth - 13)), this.ctx.color),
            fg(theme.ok, '0 telemetry', this.ctx.color, true),
            visualWidth,
          ),
        ]
      }
      else if (preview) {
        insTitle = 'Preflight & Output Tree'
        insTag = this.createDryRun ? 'DRY-RUN' : 'EXECUTE'
        const entryFile = TEMPLATE_ENTRY_FILES[preview.template] || 'src/app.ts + index.wxml'
        const pm = this.projectContext?.packageManager.name || 'pnpm'
        insLines.push(this.formatHeaderLine(
          fg(theme.accent3, `route: weapp-vite → ./${clipEllipsis(preview.name, 20)}`, this.ctx.color, true),
          pill(theme.ok, theme.okBg, ` ${pm} · ${this.createInstall && !this.createDryRun ? t(this.ctx, '自动安装', 'auto install') : t(this.ctx, '不自动安装', 'no auto-install')} `, this.ctx.color, false),
          visualWidth,
        ))
        // Twin side-by-side bordered cards matching flow-create.html (GENERATED FILES | SAFETY & VERIFY)!
        const leftCardW = Math.max(22, Math.floor((visualWidth - 1) * 0.52))
        const rightCardW = Math.max(20, visualWidth - 1 - leftCardW)
        const lcInner = Math.max(10, leftCardW - 4)
        const rcInner = Math.max(10, rightCardW - 4)
        // Adapt card body rows to available inspector height so bottom border ╰──╯ never clips.
        const maxCardBody = Math.max(4, Math.min(6, innerInspectorRows - 6))
        const allFileRows = [
          fg(theme.muted, 'GENERATED FILES', this.ctx.color, true),
          `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.text, 'package.json', this.ctx.color, true)}`,
          `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.body, 'vite.config.ts', this.ctx.color)}`,
          `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.body, clipEllipsis(entryFile, Math.max(10, lcInner - 3)), this.ctx.color)}`,
          `${fg(theme.border, '├─', this.ctx.color)} ${fg(theme.body, 'src/pages/index/', this.ctx.color)}`,
          `${fg(theme.border, '└─', this.ctx.color)} ${fg(theme.body, 'project.config.json', this.ctx.color)}`,
        ]
        const fileRows = maxCardBody >= 6
          ? allFileRows
          : maxCardBody === 5
            ? [allFileRows[0], allFileRows[1], allFileRows[2], allFileRows[3], allFileRows[5]]
            : [allFileRows[0], allFileRows[1], allFileRows[3], allFileRows[5]]
        const allSafetyRows = [
          fg(theme.muted, 'SAFETY & VERIFY', this.ctx.color, true),
          `${fg(theme.ok, '✓', this.ctx.color)} ${fg(theme.body, clipEllipsis(t(this.ctx, '目录非空保护已通过', 'Empty directory guard passed'), rcInner - 2), this.ctx.color)}`,
          `${fg(theme.ok, '✓', this.ctx.color)} ${fg(theme.body, clipEllipsis(t(this.ctx, `Node v${process.versions.node} 满足要求`, `Node v${process.versions.node} >= 18`), rcInner - 2), this.ctx.color)}`,
          this.createDryRun
            ? `${fg(theme.accent2, '●', this.ctx.color)} ${fg(theme.body, clipEllipsis(t(this.ctx, '离线模式：不请求 npm', 'Offline mode: zero npm requests'), rcInner - 2), this.ctx.color)}`
            : `${fg(theme.ok, '✓', this.ctx.color)} ${fg(theme.body, clipEllipsis(t(this.ctx, '在线下载官方脚手架', 'Downloads official scaffold'), rcInner - 2), this.ctx.color)}`,
          `${fg(theme.ok, '✓', this.ctx.color)} ${fg(theme.body, clipEllipsis(t(this.ctx, '创建后自动校验产物', 'Post-create artifact verification'), rcInner - 2), this.ctx.color)}`,
          '',
        ]
        const safetyRows = allSafetyRows.slice(0, fileRows.length)
        const filesCard = subBox(fileRows, leftCardW, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        const safetyCard = subBox(safetyRows, rightCardW, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        for (let r = 0; r < Math.min(filesCard.length, safetyCard.length); r++) {
          insLines.push(`${filesCard[r]} ${safetyCard[r]}`)
        }
        const dryFlag = this.createDryRun ? ' --dry-run' : ''
        const instFlag = this.createInstall && !this.createDryRun ? ` --install --package-manager ${pm}` : ''
        const fullCmd = `$ npx weapp create weapp-vite ${preview.name} --template ${preview.template}${instFlag}${dryFlag}`
        const confirmBtn = pill(theme.light ? '#ffffff' : theme.bg, theme.accent2, ` ${t(this.ctx, '↵ 确认创建', '↵ Create')} `, this.ctx.color, true)
        bottomCmdBox = subBox([
          this.formatHeaderLine(
            fg(theme.ok, clipEllipsis(fullCmd, Math.max(14, boxInnerW - stringWidth(confirmBtn) - 2)), this.ctx.color, true),
            confirmBtn,
            boxInnerW,
          ),
        ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
      }
      else if (current) {
        insTitle = 'weapp info'
        insTag = current.ecosystem
        const stBadge = current.status === 'stable'
          ? pill(theme.ok, theme.okBg, ` ${current.status} `, this.ctx.color, false)
          : pill(theme.warn, theme.warnBg, ` ${current.status} `, this.ctx.color, false)
        const repoSlug = current.github || current.ecosystem
        insLines.push(this.formatHeaderLine(
          `${fg(theme.text, detail.name || projectId(current), this.ctx.color, true)} ${stBadge}`,
          fg(theme.muted, repoSlug || current.ecosystem, this.ctx.color),
          visualWidth,
        ))
        if (detail.tagline) {
          insLines.push(fg(theme.body, clipEllipsis(sanitize(detail.tagline), visualWidth), this.ctx.color))
        }
        const capabilities = detail.capabilities?.slice(0, 4).map(sanitize).join(' · ')
        const labelWidth = 11
        const metadata = ([
          [t(this.ctx, '适用场景', 'Best for'), detail.audience],
          [t(this.ctx, '官方链接', 'Docs'), current.docsUrl],
        ] as const).flatMap(([label, value]) => value
          ? [`${fg(theme.muted, padLine(label, labelWidth), this.ctx.color)}${fg(theme.body, clipEllipsis(sanitize(value), visualWidth - labelWidth), this.ctx.color)}`]
          : [])
        const rawCmd = current.status === 'planned'
          ? t(this.ctx, '规划中 · 暂无安装命令', 'Planned · No installation command')
          : current.quickStart?.command || current.installCommand || ''
        const cmd = current.status === 'planned' || !rawCmd || rawCmd.startsWith('$') ? rawCmd : `$ ${rawCmd}`
        bottomCmdBox = subBox([
          this.formatHeaderLine(
            fg(current.status === 'planned' ? theme.muted : theme.ok, clipEllipsis(cmd, Math.max(12, boxInnerW - 16)), this.ctx.color, true),
            current.status === 'planned' ? '' : fg(theme.accent1, t(this.ctx, 'D 文档 · R 仓库', 'D Docs · R Repo'), this.ctx.color, true),
            boxInnerW,
          ),
        ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        let spareRows = innerInspectorRows - bottomCmdBox.length - insLines.length - Number(Boolean(capabilities)) - metadata.length
        if (capabilities) {
          if (spareRows > 0) {
            insLines.push('')
            spareRows--
          }
          insLines.push(fg(theme.muted, clipEllipsis(capabilities, visualWidth), this.ctx.color))
        }
        if (metadata.length && spareRows > 0) {
          insLines.push('')
        }
        insLines.push(...metadata)
      }
      else {
        insTag = hallDeck.tag
        const pillsText = hallDeck.pills.map((item, idx) => pill(
          idx === 1 ? theme.ok : theme.body,
          idx === 1 ? theme.okBg : theme.paneDeep,
          ` ${item} `,
          this.ctx.color,
          false,
        )).join(' ')
        insLines.push(this.formatHeaderLine(fg(theme.accent3, clipEllipsis(hallDeck.title, Math.max(16, visualWidth - stringWidth(pillsText) - 2)), this.ctx.color, true), pillsText, visualWidth))
        hallDeck.tree.forEach((line, idx) => {
          const branch = idx === hallDeck.tree.length - 1 ? '└─' : '├─'
          insLines.push(`${fg(theme.border, branch, this.ctx.color)} ${fg(theme.body, clipEllipsis(line, Math.max(8, visualWidth - 3)), this.ctx.color)}`)
        })
        bottomCmdBox = subBox([
          this.formatHeaderLine(
            fg(theme.ok, clipEllipsis(hallDeck.cmd, Math.max(14, boxInnerW - 16)), this.ctx.color, true),
            fg(theme.accent1, t(this.ctx, '↵ Enter 启动', '↵ Enter'), this.ctx.color, true),
            boxInnerW,
          ),
        ], visualWidth, this.ctx.color, theme, { bg: theme.paneDeep, border: theme.border })
        if (insLines.length + bottomCmdBox.length < innerInspectorRows) {
          insLines.splice(1, 0, '')
        }
      }

      const addTopPad = insLines.length + bottomCmdBox.length + 1 <= innerInspectorRows
      const paddedInsLines = addTopPad ? ['', ...insLines] : insLines
      const fitted = bottomCmdBox.length
        ? paddedInsLines.slice(0, Math.max(0, innerInspectorRows - bottomCmdBox.length))
        : paddedInsLines.slice(0, innerInspectorRows)
      if (bottomCmdBox.length) {
        while (fitted.length < innerInspectorRows - bottomCmdBox.length) {
          fitted.push('')
        }
        fitted.push(...bottomCmdBox)
      }
      else {
        while (fitted.length < innerInspectorRows) {
          fitted.push('')
        }
      }
      inspectorBox = [
        paneHeader(insTitle, insTag, rightBoxWidth, this.ctx.color, theme, false, theme.bg),
        ...fitted.map(row => paneRow(clipLine(row, visualWidth), rightBoxWidth, this.ctx.color, theme, false, theme.bg)),
        paneFooter(rightBoxWidth, this.ctx.color, theme, false, theme.bg),
      ]
      const rightX0 = leftBoxWidth + 3
      const rightX1 = leftBoxWidth + 2 + rightBoxWidth
      const insHeaderY = 1 + stageBoxHeight + 1
      const insBottomY = 1 + cockpitHeight - 2
      if (underlyingScreen.type === 'doctor') {
        addHit(Math.max(rightX0, rightX1 - 18), rightX1, insHeaderY, insHeaderY, () => this.key('j', { name: 'j' }, this.finish))
      }
      else if (underlyingScreen.type === 'project' && bottomCmdBox.length) {
        addHit(rightX0 + 1, rightX1 - 1, insBottomY - 1, insBottomY + 1, () => {
          if (underlyingScreen.tab === 'scripts' && activeScript) {
            return this.projectAction(underlyingScreen.context, 'scripts', activeScript[0])
          }
          return this.openDoctor(underlyingScreen.context.projectRoot)
        })
      }
      else if (underlyingScreen.type === 'lab') {
        const logTabY = insHeaderY + 1
        const midRight = rightX0 + Math.floor(rightBoxWidth / 2)
        addHit(rightX0 + 2, rightX0 + 16, logTabY, logTabY, () => {
          underlyingScreen.tab = 'logs'
          this.render()
        })
        addHit(rightX0 + 17, midRight + 10, logTabY, logTabY, () => {
          underlyingScreen.tab = 'routes'
          this.render()
        })
      }
      else if (bottomCmdBox.length && (underlyingScreen === this.hall || underlyingScreen.type === 'projects' || isWizard)) {
        addHit(rightX0 + 1, rightX1 - 1, insBottomY - 1, insBottomY + 1, () => this.key('', { name: 'return' }, this.finish))
      }
    }

    // Build split left/right keycap footer matching every Round 2 HTML artboard!
    let leftFooter: string[] = this.ctx.motion
      ? [t(this.ctx, '↑↓ 移动', '↑↓ move'), t(this.ctx, '↵ 进入', 'Enter open'), t(this.ctx, 'Space 暂停粒子', 'Space pause')]
      : [t(this.ctx, '↑↓ 移动', '↑↓ move'), t(this.ctx, '↵ 进入', 'Enter open')]
    let rightFooter: string[] = [t(this.ctx, 'T 换肤', 'T theme'), t(this.ctx, 'Q 退出', 'Q quit')]

    if (isThemeModal) {
      leftFooter = [t(this.ctx, 'T 随时换肤', 'T switch'), t(this.ctx, '--theme 单次覆盖', '--theme override'), t(this.ctx, 'WEAPP_THEME 环境变量', 'WEAPP_THEME env')]
      rightFooter = [t(this.ctx, 'NO_COLOR 自动无色降级', 'NO_COLOR fallback')]
    }
    else if (underlyingScreen.type === 'doctor') {
      leftFooter = [t(this.ctx, '↑↓ 切换检查项', '↑↓ check'), t(this.ctx, 'W 只看警告', 'W warn'), t(this.ctx, 'J 预览 --json', 'J --json'), t(this.ctx, 'R 重新体检', 'R rerun')]
      rightFooter = [t(this.ctx, 'T 主题', 'T theme'), t(this.ctx, 'Esc 返回工作台', 'Esc back')]
    }
    else if (underlyingScreen.type === 'project') {
      leftFooter = underlyingScreen.tab === 'scripts'
        ? [
            t(this.ctx, '↑↓ 选择脚本', '↑↓ select'),
            t(this.ctx, 'Tab 概览', 'Tab overview'),
            t(this.ctx, '↵ 运行选中', 'Enter run'),
            ...(underlyingScreen.context.manifest ? [t(this.ctx, 'I 安装', 'I install')] : []),
            t(this.ctx, 'D 体检', 'D doctor'),
          ]
        : [
            t(this.ctx, 'Tab 脚本列表', 'Tab scripts'),
            ...(underlyingScreen.context.manifest ? [t(this.ctx, 'I 安装依赖', 'I install')] : []),
            t(this.ctx, 'D 工程体检', 'D doctor'),
          ]
      rightFooter = [t(this.ctx, 'T 主题', 'T theme'), t(this.ctx, 'Esc 返回工作台', 'Esc back')]
    }
    else if (underlyingScreen.type === 'lab') {
      leftFooter = [t(this.ctx, 'O 打开浏览器', 'O browser'), t(this.ctx, 'C 复制链接', 'C copy'), t(this.ctx, 'L 切换语言', 'L lang'), t(this.ctx, 'M 动效开关', 'M motion'), t(this.ctx, 'T 换肤', 'T theme')]
      rightFooter = [t(this.ctx, 'Esc 返回工作台', 'Esc back')]
    }
    else if (underlyingScreen.type === 'projects') {
      leftFooter = underlyingScreen.filtered
        ? [t(this.ctx, '↑↓ 选择项目', '↑↓ select'), t(this.ctx, 'D 打开文档', 'D docs'), t(this.ctx, 'R 打开仓库', 'R repo')]
        : [t(this.ctx, 'Tab 切换 6 / 11 生态', 'Tab 6/11'), t(this.ctx, '↑↓ 选择项目', '↑↓ select'), t(this.ctx, 'D 打开文档', 'D docs'), t(this.ctx, 'R 打开仓库', 'R repo')]
      rightFooter = [t(this.ctx, 'Esc 返回工作台', 'Esc back')]
    }
    else if (underlyingScreen.type === 'menu' && underlyingScreen.templates) {
      const confirm = t(this.ctx, '↵ 确认摘要', 'Enter summary')
      leftFooter = width < 60
        ? [confirm, t(this.ctx, '↑↓ 模板', '↑↓ tpl'), 'I', 'D']
        : [t(this.ctx, '↑↓ 模板', '↑↓ tpl'), t(this.ctx, 'I 切换 --install', 'I --install'), t(this.ctx, 'D 切换 --dry-run', 'D --dry-run'), confirm]
      rightFooter = [t(this.ctx, 'Esc 取消创建', 'Esc cancel')]
    }
    else if (underlyingScreen.type === 'input') {
      leftFooter = [t(this.ctx, '↵ 继续', 'Enter continue')]
      rightFooter = [t(this.ctx, 'Esc 取消', 'Esc cancel')]
    }
    else if (underlyingScreen.type === 'summary') {
      leftFooter = [t(this.ctx, '↑↓ 滚动', '↑↓ scroll'), underlyingScreen.confirmation ? t(this.ctx, '↵ 执行', 'Enter run') : t(this.ctx, '↵ 创建', 'Enter create')]
      rightFooter = [t(this.ctx, 'Esc 取消', 'Esc cancel')]
    }
    else if (underlyingScreen.type === 'detail') {
      leftFooter = [t(this.ctx, 'D 文档', 'D docs'), t(this.ctx, 'R 仓库', 'R repo'), t(this.ctx, 'T 主题', 'T theme')]
      rightFooter = [t(this.ctx, 'Esc 返回', 'Esc back')]
    }
    else if (underlyingScreen.type === 'result') {
      leftFooter = underlyingScreen.context?.manifest
        ? [t(this.ctx, 'I 安装', 'I install'), t(this.ctx, 'S 脚本', 'S scripts'), t(this.ctx, 'D 诊断', 'D doctor'), t(this.ctx, '↑↓ 滚动', '↑↓ scroll')]
        : [t(this.ctx, '↑↓ 滚动', '↑↓ scroll')]
      rightFooter = [t(this.ctx, 'Esc 返回', 'Esc back')]
    }
    else if (underlyingScreen === this.hall) {
      const jumpRange = `1–${Math.min(9, entries.length)}`
      const pendingFooter = [t(this.ctx, '正在识别项目…', 'Detecting…'), t(this.ctx, 'C 创建', 'C create')]
      if (width < 60) {
        leftFooter = this.projectPending
          ? pendingFooter
          : [t(this.ctx, '↑↓ 选择', '↑↓'), 'Enter', ...(this.ctx.motion ? ['Space'] : [])]
        rightFooter = ['Q']
      }
      else {
        leftFooter = this.projectPending
          ? [...pendingFooter, t(this.ctx, 'T 主题', 'T theme')]
          : [t(this.ctx, '↑↓ 移动', '↑↓ move'), `${jumpRange} ${t(this.ctx, '直达', 'jump')}`, t(this.ctx, '↵ 进入', 'Enter open'), t(this.ctx, 'Tab 全部 11 生态', 'Tab 11'), ...(this.ctx.motion ? [t(this.ctx, 'Space 暂停粒子', 'Space pause')] : [])]
        rightFooter = [t(this.ctx, 'T 主题', 'T theme'), t(this.ctx, 'Q 退出', 'Q quit')]
      }
    }
    else if (underlyingScreen.type === 'preparing') {
      leftFooter = [t(this.ctx, 'Esc 取消本次创建', 'Esc cancel')]
      rightFooter = []
    }
    const styledFooter = this.renderKeycapFooter(leftFooter, rightFooter, width, height, isThemeModal ? fullTheme : theme, addFrameHit)

    if (isThemeModal && wide) {
      const modalInfo = this.renderThemeModal(width, height, screen.selected || 0, fullTheme)
      const modalHeight = modalInfo.rows.length
      const modalWidth = modalInfo.width
      const modalRow0 = Math.max(2, Math.floor((height - 1 - modalHeight) / 2) + 1)
      const modalCol0 = Math.max(2, Math.floor((width - modalWidth) / 2) + 1)
      // Clicking outside the centered /theme modal dismisses & restores the previous theme.
      addFrameHit(1, width, 1, height, () => this.key('', { name: 'escape' }, this.finish))
      addFrameHit(modalCol0, modalCol0 + modalWidth - 1, modalRow0, modalRow0 + modalHeight - 1, () => {})
      for (let index = 0; index < THEMES.length; index++) {
        const [r0, r1] = modalInfo.itemRowRanges[index]
        addFrameHit(modalCol0 + 1, modalCol0 + modalWidth - 2, modalRow0 + r0, modalRow0 + r1, () => {
          if (screen.selected === index) {
            return this.key('', { name: 'return' }, this.finish)
          }
          screen.selected = index
          this.ctx.theme = THEMES[index]
          this.render()
        }, `theme:${index}`)
      }
    }
    if (cursorPos) {
      cursorPos.row += chromeGap + chromePadding
    }
    // iTerm2 inline images occupy character cells that the animated orbit rewrites.
    const logoSprite = protocol === 'iterm2' && wide && !isThemeModal && visualWidth >= 40
      ? renderLogoSprite(emblemSlug, theme.bg, this.ctx.color)
      : []
    return { screen, underlyingScreen, isThemeModal, protocol, width, height, projects, focusTo, hideVisual, wide, chromePadding, chromeGap, leftWidth, leftBoxWidth, rightBoxWidth, visualWidth, visualHeight, cockpitHeight, lines, stageTop, stageCaption, emblemSlug, emblemTitle, logoSprite, nodeLabels, left: leftColumn, inspectorBox, footer: styledFooter, preview, hitZones, cursorPos }
  }

  frame() {
    const { width, height: viewportHeight } = this.session.dimensions()
    const progressLabel = this.progressLabel()
    const themeName = this.currentTheme()
    const theme = getTheme(themeName)
    const cached = this.layoutCache
    const layout = cached && cached.width === width && cached.height === viewportHeight
      && cached.screen === this.screen && cached.lang === this.ctx.lang
      && cached.theme === themeName
      && cached.color === this.ctx.color && cached.motion === this.ctx.motion
      && cached.value.protocol === this.session.graphicsProtocol
      && cached.progressLabel === progressLabel
      && cached.hoveredKey === this.hoveredKey
      ? cached.value
      : this.layout(width, viewportHeight, progressLabel)
    this.layoutCache = { width, height: viewportHeight, screen: this.screen, lang: this.ctx.lang, theme: themeName, color: this.ctx.color, motion: this.ctx.motion, progressLabel, hoveredKey: this.hoveredKey, value: layout }
    const { screen, underlyingScreen, isThemeModal, protocol, height, projects, focusTo, hideVisual, wide, chromePadding, chromeGap, leftBoxWidth, rightBoxWidth, visualWidth, visualHeight, cockpitHeight, stageTop, stageCaption, emblemSlug, emblemTitle, logoSprite, nodeLabels, left, inspectorBox, footer, preview, hitZones, cursorPos } = layout
    this.hitZones = hitZones
    this.session.setCursor(cursorPos)
    if (focusTo !== this.focusTo) {
      this.focusFrom = this.focus
      this.focusTo = focusTo
      this.focusAt = this.time
    }
    if (!this.ctx.motion || this.paused) {
      this.focusFrom = this.focusTo
    }
    const transition = this.ctx.motion && !this.paused ? Math.min(1, (this.time - this.focusAt) / 0.25) : 1
    this.focus = this.focusFrom + (this.focusTo - this.focusFrom) * transition * transition * (3 - 2 * transition)
    if (preview && (preview.name !== this.previewTo.name || preview.template !== this.previewTo.template)) {
      this.previewFrom = this.previewTo
      this.previewTo = preview
      this.previewAt = this.time
    }
    const previewTransition = !this.ctx.motion || this.paused ? 1 : Math.min(1, (this.time - this.previewAt) / 0.25)
    const isOpeningLogo = underlyingScreen === this.hall && this.ctx.motion && this.time < 1.2 && protocol === 'unicode'
    const isCelebration = Boolean(preview && underlyingScreen.type === 'result' && underlyingScreen.successAt !== undefined)
    const showInlineLogo = Boolean(wide && this.ctx.color && !isCelebration && !isThemeModal && (protocol === 'kitty' || protocol === 'sixel') && visualHeight >= 7 && visualWidth >= 40)
    // Match the scene's inline-logo caption row, leaving it clear of the sprite.
    const spriteTop = Math.min(visualHeight - 2, Math.floor(visualHeight / 2) + 2) - logoSprite.length
    const spriteLeft = logoSprite.length ? Math.floor((visualWidth - stringWidth(logoSprite[0])) / 2) : 0
    const showLogoSprite = logoSprite.length > 0 && spriteTop >= 1 && spriteLeft >= 1 && !isCelebration
    const stageInnerRow = 3 + chromeGap + chromePadding
    const stageInnerLeftCol = leftBoxWidth + 5
    if (showInlineLogo) {
      const logoCols = 8
      const logoRows = 4
      const logoCol = stageInnerLeftCol + Math.max(0, Math.floor((visualWidth - logoCols) / 2))
      const centerRowOffset = Math.max(0, Math.floor(visualHeight / 2) - 2)
      const logoRow = stageInnerRow + centerRowOffset
      this.session.setOverlay({ slug: emblemSlug, row: logoRow, col: logoCol, cols: logoCols, rows: logoRows })
    }
    else {
      this.session.setOverlay(undefined)
    }

    const visualTheme = isThemeModal ? dimTheme(theme) : theme
    const fallbackBadge = this.session.asciiGlyphs ? 'ASCII FALLBACK' : 'UNICODE · FALLBACK'
    const protocolBadge = showLogoSprite ? 'ANSI · LOGO' : showInlineLogo ? (protocol === 'sixel' ? 'SIXEL' : 'KITTY · PNG') : fallbackBadge
    const useDesktopUi = Boolean(wide && this.ctx.color && protocol === 'kitty')
    const useKittyBackdrop = Boolean(showInlineLogo && protocol === 'kitty' && !isCelebration)
    let atlasText: DesktopText[] = []
    if (useKittyBackdrop) {
      const stageTime = this.ctx.motion ? this.time : 1.2
      const rawLabels = nodeLabels?.length
        ? [...nodeLabels]
        : projects.length
          ? projects.map(project => sanitize(project.slug || project.packageName || '').replace('weapp-', ''))
          : ['weapp-vite', 'tailwind', 'pandacss', 'stylex', 'varo', 'sqlite']
      const maxNodes = Math.min(rawLabels.length, Math.max(3, Math.floor(visualWidth / 9)))
      const activeLabels = rawLabels.slice(0, maxNodes)
      const rendered = renderStarAtlasLayers({
        cols: visualWidth,
        rows: visualHeight,
        time: stageTime,
        focus: this.focus,
        nodeCount: maxNodes,
        palette: visualTheme.palette,
        bgHex: useDesktopUi ? visualTheme.pane : visualTheme.bg,
        borderHex: visualTheme.border,
        paneDeepHex: visualTheme.paneDeep,
        light: visualTheme.light,
        protocolBadgeLen: visualWidth >= 44 ? protocolBadge.length : 0,
        labels: activeLabels,
        labelHex: visualTheme.body,
      })
      atlasText = placeStarLabels(rendered.layout, rendered.fallbackLabels, visualWidth, visualHeight).map(label => ({
        row: stageInnerRow - 1 + label.row,
        col: stageInnerLeftCol - 1 + label.col,
        text: label.text,
        fg: label.isFocus ? visualTheme.accent1 : visualTheme.body,
        bold: label.isFocus,
      }))
      const dynamicKey = `${visualWidth}x${visualHeight}:${stageInnerRow}:${stageInnerLeftCol}:${visualTheme.id}:${activeLabels.join('|')}:${Math.round(this.focus * 100)}:${Math.round(stageTime * 50)}`
      this.session.setStageBackdrop({
        row: stageInnerRow,
        col: stageInnerLeftCol,
        cols: visualWidth,
        rows: visualHeight,
        pxW: rendered.pxW,
        pxH: rendered.pxH,
        staticKey: `${rendered.staticKey}:${stageInnerRow}:${stageInnerLeftCol}`,
        staticRgb: rendered.staticRgb,
        staticCompressed: rendered.staticCompressed,
        dynamicKey,
        dynamicRgba: rendered.dynamicRgba,
        dynamicCompressed: rendered.dynamicCompressed,
      })
    }
    else {
      this.session.setStageBackdrop(undefined)
    }

    const visual = (artWidth: number, artHeight: number) => isCelebration && preview
      ? renderProjectPreview({ width: artWidth, height: artHeight, from: this.previewFrom, to: this.previewTo, transition: previewTransition, time: this.ctx.motion ? this.time : 0, color: this.ctx.color, celebration: this.ctx.motion ? (this.time - (underlyingScreen.type === 'result' ? underlyingScreen.successAt! : 0)) / 0.8 : 1, palette: visualTheme.palette, surfaceBg: wide && this.ctx.color ? visualTheme.bg : undefined })
      : renderScene(isOpeningLogo ? 'logo' : 'orbit', { width: artWidth, height: artHeight, time: this.ctx.motion ? this.time : 1.2, opening: underlyingScreen === this.hall, catalog: projects, logo: this.ctx.logo, color: this.ctx.color, focus: this.focus, palette: visualTheme.palette, emblem: emblemSlug, emblemTitle, nodeLabels, surfaceBg: wide && this.ctx.color ? visualTheme.bg : undefined, inlineImage: showInlineLogo || showLogoSprite, kittyBackdrop: useKittyBackdrop, fitViewport: wide, protocolBadge: wide && !isThemeModal ? protocolBadge : undefined })
    const lines = [...layout.lines]
    if (wide) {
      const stageRows = visual(visualWidth, visualHeight).map((row, index) => {
        const sprite = showLogoSprite ? logoSprite[index - spriteTop] : undefined
        const content = sprite ? this.spliceOverlayRow(row, sprite, spriteLeft, visualWidth, visualTheme.bg) : row
        return paneRow(clipLine(content, visualWidth), rightBoxWidth, this.ctx.color, visualTheme, false, visualTheme.bg, useKittyBackdrop)
      })
      const stageBox = [
        stageTop,
        ...stageRows,
        paneRow(rule(visualWidth, this.ctx.color, visualTheme), rightBoxWidth, this.ctx.color, visualTheme, false, visualTheme.bg),
        paneRow(clipLine(stageCaption, visualWidth), rightBoxWidth, this.ctx.color, visualTheme, false, visualTheme.bg),
        paneFooter(rightBoxWidth, this.ctx.color, visualTheme, false, visualTheme.bg),
      ]
      const rightLines = [...stageBox, ...inspectorBox]
      const emptyLeft = ' '.repeat(leftBoxWidth)
      const bg = this.ctx.color ? bgCode(theme.bg) : ''
      const reset = this.ctx.color ? '\u001B[0m' : ''
      const trail = ' '.repeat(Math.max(0, width - 2 - leftBoxWidth - rightBoxWidth))
      for (let row = 0; row < cockpitHeight; row++) {
        const leftPart = left[row] || emptyLeft
        const rightPart = rightLines[row] || ''
        lines.push(`${bg} ${leftPart}${bg} ${rightPart}${bg}${trail}${reset}`)
      }
      // Composite centered floating /theme modal overlay with 1-col / 1-row dark shadow margin on top of the dimmed cockpit.
      if (isThemeModal) {
        const modalInfo = this.renderThemeModal(width, height, screen.selected || 0, theme)
        const modal = modalInfo.rows
        const modalWidth = modalInfo.width
        const startRow = Math.max(2, Math.floor((height - 1 - modal.length) / 2))
        const startCol = Math.max(2, Math.floor((width - modalWidth) / 2))
        const padBg = this.ctx.color ? `${bgCode(theme.bg)} \u001B[0m` : ' '
        const marginRow = this.ctx.color ? `${bgCode(theme.bg)}${' '.repeat(modalWidth + 2)}\u001B[0m` : ' '.repeat(modalWidth + 2)
        if (startRow - 1 >= 1 && startRow - 1 < lines.length) {
          lines[startRow - 1] = this.spliceOverlayRow(lines[startRow - 1], marginRow, startCol - 1, width, theme.bg)
        }
        modal.forEach((modalLine, idx) => {
          const targetRow = startRow + idx
          if (targetRow >= 1 && targetRow < lines.length) {
            lines[targetRow] = this.spliceOverlayRow(lines[targetRow], `${padBg}${modalLine}${padBg}`, startCol - 1, width, theme.bg)
          }
        })
        const afterRow = startRow + modal.length
        if (afterRow >= 1 && afterRow < lines.length) {
          lines[afterRow] = this.spliceOverlayRow(lines[afterRow], marginRow, startCol - 1, width, theme.bg)
        }
      }
    }
    else {
      if (!hideVisual) {
        lines.push(...visual(visualWidth, Math.max(1, visualHeight)).map(row => surfaceLine(row, theme.bg, width, this.ctx.color)))
      }
      lines.push(...left.map(row => surfaceLine(row, theme.bg, width, this.ctx.color)))
    }
    const body = lines.slice(0, Math.max(0, height - 1))
    const chromeBlank = surfaceLine('', theme.chrome, width, this.ctx.color)
    while (body.length < height - 1) {
      body.push(chromePadding ? chromeBlank : surfaceLine('', theme.bg, width, this.ctx.color))
    }
    const footerBar = surfaceLine(footer, theme.chrome, width, this.ctx.color)
    body.push(footerBar)
    if (chromePadding) {
      body.unshift(chromeBlank)
      body.push(chromeBlank)
    }
    if (useDesktopUi) {
      const scr = underlyingScreen
      const screenSig = [
        screen.type,
        screen.selected ?? 0,
        scr.type,
        scr.selected ?? 0,
        this.hoveredKey,
        this.hallQuery,
        this.hallSearchFocused ? 1 : 0,
        this.createDirEditing ? 1 : 0,
        this.createInstall ? 1 : 0,
        this.createDryRun ? 1 : 0,
        this.paused ? 1 : 0,
        this.projectPending ? 1 : 0,
        this.projectContext?.projectRoot || '',
        this.hall.entries.length,
        isOpeningLogo ? 1 : 0,
        isCelebration ? 1 : 0,
        showInlineLogo ? 1 : 0,
        useKittyBackdrop ? 1 : 0,
        emblemTitle,
        protocolBadge,
        isOpeningLogo || isCelebration ? Math.floor(this.time * 20) : 0,
        progressLabel,
        scr.type === 'projects' ? `${scr.all ? 1 : 0}:${scr.query}:${scr.searchFocused === false ? 0 : 1}` : '',
        scr.type === 'doctor' ? `${scr.filter}:${scr.jsonMode ? 1 : 0}:${scr.report.checks.length}` : '',
        scr.type === 'project' ? `${scr.tab}:${scr.query}:${scr.searchFocused ? 1 : 0}:${scr.context.projectRoot}` : '',
        scr.type === 'lab' ? `${scr.tab}:${scr.running ? 1 : 0}:${scr.noOpen ? 1 : 0}:${scr.previewIndex}:${scr.feedback}` : '',
        scr.type === 'input' ? `${scr.value}:${scr.error || ''}` : '',
        scr.type === 'menu' && scr.preview ? `${scr.preview.directory}:${scr.preview.template}` : '',
      ].join('|')
      const compiled = compileDesktopUiFrame(body, width, viewportHeight, theme, screenSig, chromeGap > 0, atlasText, chromePadding)
      this.session.setDesktopSurface(compiled.surface)
      return compiled.lines
    }
    this.session.setDesktopSurface(undefined)
    return body
  }

  private requestFrame() {
    this.session.render(() => this.frame())
  }

  render() {
    // State changes invalidate the one current layout. Animation ticks reuse
    // its search results, wrapped copy and padded columns until the next event.
    this.layoutCache = undefined
    this.requestFrame()
  }

  progressLabel(): string {
    const progress = this.createProgress
    if (!progress) {
      return t(this.ctx, '查询官方版本与 Node 要求…', 'Checking the official version and Node requirement…')
    }
    const labels = {
      planning: t(this.ctx, '正在验证新项目目录…', 'Validating the new project directory…'),
      querying: t(this.ctx, '正在查询官方版本与 Node 要求…', 'Checking the official version and Node requirement…'),
      ready: t(this.ctx, '官方脚手架已就绪', 'Official scaffold ready'),
      failed: t(this.ctx, '准备未完成，确认后显示错误详情。', 'Preparation failed. Confirm to view the error.'),
      executing: t(this.ctx, '准备并运行官方脚手架；首次运行可能下载依赖。', 'Preparing and running the official scaffold; the first run may download dependencies.'),
      validating: t(this.ctx, '正在验证创建结果…', 'Validating the created project…'),
      complete: t(this.ctx, '创建结果已验证', 'Created project verified'),
    }
    const completedMs = progress.phase === 'ready' || progress.phase === 'failed' ? progress.queryElapsedMs ?? progress.elapsedMs : progress.phase === 'complete' ? progress.validationElapsedMs : undefined
    const active = ['planning', 'querying', 'executing', 'validating'].includes(progress.phase) && this.ctx.motion && !this.paused
    const elapsedMs = completedMs ?? (active ? performance.now() - this.progressAt : undefined)
    return `${labels[progress.phase]}${progress.version ? ` · ${progress.version}` : ''}${elapsedMs === undefined ? '' : ` · ${this.duration(elapsedMs)}`}`
  }

  private duration(milliseconds: number): string {
    const value = Math.max(0, milliseconds)
    return value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`
  }

  setCreateProgress(progress?: CreateProgress): void {
    if (!progress || !this.createProgress || progress.phase !== this.createProgress.phase || progress.cwd !== this.createProgress.cwd || progress.packageName !== this.createProgress.packageName) {
      this.progressAt = performance.now()
    }
    this.createProgress = progress
    this.render()
  }

  onCreateCancel(cancel: () => void): () => void {
    this.createCancellations.add(cancel)
    return () => this.createCancellations.delete(cancel)
  }

  waitForCreate<T>(promise: Promise<T>, cancel: () => void, subscribeProgress?: CreateWizardHooks['subscribeProgress']): Promise<T | null> {
    if (!this.session.started) {
      return promise
    }
    if (this.session.closed || this.abortSignal.aborted) {
      cancel()
      void promise.catch(() => {})
      return Promise.resolve(null)
    }
    const previous = this.screen
    return new Promise<T | null>((resolve, reject) => {
      let active = true
      let unsubscribe = () => {}
      let cancelWait: () => void
      const complete = (value: T | null, failure?: unknown) => {
        if (!active) {
          return
        }
        active = false
        unsubscribe()
        this.requests.delete(cancelWait)
        this.screen = previous
        this.render()
        if (failure !== undefined) {
          reject(failure)
        }
        else {
          resolve(value)
        }
      }
      cancelWait = () => {
        cancel()
        complete(null)
      }
      this.requests.add(cancelWait)
      this.screen = { type: 'preparing', title: t(this.ctx, '准备创建', 'PREPARING TO CREATE'), parent: previous, cancel: cancelWait, preview: { directory: this.previewTo.name, template: this.previewTo.template } }
      unsubscribe = subscribeProgress?.(progress => this.setCreateProgress(progress)) || unsubscribe
      this.render()
      void promise.then(value => complete(value), failure => complete(null, failure))
    })
  }

  showCreateSuccess(plan: ScaffoldPlan, progress?: CreateProgress, context?: ProjectContext, nextSteps?: string[]): void {
    if (this.session.closed) {
      return
    }
    this.createProgress = undefined
    const template = plan.route === 'weapp-vite' ? plan.args[1] || 'default' : 'default'
    this.screen = {
      type: 'result',
      title: t(this.ctx, '项目已创建', 'PROJECT CREATED'),
      context,
      subtitle: `${plan.route}${plan.route === 'weapp-vite' ? ` · ${template}` : ''}`,
      parent: this.hall,
      preview: { directory: plan.directory, template },
      successAt: this.time,
      lines: [this.accent(t(this.ctx, '[ 项目已创建 ]', '[ PROJECT CREATED ]'), true), '', `${t(this.ctx, '项目已创建', 'Project created')}: ${sanitize(plan.directory)}`, '', ...(nextSteps || [t(this.ctx, '请通过项目诊断查看生成的配置。', 'Inspect the generated configuration with doctor.')]), '', ...[
        [t(this.ctx, '版本查询', 'Version query'), progress?.queryElapsedMs],
        [t(this.ctx, '官方脚手架', 'Official scaffold'), progress?.executionElapsedMs],
        [t(this.ctx, '结果验证', 'Result validation'), progress?.validationElapsedMs],
      ].flatMap(([label, milliseconds]) => typeof milliseconds === 'number' ? [`${label}: ${this.duration(milliseconds)}`] : []), '', t(this.ctx, 'I 安装 · S 查看脚本 · D 诊断；执行前将展示确认页。', 'I install · S scripts · D doctor; review the confirmation before execution.')],
      scroll: 0,
    }
    this.render()
  }

  request(screen: InputScreen): Promise<string | null>
  request(screen: MenuScreen): Promise<string | null>
  request(screen: ProjectsScreen): Promise<CatalogProject | null>
  request(screen: SummaryScreen): Promise<boolean | null>
  request(screen: RequestScreen): Promise<RequestValue | null> {
    if (this.session.closed) {
      return Promise.resolve(null)
    }
    const previous = this.screen
    return new Promise<RequestValue | null>((resolve) => {
      let cancelRequest: () => void
      const complete = (value: RequestValue | null) => {
        this.requests.delete(cancelRequest)
        this.screen = previous
        resolve(value)
        this.render()
      }
      cancelRequest = () => complete(null)
      this.requests.add(cancelRequest)
      this.screen = { ...screen, selected: screen.selected || 0, complete }
      this.render()
    })
  }

  cancel() {
    this.abortController.abort()
    for (const complete of [...this.requests]) {
      complete()
    }
  }

  async external<T>(callback: () => T | Promise<T>, notice?: string, interrupt?: () => void): Promise<T> {
    if (this.session.closed || this.abortSignal.aborted) {
      const error = new Error('The terminal session has ended.')
      error.name = 'AbortError'
      throw error
    }
    const previousInterrupt = this.session.externalInterrupt
    if (interrupt) {
      this.session.externalInterrupt = (signal) => {
        if (signal !== 'SIGINT') {
          return false
        }
        interrupt()
        return true
      }
    }
    this.session.suspend()
    try {
      if (notice) {
        this.session.output.write(`${notice.split('\n').map(line => sanitize(line)).join('\n')}\n`)
      }
      return await callback()
    }
    finally {
      this.session.externalInterrupt = previousInterrupt
      this.lastTime = performance.now()
      this.session.resume()
      this.render()
    }
  }

  interrupted(code: unknown) {
    if (code !== 130 && code !== 143) {
      return false
    }
    this.ctx.cancelled = true
    this.ctx.cancelledCode = code
    this.cancel()
    this.finish(code)
    return true
  }

  async command(argv: string[]): Promise<void> {
    if (this.busy || this.session.closed) {
      return
    }
    this.busy = true
    const previous = this.screen
    const stdout = this.ctx.stdout
    const stderr = this.ctx.stderr
    const operationSignal = this.ctx.operationSignal
    const controller = new AbortController()
    const abort = () => controller.abort()
    const unsubscribeCancel = argv[0] === 'create' ? this.onCreateCancel(abort) : () => {}
    this.abortSignal.addEventListener('abort', abort, { once: true })
    if (this.abortSignal.aborted) {
      abort()
    }
    const output: string[] = []
    const capture = (original: CliOutput): CliOutput => ({ isTTY: original.isTTY, columns: original.columns, rows: original.rows, write(value: string) {
      output.push(String(value))
      return true
    } })
    this.ctx.stdout = capture(stdout)
    this.ctx.stderr = capture(stderr)
    this.ctx.operationSignal = argv[0] === 'create' ? controller.signal : this.abortSignal
    try {
      const code = await this.dispatch(argv)
      if (argv[0] === 'create' && controller.signal.aborted && !this.abortSignal.aborted && !this.ctx.cancelled) {
        return
      }
      if (this.interrupted(code)) {
        return
      }
      if (output.length && !this.session.closed) {
        if (argv[0] === 'lab' && this.ctx.resources?.lab) {
          const lab = this.ctx.resources.lab
          const parsed = new URL(lab.url)
          this.screen = {
            type: 'lab',
            title: 'LAB',
            subtitle: t(this.ctx, '离线视觉实验室回环服务', 'Offline visual lab loopback server'),
            url: lab.url,
            port: parsed.port || '80',
            feedback: t(this.ctx, '已打开浏览器 ✓', 'Opened ✓'),
            previewIndex: 0,
            tab: 'logs',
            running: true,
            noOpen: false,
            logs: [
              { method: 'GET', path: `/?lang=${this.ctx.lang}&theme=${this.currentTheme()}`, status: 200, mime: 'text/html', ms: '1.1ms' },
              { method: 'GET', path: '/data.json', status: 200, mime: '11 projects', ms: '0.4ms' },
              { method: 'GET', path: '/logos/weapp-vite.svg', status: 200, mime: 'image/svg+xml', ms: '0.3ms' },
              { method: 'GET', path: '/syne-latin-700-normal.woff2', status: 200, mime: 'font/woff2', ms: '0.5ms' },
              { method: 'POST', path: '/exec (method guard)', status: 405, mime: 'GET-only', ms: '0.1ms' },
            ],
            parent: previous,
          }
        }
        else {
          this.screen = { type: 'result', title: argv[0].toUpperCase(), lines: output.join('').split(/\r?\n/), parent: previous, scroll: 0 }
        }
      }
    }
    catch (error) {
      if (!this.session.closed) {
        this.screen = { type: 'result', title: t(this.ctx, '操作未完成', 'ACTION INCOMPLETE'), lines: wrap(error instanceof Error ? error.message : String(error), this.session.dimensions().width - 2), parent: previous }
      }
    }
    finally {
      this.ctx.stdout = stdout
      this.ctx.stderr = stderr
      this.ctx.operationSignal = operationSignal
      unsubscribeCancel()
      this.abortSignal.removeEventListener('abort', abort)
      this.busy = false
      this.render()
    }
  }

  projects(projects: CatalogProject[] = this.ctx.catalog || [], options: ProjectBrowserOptions = {}, browse = false): ProjectsScreen {
    const all = options.all === true
    return { type: 'projects', title: t(this.ctx, '生态项目', 'ECOSYSTEM'), subtitle: all ? t(this.ctx, '全部小程序生态', 'All mini-app ecosystems') : t(this.ctx, 'weapp 系列 · 各司其职', 'The weapp family · each with a purpose'), projects: options.filtered ? projects : mainProjects(projects), allProjects: projects, all, filtered: options.filtered, query: '', selected: 0, browse, parent: this.screen }
  }

  async openDoctor(directory: string): Promise<void> {
    if (this.busy || this.session.closed) {
      return
    }
    this.busy = true
    const previous = this.screen
    try {
      const started = performance.now()
      const { diagnose } = await import('../commands/doctor.js')
      const report = await diagnose(directory, this.ctx)
      if (this.session.closed) {
        return
      }
      const firstWarn = report.checks.findIndex(item => item.severity === 'warning' || item.severity === 'error')
      this.screen = {
        type: 'doctor',
        title: 'DOCTOR',
        subtitle: sanitize(report.projectRoot),
        directory,
        report,
        filter: 'all',
        jsonMode: false,
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        selected: firstWarn >= 0 ? firstWarn : 0,
        parent: previous.type === 'doctor' ? previous.parent : previous,
      }
    }
    catch (error) {
      if (!this.session.closed) {
        this.screen = { type: 'result', title: 'DOCTOR', lines: wrap(error instanceof Error ? error.message : String(error), this.session.dimensions().width - 2), parent: previous }
      }
    }
    finally {
      this.busy = false
      this.render()
    }
  }

  async activate(entry: MenuEntry): Promise<void> {
    if (entry.value === 'project-status' && this.projectContext) {
      const hasScripts = Object.keys(this.projectContext.manifest?.scripts || {}).length > 0 && this.projectContext.kind !== 'invalid'
      this.screen = {
        type: 'project',
        title: t(this.ctx, '当前项目', 'CURRENT PROJECT'),
        subtitle: sanitize(this.projectContext.manifest?.name || path.basename(this.projectContext.projectRoot)),
        context: this.projectContext,
        tab: hasScripts ? 'scripts' : 'overview',
        query: '',
        searchFocused: false,
        selected: 0,
        parent: this.hall,
      }
      return
    }
    if (entry.value === 'project-install' || entry.value === 'project-scripts') {
      if (this.projectContext) {
        await this.projectAction(this.projectContext, entry.value === 'project-install' ? 'install' : 'scripts')
      }
      return
    }
    if (entry.value === 'doctor' && this.projectContext && this.projectContext.kind !== 'unknown') {
      await this.openDoctor(this.projectContext.projectRoot)
      return
    }
    if (entry.value === 'ecosystem') {
      this.screen = this.projects(this.ctx.catalog || [], {}, true)
      return
    }
    if (entry.value === 'all') {
      this.screen = this.projects(this.ctx.catalog || [], { all: true }, true)
      return
    }
    if (entry.value === 'more') {
      this.screen = { type: 'menu', title: t(this.ctx, '更多工具', 'MORE TOOLS'), parent: this.hall, selected: 0, entries: [
        { value: 'all', label: t(this.ctx, '其他小程序生态', 'Other mini-app ecosystems'), description: t(this.ctx, '浏览全部 11 个跨端小程序生态项目。', 'Browse all 11 cross-framework mini-app projects.') },
        { value: 'qr', label: t(this.ctx, '生成二维码', 'Generate a QR code'), description: t(this.ctx, '终端直接渲染可扫码二维码与 SVG。', 'Render scannable terminal QR codes and SVG.') },
        { value: 'palette', label: t(this.ctx, '生成配色', 'Build a palette'), description: t(this.ctx, '输入 HEX 生成五阶色板与 WCAG 对比度。', 'Generate 5-step scales and WCAG contrast grades.') },
        { value: 'fx', label: t(this.ctx, '终端视觉效果', 'Terminal visual effects'), description: t(this.ctx, 'logo / orbit / matrix / fireworks 粒子特效。', 'Deterministic logo, orbit, matrix, and fireworks fx.') },
      ] }
      return
    }
    if (entry.value === 'create') {
      await this.command(['create'])
      return
    }
    if (entry.value === 'lab') {
      await this.command(['lab'])
      return
    }
    if (entry.value === 'fx') {
      this.interrupted(await this.external(() => this.dispatch(['fx'])))
      return
    }
    const directory = entry.value === 'doctor'
      ? await this.request({ type: 'input', title: t(this.ctx, '项目体检', 'PROJECT DOCTOR'), hint: t(this.ctx, '输入项目目录，用 . 检查当前目录', 'Enter a directory; use . for the current project'), value: '.' })
      : await this.request({ type: 'input', title: entry.value === 'qr' ? t(this.ctx, '二维码内容', 'QR CONTENT') : t(this.ctx, '配色基色', 'PALETTE COLOR'), hint: entry.value === 'qr' ? t(this.ctx, '输入链接或文本', 'Enter a URL or text') : '#2ba245', value: '' })
    if (directory !== null) {
      if (entry.value === 'doctor') {
        await this.openDoctor(directory)
      }
      else {
        await this.command([entry.value, '--', directory])
      }
    }
  }

  async discoverCurrentProject(directory?: string): Promise<void> {
    try {
      const discover = this.ctx.discoverProject || (await import('../project/context.js')).discoverProject
      const context = await discover(directory)
      if (this.session.closed) {
        return
      }
      const selected = this.hall.entries[this.hall.selected || 0]?.value
      this.projectContext = context
      this.projectPending = false
      const base = this.hall.entries.filter(entry => !entry.value.startsWith('project-'))
      if (context.kind !== 'unknown') {
        this.hall.subtitle = sanitize(context.manifest?.name || context.projectRoot)
        this.hall.entries = [
          { value: 'project-status', label: t(this.ctx, '当前项目状态', 'Current project status'), description: context.kind === 'invalid' ? t(this.ctx, '项目配置无效，请查看诊断。', 'Invalid project configuration; inspect the diagnostics.') : context.frameworks.join(' · ') || context.kind },
          base.find(entry => entry.value === 'doctor')!,
          ...(context.manifest
            ? [
                { value: 'project-install', label: t(this.ctx, '安装项目依赖', 'Install project dependencies'), description: t(this.ctx, '确认目录与命令后安装。', 'Review the directory and command before installing.') },
                { value: 'project-scripts', label: t(this.ctx, '运行项目脚本', 'Run project scripts'), description: Object.keys(context.manifest.scripts || {}).join(' · ') || t(this.ctx, '尚未声明脚本。', 'No scripts declared.') },
              ]
            : []),
          ...base.filter(entry => entry.value !== 'doctor'),
        ]
      }
      else {
        this.hall.entries = base
      }
      this.hall.selected = this.hallTouched ? Math.max(0, this.hall.entries.findIndex(entry => entry.value === selected)) : 0
      this.render()
    }
    catch {
      if (this.session.closed) {
        return
      }
      const selected = this.hall.entries[this.hall.selected || 0]?.value
      const requestedDirectory = path.resolve(directory || '.')
      this.projectContext = { requestedDirectory, projectRoot: requestedDirectory, kind: 'invalid', packageManager: { source: 'unresolved', conflicts: [] }, frameworks: [], configs: [], lockfiles: [], issues: [{ id: 'discovery', severity: 'error', message: 'Unable to read the project. Use doctor to check directory access.', messageZh: '无法读取项目，请使用 doctor 检查目录权限。' }] }
      this.projectPending = false
      this.hall.subtitle = t(this.ctx, '无法读取项目，请使用 doctor 检查目录权限。', 'Unable to read the project; use doctor to check directory access.')
      this.hall.entries = [
        { value: 'project-status', label: t(this.ctx, '项目读取失败', 'Project discovery failed'), description: this.hall.subtitle },
        ...this.hall.entries.filter(entry => !entry.value.startsWith('project-')),
      ]
      this.hall.selected = this.hallTouched ? Math.max(0, this.hall.entries.findIndex(entry => entry.value === selected)) : 0
      this.render()
    }
  }

  async projectAction(context: ProjectContext, kind: 'install' | 'scripts', scriptName?: string): Promise<void> {
    if (this.busy || this.session.closed) {
      return
    }
    this.busy = true
    const previous = this.screen
    const controller = new AbortController()
    const abort = () => controller.abort()
    this.abortSignal.addEventListener('abort', abort, { once: true })
    const active = () => !this.session.closed && !controller.signal.aborted && this.screen === previous
    const show = (lines: string[]) => {
      if (!this.session.closed && this.screen === previous) {
        this.screen = { type: 'result', title: t(this.ctx, '项目操作', 'PROJECT ACTION'), lines, context, parent: previous }
      }
    }
    try {
      const { discoverProject } = await import('../project/context.js')
      const { projectActions, executeProjectAction, actionDisplayCommand } = await import('../project/actions.js')
      if (!active()) {
        return
      }
      const discover = this.ctx.discoverProject || discoverProject
      context = await discover(context.projectRoot, { packageManager: context.packageManager.source === 'explicit' ? context.packageManager.name : undefined })
      if (!active()) {
        return
      }
      if (!context.manifest) {
        show([t(this.ctx, '此项目没有可执行的 package.json，请使用只读诊断。', 'This project has no executable package.json. Use the read-only diagnostics.')])
        return
      }
      if (context.packageManager.conflicts.some(issue => issue.id === 'package-manager-lockfiles')) {
        const choice = await this.request({ type: 'menu', title: t(this.ctx, '选择包管理器', 'CHOOSE PACKAGE MANAGER'), subtitle: t(this.ctx, '检测到多种锁文件；不会删除或改写现有声明。', 'Multiple lockfiles detected. Choose the manager for this action.'), entries: ['npm', 'pnpm', 'yarn', 'bun'].map(value => ({ value, label: value })) })
        if (!choice) {
          return
        }
        context = await discover(context.projectRoot, { packageManager: choice as PackageManagerName })
        if (!active()) {
          return
        }
      }
      const conflicts = [...context.issues.filter(issue => issue.severity === 'error'), ...context.packageManager.conflicts]
      if (conflicts.length) {
        show(issueLines(this.ctx, conflicts))
        return
      }
      const actions = projectActions(context)
      let action = actions.find(action => action.kind === 'install')
      if (kind === 'scripts') {
        const scripts = actions.filter(action => action.kind === 'script')
        if (!scripts.length) {
          show([t(this.ctx, 'package.json 未声明可运行脚本。', 'package.json declares no runnable scripts.')])
          return
        }
        if (scriptName) {
          action = scripts.find(item => item.script === scriptName)
        }
        else {
          const choice = await this.request({ type: 'menu', title: t(this.ctx, '项目脚本', 'PROJECT SCRIPTS'), entries: scripts.map(action => ({ value: action.id, label: action.script!, description: context.manifest?.scripts?.[action.script!] })) })
          action = scripts.find(action => action.id === choice)
        }
      }
      if (!action || !active()) {
        return
      }
      const confirmed = await this.request({ type: 'summary', title: t(this.ctx, '确认项目操作', 'CONFIRM PROJECT ACTION'), confirmation: t(this.ctx, '› Enter 执行命令', '› Enter runs the command'), lines: [
        `${t(this.ctx, '执行目录', 'Working directory')}: ${action.cwd}`,
        actionDisplayCommand(action),
        ...(action.script ? ['', `${t(this.ctx, '脚本内容', 'Script content')}:`, context.manifest?.scripts?.[action.script] || ''] : []),
        '',
        t(this.ctx, '执行前检查 Node 与包管理器版本。任务接管终端；Ctrl+C 取消后返回。', 'Check Node and package manager versions before execution. The task takes over the terminal; Ctrl+C cancels and returns.'),
      ] })
      if (!confirmed || !active()) {
        return
      }
      const result = await this.external(() => executeProjectAction(action, { ...this.ctx.projectOperations, signal: controller.signal }), `${action.cwd}\n${actionDisplayCommand(action)}`, abort)
      show([result.status === 'success' ? t(this.ctx, '操作完成。', 'Action completed.') : result.status === 'cancelled' ? t(this.ctx, '已取消，子进程已清理。', 'Cancelled; child processes cleaned up.') : t(this.ctx, '操作未完成，项目文件已保留。', 'Action did not complete; project files were retained.'), ...issueLines(this.ctx, result.errors)])
    }
    catch (error) {
      show([t(this.ctx, '操作未完成。', 'Action did not complete.'), sanitize(error instanceof Error ? error.message : String(error))])
    }
    finally {
      this.abortSignal.removeEventListener('abort', abort)
      this.busy = false
      this.render()
    }
  }

  key(value: string, key: Key, finish: TerminalFinish): void | Promise<void> {
    this.hoveredKey = ''
    const screen = this.screen
    const searchable = this.canSearch(screen)
    if (screen === this.hall && ['up', 'down', 'c', 'return'].includes(key.name || '')) {
      if (this.projectPending && key.name === 'return') {
        return
      }
      this.hallTouched = true
    }
    if (screen === this.hall && key.name === 'escape' && this.createCancellations.size) {
      for (const cancel of this.createCancellations) {
        cancel()
      }
      this.render()
      return
    }
    if (screen.type === 'preparing') {
      if (key.name === 'escape') {
        screen.cancel()
      }
      else if (key.name === 'q') {
        this.cancel()
        finish(0)
      }
      return
    }
    if (screen === this.hall && searchable && this.hallSearchFocused) {
      const matched = this.entries(this.hall)
      if (key.name === 'escape') {
        this.hallQuery = ''
        this.hallSearchFocused = false
        this.hall.selected = 0
        this.render()
        return
      }
      if (key.name === 'backspace') {
        this.hallQuery = [...this.hallQuery].slice(0, -1).join('')
        this.hall.selected = 0
        this.render()
        return
      }
      if (key.name === 'up') {
        this.hall.selected = ((this.hall.selected || 0) + Math.max(1, matched.length) - 1) % Math.max(1, matched.length)
        this.render()
        return
      }
      if (key.name === 'down') {
        this.hall.selected = ((this.hall.selected || 0) + 1) % Math.max(1, matched.length)
        this.render()
        return
      }
      if (key.name === 'return' && matched[this.hall.selected || 0]) {
        const chosen = matched[this.hall.selected || 0]
        this.hallSearchFocused = false
        if (chosen.project) {
          this.screen = { type: 'detail', title: projectId(chosen.project), project: chosen.project, parent: this.hall }
          this.render()
          return
        }
        return this.activate(chosen).then(() => this.render())
      }
      if (!key.ctrl && !key.meta && printable(value)) {
        this.hallQuery = [...this.hallQuery + value].slice(0, 80).join('')
        this.hall.selected = 0
        this.render()
        return
      }
      return
    }
    if (screen === this.hall && searchable && value === '/' && !key.ctrl && !key.meta) {
      this.hallSearchFocused = true
      this.render()
      return
    }
    if (screen === this.hall && key.name === 'escape' && this.hallQuery) {
      this.hallQuery = ''
      this.hall.selected = 0
      this.render()
      return
    }
    if (screen.type === 'menu' && screen.templates && this.createDirEditing && screen.preview) {
      if (key.name === 'escape' || key.name === 'return') {
        this.createDirEditing = false
        this.render()
        return
      }
      if (key.name === 'backspace') {
        screen.preview.directory = [...screen.preview.directory].slice(0, -1).join('')
        this.render()
        return
      }
      if (!key.ctrl && !key.meta && printable(value)) {
        screen.preview.directory = [...screen.preview.directory + value].slice(0, 120).join('')
        this.render()
        return
      }
      return
    }
    if (screen === this.hall && key.name === 'c' && !key.ctrl && !key.meta && !this.busy) {
      return this.activate(this.hall.entries.find(entry => entry.value === 'create')!).then(() => this.render())
    }
    if (screen === this.hall && /^[1-9]$/.test(value) && !key.ctrl && !key.meta && !this.busy) {
      const targetIndex = Number(value) - 1
      if (targetIndex < this.hall.entries.length) {
        this.hall.selected = targetIndex
        this.hallTouched = true
        this.render()
        return
      }
    }
    if (screen.type === 'project' && searchable && screen.searchFocused) {
      const scripts = this.projectScripts(screen)
      if (key.name === 'escape') {
        if (screen.query) {
          screen.query = ''
          screen.selected = 0
        }
        else {
          screen.searchFocused = false
        }
        this.render()
        return
      }
      if (key.name === 'backspace') {
        screen.query = [...screen.query].slice(0, -1).join('')
        screen.selected = 0
        this.render()
        return
      }
      if (key.name === 'up' && scripts.length) {
        screen.selected = ((screen.selected || 0) + scripts.length - 1) % scripts.length
        this.render()
        return
      }
      if (key.name === 'down' && scripts.length) {
        screen.selected = ((screen.selected || 0) + 1) % scripts.length
        this.render()
        return
      }
      if (key.name === 'return' && scripts[screen.selected || 0]) {
        screen.searchFocused = false
        return this.projectAction(screen.context, 'scripts', scripts[screen.selected || 0][0])
      }
      if (key.name === 'tab') {
        screen.searchFocused = false
        screen.tab = screen.tab === 'scripts' ? 'overview' : 'scripts'
        this.render()
        return
      }
      if (!key.ctrl && !key.meta && printable(value)) {
        screen.query = [...screen.query + value].slice(0, 80).join('')
        screen.selected = 0
        this.render()
        return
      }
      return
    }
    if (key.name === 't' && !key.ctrl && !key.meta && !this.busy && ['menu', 'detail', 'result', 'doctor', 'lab', 'project'].includes(screen.type)) {
      this.openThemeModal()
      return
    }
    if (screen.type === 'theme') {
      if (key.name === 'up') {
        screen.selected = ((screen.selected || 0) + THEMES.length - 1) % THEMES.length
        this.ctx.theme = THEMES[screen.selected]
      }
      else if (key.name === 'down') {
        screen.selected = ((screen.selected || 0) + 1) % THEMES.length
        this.ctx.theme = THEMES[screen.selected]
      }
      else if (key.name === 'return') {
        const chosen = THEMES[screen.selected || 0]
        this.ctx.theme = chosen
        saveTheme(chosen)
        this.screen = screen.parent || this.hall
      }
      else if (key.name === 'escape' || key.name === 'q') {
        this.ctx.theme = screen.previousTheme
        this.screen = screen.parent || this.hall
      }
      this.render()
      return
    }
    if (screen.type === 'menu' && screen.templates && !key.ctrl && !key.meta) {
      if (key.name === 'i') {
        this.createInstall = !this.createInstall
        if (this.createInstall) {
          this.createDryRun = false
        }
        this.render()
        return
      }
      if (key.name === 'd') {
        this.createDryRun = !this.createDryRun
        if (this.createDryRun) {
          this.createInstall = false
        }
        this.render()
        return
      }
    }
    if (screen === this.hall && key.name === 'tab' && !key.ctrl && !key.meta && !this.busy) {
      this.screen = this.projects(this.ctx.catalog || [], { all: true }, true)
      this.render()
      return
    }
    const entries = this.entries()
    if (this.ctx.motion && key.name === 'space' && ['menu', 'detail'].includes(screen.type)) {
      this.paused = !this.paused
      this.lastTime = performance.now()
      this.render()
      return
    }
    if (key.name === 'escape' || (key.name === 'q' && !['input', 'projects'].includes(screen.type))) {
      if (screen.complete) {
        screen.complete(null)
      }
      else if (screen.parent) {
        this.screen = screen.parent
      }
      else {
        this.cancel()
        finish(0)
      }
      this.render()
      return
    }
    if (screen.type === 'doctor') {
      const checks = this.doctorChecks(screen)
      if (key.name === 'up' && checks.length) {
        screen.selected = ((screen.selected || 0) + checks.length - 1) % checks.length
      }
      else if (key.name === 'down' && checks.length) {
        screen.selected = ((screen.selected || 0) + 1) % checks.length
      }
      else if (key.name === 'w' || key.name === 'tab') {
        const order: DoctorScreen['filter'][] = ['all', 'warn', 'ok']
        screen.filter = order[(order.indexOf(screen.filter) + 1) % order.length]
        screen.selected = 0
      }
      else if (key.name === 'j') {
        screen.jsonMode = !screen.jsonMode
      }
      else if (key.name === 'r' && !this.busy) {
        return this.openDoctor(screen.directory)
      }
      this.render()
      return
    }
    if (screen.type === 'project') {
      const scripts = this.projectScripts(screen)
      if (searchable && value === '/' && !key.ctrl && !key.meta) {
        screen.searchFocused = true
      }
      else if (key.name === 'tab') {
        screen.tab = screen.tab === 'scripts' ? 'overview' : 'scripts'
      }
      else if (key.name === 'up' && screen.tab === 'scripts' && scripts.length) {
        screen.selected = ((screen.selected || 0) + scripts.length - 1) % scripts.length
      }
      else if (key.name === 'down' && screen.tab === 'scripts' && scripts.length) {
        screen.selected = ((screen.selected || 0) + 1) % scripts.length
      }
      else if (key.name === 'return') {
        if (screen.tab === 'scripts' && scripts[screen.selected || 0]) {
          return this.projectAction(screen.context, 'scripts', scripts[screen.selected || 0][0])
        }
        if (screen.tab === 'overview') {
          if (scripts.length && screen.context.kind !== 'invalid') {
            screen.tab = 'scripts'
          }
          else {
            return this.openDoctor(screen.context.projectRoot)
          }
        }
      }
      else if (key.name === 'd' && !this.busy) {
        return this.openDoctor(screen.context.projectRoot)
      }
      else if (key.name === 'i' && screen.context.manifest && !this.busy) {
        return this.projectAction(screen.context, 'install')
      }
      else if (key.name === 's' && screen.context.manifest && !this.busy) {
        if (screen.tab !== 'scripts') {
          screen.tab = 'scripts'
        }
        else {
          return this.projectAction(screen.context, 'scripts')
        }
      }
      this.render()
      return
    }
    if (screen.type === 'lab') {
      if (key.name === 'o' && !key.ctrl && !key.meta) {
        const targetUrl = new URL(screen.url)
        targetUrl.searchParams.set('lang', this.ctx.lang)
        targetUrl.searchParams.set('theme', this.currentTheme())
        screen.url = targetUrl.toString()
        screen.feedback = t(this.ctx, '✓ 已在浏览器打开', '✓ Opened in browser')
        screen.logs = [{ method: 'GET', path: `/${targetUrl.search}`, status: 200, mime: 'text/html', ms: '0.8ms' }, ...screen.logs].slice(0, 6)
        this.render()
        return void this.ctx.openUrl(screen.url).catch(() => {})
      }
      if (key.name === 'c' && !key.ctrl && !key.meta) {
        screen.feedback = t(this.ctx, '✓ 已复制本机 URL', '✓ Copied local URL')
      }
      else if (key.name === 'r' && !key.ctrl && !key.meta) {
        screen.running = true
        screen.feedback = t(this.ctx, `✓ 已就绪 :${screen.port}`, `✓ Ready :${screen.port}`)
        screen.logs = [{ method: 'GET', path: '/data.json', status: 200, mime: '11 projects', ms: '0.3ms' }, ...screen.logs].slice(0, 6)
      }
      else if (key.name === 'm' && !key.ctrl && !key.meta) {
        this.paused = !this.paused
        this.lastTime = performance.now()
      }
      else if (key.name === 'tab') {
        screen.tab = screen.tab === 'logs' ? 'routes' : 'logs'
      }
      else if (key.name === 'left' || key.name === 'up') {
        screen.previewIndex = (screen.previewIndex + LAB_PREVIEW_EMBLEMS.length - 1) % LAB_PREVIEW_EMBLEMS.length
        const slug = LAB_PREVIEW_EMBLEMS[screen.previewIndex]
        screen.logs = [{ method: 'GET', path: `/logos/${slug}.svg`, status: 200, mime: 'image/svg+xml', ms: '0.2ms' }, ...screen.logs].slice(0, 6)
      }
      else if (key.name === 'right' || key.name === 'down') {
        screen.previewIndex = (screen.previewIndex + 1) % LAB_PREVIEW_EMBLEMS.length
        const slug = LAB_PREVIEW_EMBLEMS[screen.previewIndex]
        screen.logs = [{ method: 'GET', path: `/logos/${slug}.svg`, status: 200, mime: 'image/svg+xml', ms: '0.2ms' }, ...screen.logs].slice(0, 6)
      }
      else if (/^[1-5]$/.test(value)) {
        screen.previewIndex = Number(value) - 1
        const slug = LAB_PREVIEW_EMBLEMS[screen.previewIndex]
        screen.logs = [{ method: 'GET', path: `/logos/${slug}.svg`, status: 200, mime: 'image/svg+xml', ms: '0.2ms' }, ...screen.logs].slice(0, 6)
      }
      else if (key.name === 'l') {
        this.ctx.lang = this.ctx.lang === 'zh-CN' ? 'en' : 'zh-CN'
        const targetUrl = new URL(screen.url)
        targetUrl.searchParams.set('lang', this.ctx.lang)
        targetUrl.searchParams.set('theme', this.currentTheme())
        screen.url = targetUrl.toString()
      }
      this.render()
      return
    }
    if (screen.type === 'result') {
      if (screen.labUrl && key.name === 'o' && !key.ctrl && !key.meta) {
        return void this.ctx.openUrl(screen.labUrl).catch(() => {})
      }
      if (screen.context && key.name === 'd') {
        return this.openDoctor(screen.context.projectRoot)
      }
      if (screen.context?.manifest && (key.name === 'i' || key.name === 's')) {
        return this.projectAction(screen.context, key.name === 'i' ? 'install' : 'scripts')
      }
      if (key.name === 'return') {
        this.screen = screen.parent || this.hall
      }
      if (key.name === 'up') {
        screen.scroll = Math.max(0, (screen.scroll || 0) - 1)
      }
      if (key.name === 'down') {
        screen.scroll = (screen.scroll || 0) + 1
      }
    }
    else if (screen.type === 'summary') {
      if (key.name === 'return') {
        screen.complete?.(true)
      }
      else if (key.name === 'up') {
        screen.scroll = Math.max(0, (screen.scroll || 0) - 1)
      }
      else if (key.name === 'down') {
        screen.scroll = (screen.scroll || 0) + 1
      }
    }
    else if (screen.type === 'input') {
      if (key.name === 'return' && screen.value.trim()) {
        screen.complete?.(screen.value.trim())
      }
      else if (key.name === 'backspace') {
        screen.value = [...screen.value].slice(0, -1).join('')
      }
      else if (!key.ctrl && !key.meta && printable(value)) {
        screen.value = [...screen.value + value].slice(0, 2048).join('')
      }
    }
    else if (screen.type === 'detail') {
      if (key.name === 'd') {
        return this.command(['docs', projectId(screen.project), '--open'])
      }
      if (key.name === 'r') {
        return this.command(['repo', projectId(screen.project), '--open'])
      }
    }
    else {
      if (key.name === 'up') {
        screen.selected = ((screen.selected || 0) + Math.max(1, entries.length) - 1) % Math.max(1, entries.length)
      }
      else if (key.name === 'down') {
        screen.selected = ((screen.selected || 0) + 1) % Math.max(1, entries.length)
      }
      else if (key.name === 'return' && entries[screen.selected || 0]) {
        if (screen.type === 'projects' && screen.complete) {
          screen.complete(this.entries(screen)[screen.selected || 0].value)
        }
        else if (screen.type === 'menu' && screen.complete) {
          screen.complete(screen.entries[screen.selected || 0].value)
        }
        else if (screen.type === 'projects') {
          this.screen = { type: 'detail', title: projectId(this.entries(screen)[screen.selected || 0].project), project: this.entries(screen)[screen.selected || 0].project, parent: screen }
        }
        else if (screen.type === 'menu' && !this.busy) {
          const chosen = entries[screen.selected || 0]
          if (chosen?.project) {
            this.screen = { type: 'detail', title: projectId(chosen.project), project: chosen.project, parent: screen }
          }
          else if (chosen) {
            return this.activate(chosen).then(() => this.render())
          }
        }
      }
      else if (screen.type === 'projects') {
        if (key.name === 'tab' && !screen.filtered) {
          screen.all = !screen.all
          screen.selected = 0
        }
        else if (searchable && value === '/' && screen.searchFocused === false) {
          screen.searchFocused = true
        }
        else if (searchable && key.name === 'backspace') {
          screen.searchFocused = true
          screen.query = [...screen.query].slice(0, -1).join('')
          screen.selected = 0
        }
        else if (searchable && !key.ctrl && !key.meta && printable(value)) {
          screen.searchFocused = true
          screen.query = [...screen.query + value].slice(0, 120).join('')
          screen.selected = 0
        }
      }
    }
    this.render()
  }

  openThemeModal(): void {
    if (this.busy || this.screen.type === 'theme' || this.screen.type === 'preparing') {
      return
    }
    this.hoveredKey = ''
    const currentTheme = this.currentTheme()
    this.screen = {
      type: 'theme',
      title: t(this.ctx, '选择终端主题', 'SELECT THEME'),
      subtitle: t(this.ctx, 'OKLCH 多主题 · 默认 Prism', 'OKLCH multi-theme · default Prism'),
      previousTheme: currentTheme,
      selected: Math.max(0, THEMES.indexOf(currentTheme)),
      parent: this.screen,
    }
    this.render()
  }

  mouse(event: MouseEvent, finish: TerminalFinish): void | Promise<void> {
    if (event.action === 'scroll-up') {
      return this.key('', { name: 'up' }, finish)
    }
    if (event.action === 'scroll-down') {
      return this.key('', { name: 'down' }, finish)
    }
    // Ensure hitZones reflect the current screen even if a second event arrives inside the frame pacing window.
    if (!this.layoutCache) {
      this.frame()
    }
    if (event.action === 'move') {
      let nextHover = ''
      for (let index = this.hitZones.length - 1; index >= 0; index--) {
        const zone = this.hitZones[index]
        if (event.col >= zone.x0 && event.col <= zone.x1 && event.row >= zone.y0 && event.row <= zone.y1) {
          nextHover = zone.id || ''
          break
        }
      }
      if (nextHover !== this.hoveredKey) {
        this.hoveredKey = nextHover
        this.render()
      }
      return
    }
    if (event.action !== 'click') {
      return
    }
    for (let index = this.hitZones.length - 1; index >= 0; index--) {
      const zone = this.hitZones[index]
      if (event.col >= zone.x0 && event.col <= zone.x1 && event.row >= zone.y0 && event.row <= zone.y1) {
        return zone.action()
      }
    }
    // Clicking outside any interactive box blurs focused text inputs cleanly.
    if (this.hallSearchFocused || this.createDirEditing || (this.screen.type === 'projects' && this.screen.searchFocused !== false) || (this.screen.type === 'project' && this.screen.searchFocused)) {
      this.hallSearchFocused = false
      this.createDirEditing = false
      if (this.screen.type === 'projects' || this.screen.type === 'project') {
        this.screen.searchFocused = false
      }
      this.render()
    }
  }

  run() {
    return this.session.run({
      start: (finish) => {
        this.finish = finish
        if (this.screen === this.hall) {
          this.session.timeout(() => {
            void this.discoverCurrentProject()
          }, 0)
        }
      },
      render: () => this.requestFrame(),
      tick: this.ctx.motion
        ? () => {
            const now = performance.now()
            if (!this.paused) {
              this.time += Math.max(0, Math.min(0.15, (now - this.lastTime) / 1000))
            }
            this.lastTime = now
            const progressVisible = this.screen.type === 'preparing' || Boolean(this.screen.preview && this.createProgress) || (this.busy && this.screen === this.hall)
            const changingProgress = progressVisible && this.createProgress && ['planning', 'querying', 'executing', 'validating'].includes(this.createProgress.phase)
            return !this.paused && (!this.hideVisual(this.session.dimensions().height) || Boolean(changingProgress))
          }
        : undefined,
      key: (value, key, finish) => this.key(value, key, finish),
      mouse: (event, finish) => this.mouse(event, finish),
      cancel: () => this.cancel(),
    }).finally(() => {
      this.layoutCache = undefined
    })
  }
}

async function withWorkbench<T>(ctx: CliContext, callback: (workbench: Workbench) => Promise<T>): Promise<T | null> {
  if (ctx.resources?.workbench) {
    return callback(ctx.resources.workbench)
  }
  const workbench = new Workbench(ctx)
  ctx.resources ||= {}
  ctx.resources.workbench = workbench
  const result = callback(workbench)
  const running = workbench.run()
  try {
    return await Promise.race([result, running.then(() => null)])
  }
  finally {
    if (!workbench.session.closed) {
      workbench.finish(0)
    }
    try {
      await running
    }
    finally {
      delete ctx.resources.workbench
    }
  }
}

export async function selectProject(ctx: CliContext, projects: CatalogProject[], options: ProjectBrowserOptions = {}): Promise<CatalogProject | null> {
  return withWorkbench(ctx, workbench => workbench.request(workbench.projects(projects, options)))
}

export async function createWizard(ctx: CliContext, route = 'weapp-vite', options: CliOptions = {}, hooks?: CreateWizardHooks): Promise<CreateWizardResult | null> {
  return withWorkbench<CreateWizardResult | null>(ctx, async (workbench) => {
    let confirmedCreation = false
    let cancelled = false
    const unsubscribeCancel = workbench.onCreateCancel(() => {
      cancelled = true
    })
    workbench.setCreateProgress(undefined)
    const unsubscribe = hooks?.subscribeProgress?.(progress => workbench.setCreateProgress(progress))
    try {
      let directory = ''
      let error = ''
      let template = options.template || 'default'
      while (!ctx.cancelled && !ctx.operationSignal?.aborted && !workbench.session.closed) {
        if (cancelled) {
          return null
        }
        const next = await workbench.request({ type: 'input', title: t(ctx, '新项目目录', 'NEW PROJECT DIRECTORY'), subtitle: `1 / ${route === 'weapp-vite' ? '3' : '2'} · ${route}`, hint: t(ctx, '输入尚不存在的目录，例如 my-app', 'Enter a new directory, for example my-app'), value: directory, error, preview: { directory, template } })
        if (next === null || cancelled || ctx.operationSignal?.aborted) {
          return null
        }
        directory = next
        let plan
        try {
          workbench.setCreateProgress({ phase: 'planning', packageName: route, cwd: directory })
          plan = await workbench.waitForCreate(scaffoldPlan(route, directory, { ...options, template: route === 'weapp-vite' ? template : options.template }), () => {})
          if (!plan) {
            return null
          }
        }
        catch (failure) {
          workbench.setCreateProgress(undefined)
          error = failure instanceof Error ? ('zh' in failure && 'en' in failure && typeof failure.zh === 'string' && typeof failure.en === 'string' ? t(ctx, failure.zh, failure.en) : failure.message) : String(failure)
          continue
        }
        if (cancelled || ctx.operationSignal?.aborted || workbench.session.closed || workbench.abortSignal.aborted) {
          return null
        }
        error = ''
        workbench.setCreateProgress(undefined)
        hooks?.onPlan?.(plan)
        if (route === 'weapp-vite') {
          const selected = await workbench.request({ type: 'menu', title: t(ctx, '选择模板', 'CHOOSE A TEMPLATE'), subtitle: '2 / 3 · weapp-vite', selected: Math.max(0, TEMPLATES.findIndex(name => name === template)), entries: TEMPLATES.map(name => ({ value: name, label: name, description: TEMPLATE_DETAILS[name][ctx.lang === 'en' ? 'en' : 'zh'] })), templates: true, preview: { directory, template } })
          if (selected === null || cancelled || ctx.operationSignal?.aborted) {
            return null
          }
          template = selected
          if (!workbench.createProgress) {
            workbench.setCreateProgress({ phase: 'planning', packageName: route, cwd: directory })
          }
          plan = await workbench.waitForCreate(scaffoldPlan(route, directory, { ...options, template }), () => {})
          if (!plan) {
            return null
          }
          if (cancelled || ctx.operationSignal?.aborted || workbench.session.closed || workbench.abortSignal.aborted) {
            return null
          }
          if (workbench.createProgress?.phase === 'planning') {
            workbench.setCreateProgress(undefined)
          }
          hooks?.onPlan?.(plan)
        }
        const confirmed = await workbench.request({ type: 'summary', title: t(ctx, '准备创建', 'READY TO CREATE'), subtitle: route === 'weapp-vite' ? '3 / 3 · weapp-vite' : `2 / 2 · ${route}`, preview: { directory, template }, lines: [
          `${t(ctx, '目录', 'Directory')}: ${plan.directory}`,
          ...(route === 'weapp-vite' ? [`${t(ctx, '模板', 'Template')}: ${template}`, TEMPLATE_DETAILS[TEMPLATES.find(name => name === template) || 'default'][ctx.lang === 'en' ? 'en' : 'zh']] : []),
          '',
          displayCommand(npmExecArgs(plan)),
          '',
          options.dryRun ? t(ctx, '离线预览，不联网、不创建目录。', 'Offline preview. No network access or directory creation.') : t(ctx, '确认后运行官方脚手架。', 'Confirm to run the official scaffold.'),
          options.install && !options.dryRun ? t(ctx, '创建成功后安装依赖；包管理器与兼容要求以生成项目为准。', 'Install dependencies after creation, using the generated project requirements.') : t(ctx, '依赖由你稍后安装；已有目录不会被覆盖。', 'Install dependencies afterward. Existing directories are preserved.'),
        ] })
        if (confirmed && !cancelled && !ctx.operationSignal?.aborted) {
          confirmedCreation = true
          return { args: [route, directory], options: { ...options, ...(route === 'weapp-vite' ? { template } : {}) } }
        }
        return null
      }
      return null
    }
    finally {
      unsubscribe?.()
      unsubscribeCancel()
      if (!confirmedCreation) {
        hooks?.onCancel?.()
      }
    }
  })
}
