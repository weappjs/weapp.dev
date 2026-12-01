import type { LogoPoint } from '../types.js'
import type { ProjectPreview } from './preview.js'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { sanitize } from '../shared.js'
import { previewPoints } from './preview.js'
import { clipLine, graphemes } from './session.js'
import { computeStarAtlasLayout } from './star-atlas-raster.js'
import { mixHex } from './theme.js'

export const EFFECTS = ['logo', 'orbit', 'matrix', 'fireworks'] as const
export type Effect = typeof EFFECTS[number]
export interface SceneProject { slug?: string, packageName?: string, accent?: string }
export type ScenePoint = Pick<LogoPoint, 'x' | 'y'> & Partial<Omit<LogoPoint, 'x' | 'y'>>
export interface SceneLogo { points?: readonly ScenePoint[], palette?: readonly (string | { css: string })[] }
export interface SceneOptions {
  width?: number
  height?: number
  time?: number
  seed?: string | number
  logo?: SceneLogo | readonly LogoPoint[]
  catalog?: SceneProject[]
  color?: boolean
  opening?: boolean
  focus?: number
  palette?: readonly string[]
  emblem?: string
  emblemTitle?: string
  nodeLabels?: readonly string[]
  surfaceBg?: string
  inlineImage?: boolean
  kittyBackdrop?: boolean
  fitViewport?: boolean
  protocolBadge?: string
}
interface SurfaceCell { char?: string, mask?: number, shade: number, brightness?: number, continuation?: boolean }

const EMBLEM_GLYPHS: Record<string, string> = {
  'weapp': '◆',
  'weapp-vite': '◈',
  'weapp-tailwindcss': '≈',
  'weapp-pandacss': '❖',
  'weapp-stylex': '✦',
  'varo': '❖',
  'weapp-sqlite': '◫',
  'vite-plugin-taro': '◈',
  'vue-mini': '▽',
  'rezor': '◎',
  'uni-helper': '◆',
  'wot-ui': '❖',
}

export function seedNumber(value: string | number = 'weapp'): number {
  if (typeof value === 'number') {
    return value >>> 0
  }
  let seed = 2166136261
  for (const char of String(value)) {
    seed = Math.imul(seed ^ char.codePointAt(0)!, 16777619)
  }
  return seed >>> 0
}

export function variation(seed: number, index: number): number {
  let value = (seed ^ Math.imul(index + 1, 0x9E3779B9)) >>> 0
  value = Math.imul(value ^ value >>> 16, 0x7FEB352D)
  value = Math.imul(value ^ value >>> 15, 0x846CA68B)
  return ((value ^ value >>> 16) >>> 0) / 4294967296
}

const letters: Record<string, string[]> = {
  W: ['10001', '10001', '10001', '10101', '10101', '10101', '01010'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
}

function wordPoints(): ScenePoint[] {
  const points: ScenePoint[] = []
  for (const [index, char] of [...'WEAPP'].entries()) {
    letters[char].forEach((row, y) => [...row].forEach((cell, x) => {
      if (cell === '1') {
        points.push({ x: (x + index * 6) / 28, y: y / 6 })
      }
    }))
  }
  return points
}
const word = wordPoints()
const defaultPalette = ['#f472b6', '#a78bfa', '#60a5fa', '#4ade80']

function colorCode(value: string, brightness = 1, surfaceBg?: string): string {
  const resolved = surfaceBg && /^#[\da-f]{6}$/i.test(surfaceBg) && /^#[\da-f]{6}$/i.test(value)
    ? mixHex(surfaceBg, value, Math.max(0, Math.min(1, brightness)))
    : value
  const hex = /^#([\da-f]{6})$/i.exec(resolved)
  if (!hex) {
    return ''
  }
  const n = Number.parseInt(hex[1], 16)
  const scale = surfaceBg ? 1 : brightness
  return `\u001B[38;2;${Math.round((n >> 16) * scale)};${Math.round((n >> 8 & 255) * scale)};${Math.round((n & 255) * scale)}m`
}

function surface(width: number, height: number, color: boolean, palette: string[], surfaceBg?: string) {
  const cells: (SurfaceCell | null)[][] = Array.from({ length: height }, () => Array.from<SurfaceCell | null>({ length: width }).fill(null))
  return {
    dot(x: number, y: number, shade = 0, brightness = 0.8, size = 0) {
      const px = Math.round(x * 2)
      const py = Math.round(y * 4)
      const dots = size > 0.85 ? [[0, 0], [1, 0], [0, 1]] : [[0, 0]]
      for (const [dx, dy] of dots) {
        const column = Math.floor((px + dx) / 2)
        const row = Math.floor((py + dy) / 4)
        if (column < 0 || column >= width || row < 0 || row >= height) {
          continue
        }
        const bit = [[1, 8], [2, 16], [4, 32], [64, 128]][(py + dy) % 4][(px + dx) % 2]
        const previous = cells[row][column]
        if (previous?.char) {
          continue
        }
        cells[row][column] = { mask: (previous?.mask || 0) | bit, shade: (previous?.brightness || 0) > brightness ? previous!.shade : shade, brightness: Math.max(previous?.brightness || 0, brightness) }
      }
    },
    put(x: number, y: number, char = '*', shade = 0, brightness = 1) {
      x = Math.round(x)
      y = Math.round(y)
      const size = stringWidth(char)
      if (size > 0 && x >= 0 && x + size <= width && y >= 0 && y < height) {
        cells[y][x] = { char, shade, brightness }
        for (let offset = 1; offset < size; offset++) {
          cells[y][x + offset] = { shade, brightness, continuation: true }
        }
      }
    },
    putText(x: number, y: number, text: string, shade = 0, brightness = 1) {
      let col = Math.round(x)
      for (const ch of graphemes(text)) {
        const w = stringWidth(ch)
        if (col >= 0 && col + w <= width) {
          this.put(col, y, ch, shade, brightness)
        }
        col += w
      }
    },
    clearRect(x0: number, y0: number, x1: number, y1: number) {
      for (let row = Math.max(0, y0); row <= Math.min(height - 1, y1); row++) {
        for (let col = Math.max(0, x0); col <= Math.min(width - 1, x1); col++) {
          cells[row][col] = null
        }
      }
    },
    lines() {
      return cells.map((row) => {
        let previous: string | number = -1
        let line = ''
        for (const cell of row) {
          if (cell?.continuation) {
            continue
          }
          if (!cell) {
            line += ' '
            continue
          }
          const brightness = cell.brightness ? Math.round(cell.brightness * 8) / 8 : 1
          const style = `${cell.shade}/${brightness}`
          if (color && previous !== style) {
            line += colorCode(palette[cell.shade % palette.length], brightness, surfaceBg)
            previous = style
          }
          line += cell.char || String.fromCodePoint(0x2800 + (cell.mask || 0))
        }
        return `${line.trimEnd()}${color && previous !== -1 ? '\u001B[0m' : ''}`
      })
    },
  }
}

export interface ProjectPreviewOptions {
  width: number
  height: number
  from: ProjectPreview
  to: ProjectPreview
  transition?: number
  time?: number
  color?: boolean
  celebration?: number
  palette?: readonly string[]
  surfaceBg?: string
}

/** A name seeds the stars; each official template owns a different structure. */
export function renderProjectPreview({ width, height, from, to, transition = 1, time = 0, color = false, celebration, palette, surfaceBg }: ProjectPreviewOptions): string[] {
  width = Math.max(1, Math.floor(width))
  height = Math.max(1, Math.floor(height))
  const activePalette = palette?.length ? [...palette] : defaultPalette
  const screen = surface(width, height, color, activePalette, surfaceBg)
  const amount = Math.max(0, Math.min(1, transition))
  const eased = 1 - (1 - amount) ** 3
  const before = previewPoints(from.template)
  const after = previewPoints(to.template)
  const seed = seedNumber(to.name)
  const previousSeed = seedNumber(from.name)
  for (let index = 0; index < Math.min(48, width); index++) {
    const startX = variation(previousSeed, index * 2)
    const startY = variation(previousSeed, index * 2 + 1)
    screen.dot((startX + (variation(seed, index * 2) - startX) * eased) * (width - 1), (startY + (variation(seed, index * 2 + 1) - startY) * eased) * (height - 1), 3, 0.35)
  }
  for (let index = 0; index < after.length; index++) {
    const point = after[index]
    const previous = before[index]
    const pulse = 0.68 + Math.sin(time * 1.6 + index / 12) * 0.14
    screen.dot((previous.x + (point.x - previous.x) * eased) * (width - 1), (previous.y + (point.y - previous.y) * eased) * (height - 1), point.group % 4, pulse)
  }
  if (celebration !== undefined) {
    const progress = Math.max(0, Math.min(1, celebration))
    const radius = 0.12 + (1 - (1 - progress) ** 3) * 0.35
    for (let index = 0; index < 28; index++) {
      const angle = index / 28 * Math.PI * 2
      screen.dot((0.5 + Math.cos(angle) * radius) * (width - 1), (0.5 + Math.sin(angle) * radius) * (height - 1), 3, 0.9 - progress * 0.6, progress < 0.7 ? 1 : 0)
    }
  }
  const label = clipLine(sanitize(to.name), Math.max(0, width - 4))
  const column = Math.max(0, Math.floor((width - stringWidth(label)) / 2))
  screen.putText(column, Math.floor(height / 2), label, 3, 1)
  return screen.lines()
}

/** Stateless seeded frames make replay, resize and snapshots reproducible. */
export function renderScene(effect: Effect, {
  width = 79,
  height = 16,
  time = 0,
  seed = 'weapp',
  logo,
  catalog = [],
  color = false,
  opening = false,
  focus = -1,
  palette: themePalette,
  emblem,
  emblemTitle,
  nodeLabels,
  surfaceBg,
  inlineImage = false,
  kittyBackdrop = false,
  fitViewport = false,
  protocolBadge,
}: SceneOptions = {}): string[] {
  width = Math.max(1, Math.floor(fitViewport ? width : Math.min(110, width)))
  height = Math.max(1, Math.floor(fitViewport ? height : Math.min(35, height)))
  const seedValue = seedNumber(seed)
  const mark: SceneLogo | undefined = logo && ('points' in logo || 'palette' in logo ? logo as SceneLogo : { points: logo as readonly LogoPoint[] })
  const suppliedPalette = mark?.palette?.map(value => typeof value === 'string' ? value : value.css)
  let palette = themePalette?.length
    ? [...themePalette]
    : suppliedPalette?.length
      ? suppliedPalette
      : defaultPalette
  // Keep theme palette pure inside Constellation Split; lightly tint only when no explicit themePalette is provided.
  if (effect === 'orbit' && !themePalette?.length && catalog.length && focus >= 0) {
    const position = Math.min(catalog.length - 1, focus)
    const low = Math.floor(position)
    const high = Math.ceil(position)
    const accent = mixHex(catalog[low].accent || palette[0], catalog[high].accent || palette[0], position - low)
    palette = [mixHex(palette[0], accent, 0.45), mixHex(palette[1] || palette[0], accent, 0.25), mixHex(palette[2] || palette[0], accent, 0.35), palette[3] || defaultPalette[3]]
  }
  const screen = surface(width, height, color, palette, surfaceBg)
  const cx = (width - 1) / 2
  const cy = (height - 1) / 2

  if (effect === 'logo') {
    const progress = opening ? Math.min(1, time / 1.2) : (time % 6) / 6
    const morph = opening ? Math.max(0, Math.min(1, (progress - 0.42) / 0.4)) : Math.max(0, Math.min(1, (progress - 0.3) / 0.25))
    const gather = opening ? Math.min(1, progress / 0.35) : Math.min(1, progress / 0.18)
    const source = mark?.points?.length ? mark.points : word
    const count = Math.min(source.length, Math.max(150, Math.floor(width * height * 1.5)))
    const markHeight = Math.max(1, Math.min(height - 2, width / 3))
    const markWidth = markHeight * 2
    const wordWidth = Math.max(1, Math.min(width - 4, 58))
    const wordHeight = Math.max(1, Math.min(height - 2, 7))
    for (let index = 0; index < count; index++) {
      const point = source[Math.floor(index * source.length / count)]
      const target = word[index % word.length]
      const x = cx + (point.x - 0.5) * markWidth * (1 - morph) + (target.x - 0.5) * wordWidth * morph
      const y = cy + (point.y - 0.5) * markHeight * (1 - morph) + (target.y - 0.5) * wordHeight * morph
      screen.dot(
        x * gather + variation(seedValue, index * 3) * (width - 1) * (1 - gather),
        y * gather + variation(seedValue, index * 3 + 1) * (height - 1) * (1 - gather),
        point.colorIndex ?? index % 4,
        point.brightness ?? 0.85,
        (point.size || 0.007) * markWidth * 2,
      )
    }
  }
  else if (effect === 'orbit') {
    const isCockpit = Boolean(surfaceBg && width >= 40 && height >= 8)
    const labels = nodeLabels?.length
      ? [...nodeLabels]
      : catalog.length
        ? catalog.map(project => sanitize(project.slug || project.packageName || '').replace('weapp-', ''))
        : ['weapp-vite', 'tailwind', 'pandacss', 'stylex', 'varo', 'sqlite']
    const maxNodes = Math.min(labels.length, Math.max(3, Math.floor(width / 9)))

    if (isCockpit && kittyBackdrop) {
      // The desktop compositor adds moving labels as terminal text above the Kitty star layers.
      const title = (emblemTitle || emblem || 'WEAPP CLI').toUpperCase().slice(0, 14)
      const centerY = Math.floor(height / 2)
      const titleY = Math.min(height - 2, centerY + 2)
      screen.putText(Math.floor((width - title.length) / 2), titleY, title, 1, 1)
      if (protocolBadge && width >= 44) {
        const badge = protocolBadge.slice(0, 20)
        const badgeY = height >= 10 ? height - 2 : height - 1
        screen.putText(width - 3 - badge.length, badgeY, badge, 1, 0.90)
      }
    }
    else {
      // Upgraded Unicode/TrueColor fallback matching braille-stage.js proportions & airy micro-dot delicacy.
      const atlas = computeStarAtlasLayout(time, focus, maxNodes)
      const rx = isCockpit ? atlas.rxNorm * width : Math.max(1, width * 0.34)
      const ry = isCockpit ? atlas.ryNorm * height : Math.max(1, height * 0.38)
      const stageCx = isCockpit ? atlas.cxNorm * width : cx
      const stageCy = isCockpit ? atlas.cyNorm * height : cy

      // 1. Calm deep-space micro-dust
      const starCount = Math.min(34, Math.max(8, Math.floor((width * height) / 30)))
      for (let index = 0; index < starCount; index++) {
        const sx = 2 + variation(seedValue, index * 5 + 11) * (width - 4)
        const sy = 1 + variation(seedValue, index * 5 + 17) * (height - 2)
        if (isCockpit && Math.hypot((sx - stageCx) / 10, (sy - stageCy) / 3.5) < 1) {
          continue
        }
        const twinkle = 0.22 + Math.sin(time * 1.1 + index * 1.7) * 0.14
        screen.dot(sx, sy, index % 2 === 0 ? 2 : 1, Math.max(0.14, twinkle))
      }

      // 2. Dual 3D tilted celestial orbits (delicate airy micro-dots)
      const tilt = -0.14
      const cosTilt = Math.cos(tilt)
      const sinTilt = Math.sin(tilt)
      const project = (ox: number, oy: number) => ({
        x: stageCx + ox * cosTilt - oy * sinTilt * 0.55,
        y: stageCy + ox * sinTilt * 0.42 + oy * cosTilt,
      })

      const innerSteps = 72
      const cosInner = Math.cos(0.19)
      const sinInner = Math.sin(0.19)
      for (let point = 0; point < innerSteps; point += 2) {
        const angle = point / innerSteps * Math.PI * 2 - time * 0.08
        const lx = Math.cos(angle) * rx * 0.74
        const ly = Math.sin(angle) * ry * 0.70
        const ix = stageCx + lx * cosInner - ly * sinInner * 0.55
        const iy = stageCy + lx * sinInner * 0.42 + ly * cosInner
        screen.dot(ix, iy, 1, 0.20 + (Math.sin(angle) + 1) * 0.09)
      }

      const outerSteps = 96
      for (let point = 0; point < outerSteps; point++) {
        const angle = point / outerSteps * Math.PI * 2 + time * 0.05
        const depth = (Math.sin(angle) + 1) * 0.5
        const projected = project(Math.cos(angle) * rx, Math.sin(angle) * ry)
        screen.dot(projected.x, projected.y, point % 2 === 0 ? 2 : 0, 0.16 + depth * 0.30)
      }

      if (isCockpit) {
        screen.put(1, 0, '┌', 1, 0.42)
        screen.put(width - 2, 0, '┐', 1, 0.42)
        screen.put(1, height - 1, '└', 1, 0.42)
        screen.put(width - 2, height - 1, '┘', 1, 0.42)
      }

      const nodeCoords = atlas.stars.map(st => ({
        x: st.nx * width,
        y: st.ny * height,
        depth: st.depth,
        isFocus: st.isFocus,
      }))

      // Delicate dashed constellation polygon chords
      if (width >= 36 && nodeCoords.length > 2) {
        for (let index = 0; index < nodeCoords.length; index++) {
          const a = nodeCoords[index]
          const b = nodeCoords[(index + 1) % nodeCoords.length]
          const steps = Math.max(10, Math.round(Math.hypot(b.x - a.x, b.y - a.y) * 1.4))
          const activeLink = a.isFocus || b.isFocus
          for (let step = 2; step < steps - 1; step += 3) {
            const ratio = step / steps
            screen.dot(a.x + (b.x - a.x) * ratio, a.y + (b.y - a.y) * ratio, activeLink ? 0 : 2, activeLink ? 0.42 : 0.20)
          }
        }
      }

      // Dashed gradient focal tether beam + jewel orbs + crisp labels
      for (let index = 0; index < maxNodes; index++) {
        const { x, y, depth, isFocus } = nodeCoords[index]
        if (isFocus && width >= 28) {
          const beamSteps = Math.max(12, Math.round(Math.hypot(x - stageCx, y - stageCy) * 2.0))
          const startRatio = isCockpit ? 0.32 : 0.18
          for (let step = Math.floor(beamSteps * startRatio); step < beamSteps - 1; step += 2) {
            const ratio = step / beamSteps
            screen.dot(stageCx + (x - stageCx) * ratio, stageCy + (y - stageCy) * ratio, ratio > 0.5 ? 0 : 1, Math.min(1, 0.22 + ratio * 0.72))
          }
        }
        if (width >= 28) {
          if (isFocus) {
            screen.put(x, y, '✦', 0, 1)
          }
          else {
            screen.put(x, y, depth > 0.45 ? '●' : '•', (index + 1) % 4, 0.56 + depth * 0.42)
          }
        }
        if (width >= 40) {
          const label = labels[index].slice(0, 14)
          const onRight = x >= stageCx
          const lx = onRight
            ? Math.min(width - 2 - label.length, Math.round(x) + 2)
            : Math.max(2, Math.round(x) - 1 - label.length)
          const ly = Math.max(1, Math.min(height - 2, Math.round(y)))
          screen.putText(lx, ly, label, isFocus ? 0 : 2, 1)
        }
      }

      // Center Brand Hub
      if (isCockpit) {
        const title = (emblemTitle || emblem || 'WEAPP CLI').toUpperCase().slice(0, 14)
        const centerY = Math.floor(height / 2)
        const clearHalfW = Math.max(5, Math.ceil(title.length / 2) + 1)
        const clearTop = Math.max(1, centerY - (inlineImage ? 2 : 1))
        const clearBot = Math.min(height - 2, centerY + (inlineImage ? 2 : 1))
        screen.clearRect(Math.floor(stageCx - clearHalfW), clearTop, Math.ceil(stageCx + clearHalfW), clearBot)
        if (inlineImage) {
          const titleY = Math.min(height - 2, centerY + 2)
          screen.putText(Math.floor((width - title.length) / 2), titleY, title, 1, 1)
        }
        else {
          const glyph = EMBLEM_GLYPHS[emblem || 'weapp'] || '◈'
          const badgeLine = `‹ ${glyph} ›`
          screen.putText(Math.floor((width - stringWidth(badgeLine)) / 2), Math.max(1, centerY - 1), badgeLine, 0, 1)
          screen.putText(Math.floor((width - title.length) / 2), Math.min(height - 2, centerY + 1), title, 1, 1)
        }
        if (protocolBadge && width >= 44) {
          const badge = protocolBadge.slice(0, 20)
          screen.putText(width - 3 - badge.length, height - 1, badge, 1, 0.52)
        }
      }
      else {
        const source = mark?.points?.length ? mark.points : word
        const markHeight = Math.min(5, height * 0.36)
        for (let index = 0; index < Math.min(source.length, 480); index++) {
          const point = source[Math.floor(index * source.length / Math.min(source.length, 480))]
          screen.dot(cx + (point.x - 0.5) * markHeight * 2, cy + (point.y - 0.5) * markHeight, point.colorIndex ?? (index % 3), (point.brightness ?? 0.85) * 0.9)
        }
      }
    }
  }
  else if (effect === 'matrix') {
    const glyphs = 'WEAPP01:/{}[]<>+=*'
    for (let column = 0; column < width; column += 2) {
      const speed = 3 + variation(seedValue, column + 100) * 6
      const head = (time * speed + variation(seedValue, column + 200) * height * 2) % (height * 2)
      const tail = Math.max(3, Math.floor(height * (0.3 + variation(seedValue, column + 300) * 0.6)))
      for (let offset = 0; offset < tail; offset++) {
        const y = Math.floor(head - offset)
        const char = glyphs[Math.floor(variation(seedValue, column * 1000 + Math.floor(time * speed) - offset) * glyphs.length)]
        screen.put(column, y, offset > tail * 0.7 ? '.' : char, offset === 0 ? 3 : 0)
      }
    }
  }
  else if (effect === 'fireworks') {
    const period = 2.4
    for (let burst = 0; burst < Math.min(5, Math.max(2, Math.floor(width / 20))); burst++) {
      const cycle = Math.floor((time + burst * 0.7) / period)
      const age = (time + burst * 0.7) % period
      const originX = width * (0.15 + variation(seedValue, cycle * 99 + burst) * 0.7)
      const originY = height * (0.2 + variation(seedValue, cycle * 99 + burst + 40) * 0.45)
      if (age < 0.45) {
        screen.dot(originX, height - (height - originY) * age / 0.45, burst % 4, 1, 1)
      }
      else {
        const radius = (age - 0.45) * Math.min(height * 0.6, width * 0.18)
        const particles = Math.max(8, Math.min(36, Math.floor(width / 2)))
        for (let point = 0; point < particles; point++) {
          const angle = point / particles * Math.PI * 2
          screen.dot(originX + Math.cos(angle) * radius * 1.8, originY + Math.sin(angle) * radius * 0.7 + (age - 0.45) ** 2, burst % 4, Math.max(0.25, 1 - age / period), age < 1.3 ? 1 : 0)
        }
      }
    }
  }
  return screen.lines()
}
