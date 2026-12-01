import type { Language } from '../types.js'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { LOGO_SPRITES } from './logo-sprites.js'

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export const THEMES = ['prism', 'aurora', 'amber', 'paper'] as const
export type ThemeName = typeof THEMES[number]
export const DEFAULT_THEME: ThemeName = 'prism'

export interface ThemeSpec {
  readonly id: ThemeName
  readonly label: string
  readonly zhName: string
  readonly enName: string
  readonly zhDesc: string
  readonly enDesc: string
  readonly badge: string
  readonly light: boolean
  readonly bg: string
  readonly chrome: string
  readonly pane: string
  readonly paneDeep: string
  readonly accent1: string
  readonly accent2: string
  readonly accent3: string
  readonly ok: string
  readonly okBg: string
  readonly warn: string
  readonly warnBg: string
  readonly err: string
  readonly skyBg: string
  readonly accentBg: string
  readonly text: string
  readonly body: string
  readonly muted: string
  readonly border: string
  readonly borderFocus: string
  readonly pillBg: string
  readonly keyBg: string
  readonly palette: readonly [string, string, string, string]
}

export const THEME_SPECS: Readonly<Record<ThemeName, ThemeSpec>> = Object.freeze({
  prism: Object.freeze({
    id: 'prism',
    label: 'PRISM',
    zhName: 'Prism · 棱镜紫粉',
    enName: 'Prism · Soft Violet-Rose',
    zhDesc: 'omp 灵魂暗夜蓝紫 + 低刺激柔光棱镜',
    enDesc: 'Default deep obsidian slate with soft prism accents',
    badge: 'DEFAULT',
    light: false,
    bg: '#080b13',
    chrome: '#0c101c',
    pane: '#0f1322',
    paneDeep: '#070910',
    accent1: '#ff79c6',
    accent2: '#c0a6ff',
    accent3: '#79c0ff',
    ok: '#56f092',
    okBg: '#102920',
    warn: '#ffd152',
    warnBg: '#2b2214',
    err: '#ff7b93',
    skyBg: '#12223a',
    accentBg: '#1f1a3a',
    text: '#f8fafc',
    body: '#e2e8f8',
    muted: '#a6b3d4',
    border: '#454f7a',
    borderFocus: '#c0a6ff',
    pillBg: '#1c2340',
    keyBg: '#21294a',
    palette: ['#ff79c6', '#c0a6ff', '#79c0ff', '#56f092'] as const,
  }),
  aurora: Object.freeze({
    id: 'aurora',
    label: 'AURORA',
    zhName: 'Aurora · 翡翠极光',
    enName: 'Aurora · Ink-Jade',
    zhDesc: 'Weapp 品牌冷墨翡翠 + 冰川青绿星轨',
    enDesc: 'Weapp brand cold ink-jade and glacial teal',
    badge: 'WEAPP',
    light: false,
    bg: '#060c0b',
    chrome: '#0a1210',
    pane: '#0d1715',
    paneDeep: '#050a09',
    accent1: '#42e8a9',
    accent2: '#3ee8d2',
    accent3: '#79c0ff',
    ok: '#56f092',
    okBg: '#0f2a20',
    warn: '#ffd152',
    warnBg: '#292212',
    err: '#ff7b93',
    skyBg: '#102232',
    accentBg: '#102a26',
    text: '#f2fbf8',
    body: '#d4eae3',
    muted: '#94bdb3',
    border: '#31554f',
    borderFocus: '#42e8a9',
    pillBg: '#142c27',
    keyBg: '#19342f',
    palette: ['#42e8a9', '#3ee8d2', '#79c0ff', '#a7f3d0'] as const,
  }),
  amber: Object.freeze({
    id: 'amber',
    label: 'AMBER',
    zhName: 'Amber · 琥珀示波器',
    enName: 'Amber · Warm Oscilloscope',
    zhDesc: '深夜暖石墨低蓝光 + 示波器琥珀金',
    enDesc: 'Warm low-blue-light graphite with phosphor gold',
    badge: 'WARM',
    light: false,
    bg: '#0b0907',
    chrome: '#110e0b',
    pane: '#15110d',
    paneDeep: '#090706',
    accent1: '#ffd152',
    accent2: '#ffa657',
    accent3: '#fef08a',
    ok: '#56f092',
    okBg: '#14281a',
    warn: '#fbbf24',
    warnBg: '#2e2210',
    err: '#ff7b7b',
    skyBg: '#292214',
    accentBg: '#2c2012',
    text: '#fcf6ef',
    body: '#e8d8c8',
    muted: '#b5a28e',
    border: '#544536',
    borderFocus: '#ffd152',
    pillBg: '#2b2218',
    keyBg: '#32281c',
    palette: ['#ffd152', '#ffa657', '#fef08a', '#56f092'] as const,
  }),
  paper: Object.freeze({
    id: 'paper',
    label: 'PAPER',
    zhName: 'Paper · 矿物浅色',
    enName: 'Paper · Daylight Mineral',
    zhDesc: '日间强光护眼浅纸底 + 墨蓝紫高对比',
    enDesc: 'High-contrast daylight mineral theme',
    badge: 'LIGHT',
    light: true,
    bg: '#f2f4f8',
    chrome: '#e7ebf2',
    pane: '#fcfdfe',
    paneDeep: '#eceff5',
    accent1: '#be185d',
    accent2: '#6d28d9',
    accent3: '#2563eb',
    ok: '#047857',
    okBg: '#def4ea',
    warn: '#b45309',
    warnBg: '#faeacc',
    err: '#dc2626',
    skyBg: '#dde8fb',
    accentBg: '#e9e1fa',
    text: '#0f172a',
    body: '#27324a',
    muted: '#475569',
    border: '#aab5c8',
    borderFocus: '#6d28d9',
    pillBg: '#e4dff8',
    keyBg: '#dfe4ee',
    palette: ['#be185d', '#6d28d9', '#2563eb', '#047857'] as const,
  }),
})

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

export function getTheme(name?: ThemeName): ThemeSpec {
  return THEME_SPECS[name && isThemeName(name) ? name : DEFAULT_THEME]
}

export function themeConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const configBase = env.XDG_CONFIG_HOME?.trim()
    || path.join(env.HOME || os.homedir(), '.config')
  return path.join(configBase, 'weapp', 'theme.json')
}

export function readSavedTheme(env: NodeJS.ProcessEnv = process.env): ThemeName | undefined {
  try {
    const raw = JSON.parse(readFileSync(themeConfigPath(env), 'utf8')) as { theme?: unknown }
    return isThemeName(raw?.theme) ? raw.theme : undefined
  }
  catch {
    return undefined
  }
}

export function saveTheme(theme: ThemeName, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const file = themeConfigPath(env)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ theme }, null, 2)}\n`, 'utf8')
    return true
  }
  catch {
    return false
  }
}

export function resolveTheme(options: { flag?: unknown, env?: NodeJS.ProcessEnv, saved?: ThemeName } = {}): ThemeName {
  const env = options.env || process.env
  if (isThemeName(options.flag)) {
    return options.flag
  }
  if (isThemeName(env.WEAPP_THEME)) {
    return env.WEAPP_THEME
  }
  const saved = options.saved ?? readSavedTheme(env)
  if (saved && isThemeName(saved)) {
    return saved
  }
  return DEFAULT_THEME
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  const value = Number.parseInt(clean, 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** Detect macOS built-in Terminal.app (256-color only, no 24-bit TrueColor). */
function useAnsi256(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit' || env.WT_SESSION) {
    return false
  }
  return env.TERM_PROGRAM === 'Apple_Terminal'
}

/** Quantize RGB to the nearest xterm-256 palette index for macOS Terminal.app. */
export function rgbTo256(r: number, g: number, b: number): number {
  if (Math.abs(r - g) < 10 && Math.abs(g - b) < 10) {
    if (r < 8) {
      return 16
    }
    if (r > 248) {
      return 231
    }
    return Math.round(((r - 8) / 247) * 24) + 232
  }
  const ri = Math.round((r / 255) * 5)
  const gi = Math.round((g / 255) * 5)
  const bi = Math.round((b / 255) * 5)
  return 16 + 36 * ri + 6 * gi + bi
}

function fgSeq(r: number, g: number, b: number): string {
  return useAnsi256() ? `38;5;${rgbTo256(r, g, b)}` : `38;2;${r};${g};${b}`
}

function bgSeq(r: number, g: number, b: number): string {
  return useAnsi256() ? `48;5;${rgbTo256(r, g, b)}` : `48;2;${r};${g};${b}`
}

export function mixHex(from: string, to: string, amount: number): string {
  const a = hexToRgb(from)
  const b = hexToRgb(to)
  const t = Math.max(0, Math.min(1, amount))
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('')}`
}

/** Produce a dimmed copy of a theme for modal backdrops (matches CSS opacity: 0.38). */
export function dimTheme(theme: ThemeSpec): ThemeSpec {
  const dimFg = (hex: string) => mixHex(hex, theme.bg, 0.74)
  const dimBg = (hex: string) => mixHex(hex, theme.bg, 0.70)
  return Object.freeze({
    ...theme,
    chrome: dimBg(theme.chrome),
    pane: dimBg(theme.pane),
    paneDeep: dimBg(theme.paneDeep),
    accent1: dimFg(theme.accent1),
    accent2: dimFg(theme.accent2),
    accent3: dimFg(theme.accent3),
    ok: dimFg(theme.ok),
    okBg: dimBg(theme.okBg),
    warn: dimFg(theme.warn),
    warnBg: dimBg(theme.warnBg),
    err: dimFg(theme.err),
    skyBg: dimBg(theme.skyBg),
    accentBg: dimBg(theme.accentBg),
    text: dimFg(theme.text),
    body: dimFg(theme.body),
    muted: dimFg(theme.muted),
    border: dimFg(theme.border),
    borderFocus: dimFg(theme.borderFocus),
    pillBg: dimBg(theme.pillBg),
    keyBg: dimBg(theme.keyBg),
    palette: [dimFg(theme.palette[0]), dimFg(theme.palette[1]), dimFg(theme.palette[2]), dimFg(theme.palette[3])] as const,
  })
}

export function clipEllipsis(text: string, maxWidth: number): string {
  if (maxWidth <= 0) {
    return ''
  }
  if (stringWidth(text) <= maxWidth) {
    return text
  }
  if (maxWidth === 1) {
    return '…'
  }
  let out = ''
  let width = 0
  for (const { segment: ch } of segmenter.segment(text)) {
    const w = stringWidth(ch)
    if (width + w > maxWidth - 1) {
      break
    }
    out += ch
    width += w
  }
  return `${out.trimEnd()}…`
}

export function fg(hex: string, text: string, color: boolean, boldText = false): string {
  if (!color) {
    return text
  }
  const [r, g, b] = hexToRgb(hex)
  return `\u001B[${boldText ? '1;' : ''}${fgSeq(r, g, b)}m${text}\u001B[0m`
}

export function pill(fgHex: string, bgHex: string, text: string, color: boolean, boldText = true): string {
  if (!color) {
    return text
  }
  const [fr, fgC, fb] = hexToRgb(fgHex)
  const [br, bgC, bb] = hexToRgb(bgHex)
  return `\u001B[${boldText ? '1;' : ''}${fgSeq(fr, fgC, fb)};${bgSeq(br, bgC, bb)}m${text}\u001B[0m`
}

export function keycap(key: string, color: boolean, theme: ThemeSpec): string {
  if (!color) {
    return key
  }
  return pill(theme.text, theme.keyBg, ` ${key} `, true, true)
}

export function bgCode(hex: string): string {
  const [r, g, b] = hexToRgb(hex)
  return `\u001B[${bgSeq(r, g, b)}m`
}

export function surfaceLine(text: string, bgHex: string, width: number, color: boolean): string {
  if (!color) {
    return text
  }
  const pad = ' '.repeat(Math.max(0, width - stringWidth(text)))
  const bg = bgCode(bgHex)
  const reapplied = text.replaceAll('\u001B[0m', `\u001B[0m${bg}`)
  return `${bg}${reapplied}${pad}\u001B[0m`
}

export function paneHeader(title: string, rightLabel: string, width: number, color: boolean, theme: ThemeSpec, focused = false, bgHex?: string): string {
  const borderColor = focused ? theme.borderFocus : theme.border
  const leftText = `╭─ ${title} `
  const rightText = rightLabel ? ` ${rightLabel} ─╮` : '─╮'
  const fillCount = Math.max(1, width - stringWidth(leftText) - stringWidth(rightText))
  const bar = '─'.repeat(fillCount)
  if (!color) {
    return `${leftText}${bar}${rightText}`
  }
  const line = `${fg(borderColor, '╭─', true)} ${fg(focused ? theme.accent1 : theme.accent2, title, true, true)} ${fg(borderColor, bar, true)}${rightLabel ? ` ${fg(theme.muted, rightLabel, true)} ${fg(borderColor, '─╮', true)}` : fg(borderColor, '─╮', true)}`
  return bgHex ? surfaceLine(line, bgHex, width, true) : line
}

export function paneFooter(width: number, color: boolean, theme: ThemeSpec, focused = false, bgHex?: string): string {
  const line = fg(focused ? theme.borderFocus : theme.border, `╰${'─'.repeat(Math.max(1, width - 2))}╯`, color)
  return color && bgHex ? surfaceLine(line, bgHex, width, true) : line
}

export function paneRow(inner: string, width: number, color: boolean, theme: ThemeSpec, focused = false, innerBg?: string, transparentInner = false): string {
  const borderColor = focused ? theme.borderFocus : theme.border
  const wall = fg(borderColor, '│', color)
  const innerWidth = Math.max(0, width - 4)
  if (!color) {
    const padded = `${inner}${' '.repeat(Math.max(0, innerWidth - stringWidth(inner)))}`
    return `${wall} ${padded} ${wall}`
  }
  const bg = innerBg || theme.pane
  if (transparentInner) {
    const pad = ' '.repeat(Math.max(0, innerWidth - stringWidth(inner)))
    const leftWall = surfaceLine(`${wall} `, bg, 2, true)
    const rightWall = surfaceLine(` ${wall}`, bg, 2, true)
    const mid = `\u001B[49m${inner.replaceAll('\u001B[0m', '\u001B[0m\u001B[49m')}${pad}\u001B[0m`
    return `${leftWall}${mid}${rightWall}`
  }
  const filledInner = surfaceLine(` ${inner}${' '.repeat(Math.max(0, innerWidth - stringWidth(inner)))} `, bg, innerWidth + 2, true)
  const leftWall = surfaceLine(wall, bg, 1, true)
  const rightWall = surfaceLine(wall, bg, 1, true)
  return `${leftWall}${filledInner}${rightWall}`
}

export function cardHiBg(theme: ThemeSpec): string {
  return theme.light ? mixHex(theme.bg, theme.pillBg, 0.80) : mixHex(theme.bg, theme.pillBg, 0.50)
}

export function hoverRowBg(theme: ThemeSpec): string {
  return theme.light ? mixHex(theme.bg, theme.pillBg, 0.36) : mixHex(theme.bg, theme.pillBg, 0.24)
}

export function highlightRow(text: string, width: number, color: boolean, theme: ThemeSpec, bgHex?: string): string {
  if (!color) {
    return text
  }
  return surfaceLine(text, bgHex || cardHiBg(theme), width, true)
}

export interface SubBoxOptions {
  bg?: string
  border?: string
  leftAccent?: string
  title?: string
  outerBg?: string
}

/** Render a rounded inner card (╭──╮ / │ ... │ / ╰──╯) or an edge-flush hairline filled card with zero background overhang. */
export function subBox(rows: string[], width: number, color: boolean, theme: ThemeSpec, opts: SubBoxOptions = {}): string[] {
  const outerBg = opts.outerBg || theme.bg
  const borderColor = opts.border || theme.border

  // Filled accent card (e.g. selected /theme row or semantic callout):
  // Use edge-flush Unicode block hairlines (▔ top, ▁ bottom, ▕ right) + full-height left ▎ accent
  // painted over `bg` so the card has a crisp 1px outline, unbroken left accent bar, generous
  // vertical breathing room, and ZERO background overhang or inner dark gap on all 4 sides.
  if (opts.leftAccent && color) {
    const bg = opts.bg || cardHiBg(theme)
    const hairline = opts.border || (theme.light ? mixHex(theme.border, theme.muted, 0.22) : mixHex(theme.border, theme.muted, 0.28))
    const innerW = Math.max(1, width - 4)
    const leftBar = surfaceLine(fg(opts.leftAccent, '▎', true, true), bg, 1, true)
    const rightBar = surfaceLine(fg(hairline, '▕', true), bg, 1, true)
    const capTop = `${leftBar}${pill(hairline, bg, '▔'.repeat(Math.max(1, width - 1)), true, false)}`
    const capBot = `${leftBar}${pill(hairline, bg, '▁'.repeat(Math.max(1, width - 1)), true, false)}`
    const out = [capTop]
    for (const row of rows) {
      const pad = ' '.repeat(Math.max(0, innerW - stringWidth(row)))
      const body = surfaceLine(` ${row}${pad} `, bg, width - 2, true)
      out.push(`${leftBar}${body}${rightBar}`)
    }
    out.push(capBot)
    return out
  }

  // Line-bordered card: match border and interior background to `outerBg` so thin Unicode
  // box-drawing lines (centered at 50% of each cell) never leave inner dark gaps or outer bleed.
  const innerW = Math.max(1, width - 4)
  const bg = outerBg
  const leftBar = opts.leftAccent ? fg(opts.leftAccent, '▎', color, true) : fg(borderColor, '│', color)
  const rightBar = fg(borderColor, '│', color)
  const topLine = opts.title
    ? (() => {
        const label = ` ${opts.title} `
        const fill = Math.max(1, width - 3 - stringWidth(label))
        return color
          ? `${fg(borderColor, '╭─', true)}${fg(theme.muted, label, true)}${fg(borderColor, `${'─'.repeat(fill)}╮`, true)}`
          : `╭─${label}${'─'.repeat(fill)}╮`
      })()
    : fg(borderColor, `╭${'─'.repeat(Math.max(1, width - 2))}╮`, color)
  const botLine = fg(borderColor, `╰${'─'.repeat(Math.max(1, width - 2))}╯`, color)
  const out = [color ? surfaceLine(topLine, bg, width, true) : topLine]
  for (const row of rows) {
    const pad = ' '.repeat(Math.max(0, innerW - stringWidth(row)))
    if (!color) {
      out.push(`│ ${row}${pad} │`)
    }
    else {
      const inner = surfaceLine(` ${row}${pad} `, bg, innerW + 2, true)
      const lw = surfaceLine(leftBar, bg, 1, true)
      const rw = surfaceLine(rightBar, bg, 1, true)
      out.push(`${lw}${inner}${rw}`)
    }
  }
  out.push(color ? surfaceLine(botLine, bg, width, true) : botLine)
  return out
}

/** Render a single-row rounded-feel boxed tab or button of exact fixed width. */
export function fixedPill(text: string, width: number, fgHex: string, bgHex: string, color: boolean, boldText = false, align: 'center' | 'spread' = 'center', rightText = ''): string {
  if (width <= 0) {
    return ''
  }
  let content: string
  if (align === 'spread' && rightText) {
    const gap = Math.max(1, width - 2 - stringWidth(text) - stringWidth(rightText))
    content = ` ${text}${' '.repeat(gap)}${rightText} `
  }
  else {
    const padTotal = Math.max(0, width - stringWidth(text))
    const leftPad = Math.floor(padTotal / 2)
    const rightPad = padTotal - leftPad
    content = `${' '.repeat(leftPad)}${text}${' '.repeat(rightPad)}`
  }
  return pill(fgHex, bgHex, content, color, boldText)
}

/** Render an official 14x12 brand sprite as 6 crisp TrueColor half-block terminal rows. */
export function renderLogoSprite(slug: string, bgHex: string, color: boolean): string[] {
  const grid = LOGO_SPRITES[slug] || LOGO_SPRITES.weapp
  if (!grid || !color) {
    return []
  }
  const [br, bgC, bb] = hexToRgb(bgHex)
  const rows: string[] = []
  for (let y = 0; y < grid.length; y += 2) {
    const topRow = grid[y]
    const botRow = grid[y + 1] || topRow
    let line = ''
    for (let x = 0; x < topRow.length; x++) {
      const top = topRow[x]
      const bot = botRow[x]
      if (!top && !bot) {
        line += `\u001B[48;2;${br};${bgC};${bb}m `
      }
      else if (top && !bot) {
        const [tr, tg, tb] = hexToRgb(top)
        line += `\u001B[38;2;${tr};${tg};${tb};48;2;${br};${bgC};${bb}m▀`
      }
      else if (!top && bot) {
        const [dr, dg, db] = hexToRgb(bot)
        line += `\u001B[38;2;${dr};${dg};${db};48;2;${br};${bgC};${bb}m▄`
      }
      else if (top === bot) {
        const [tr, tg, tb] = hexToRgb(top!)
        line += `\u001B[38;2;${tr};${tg};${tb};48;2;${tr};${tg};${tb}m█`
      }
      else {
        const [tr, tg, tb] = hexToRgb(top!)
        const [dr, dg, db] = hexToRgb(bot!)
        line += `\u001B[38;2;${tr};${tg};${tb};48;2;${dr};${dg};${db}m▀`
      }
    }
    rows.push(`${line}\u001B[0m`)
  }
  return rows
}

export function rule(width: number, color: boolean, theme: ThemeSpec): string {
  return fg(theme.border, '─'.repeat(Math.max(1, width)), color)
}

export function linkOsc8(url: string, label: string, color: boolean): string {
  if (!color) {
    return label
  }
  return `\u001B]8;;${url}\u001B\\${label}\u001B]8;;\u001B\\`
}

export function themeLabel(theme: ThemeSpec, lang: Language): string {
  return lang === 'en' ? theme.enName : theme.zhName
}

export function themeDescription(theme: ThemeSpec, lang: Language): string {
  return lang === 'en' ? theme.enDesc : theme.zhDesc
}
