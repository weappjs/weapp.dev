import type { ThemeSpec } from './theme.js'
import { deflateSync } from 'node:zlib'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { graphemes } from './session.js'
import { dimTheme, hexToRgb, mixHex } from './theme.js'

export interface DesktopUiSurface {
  cols: number
  rows: number
  footerRow: number
  pxW: number
  pxH: number
  rgb: Uint8Array
  compressed: Uint8Array
  key: string
}

export interface DesktopText {
  row: number
  col: number
  text: string
  fg: string
  bold: boolean
}

interface ParsedCell {
  ch: string
  w: number
  fg?: string
  bg?: string
  bold: boolean
  osc8?: string
  continuation?: boolean
}

const ESC = String.fromCharCode(27)
const TOKEN_RE = new RegExp(`${ESC}\\[[\\d;]*m|${ESC}\\]8;;[^${ESC}]*${ESC}\\\\|[^${ESC}]+`, 'gu')

function rgbHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | ((r & 255) << 16) | ((g & 255) << 8) | (b & 255)).toString(16).slice(1)}`
}

function parseAnsiGrid(lines: readonly string[], cols: number, rows: number): ParsedCell[][] {
  const grid: ParsedCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch: ' ', w: 1, bold: false })))
  for (let r = 0; r < Math.min(rows, lines.length); r++) {
    const line = lines[r]
    let fg: string | undefined
    let bg: string | undefined
    let bold = false
    let osc8: string | undefined
    let x = 0
    const tokens = line.match(TOKEN_RE) || []
    for (const tok of tokens) {
      if (tok.startsWith(`${ESC}]8;;`)) {
        osc8 = tok === `${ESC}]8;;${ESC}\\` ? undefined : tok
        continue
      }
      if (tok.startsWith(`${ESC}[`)) {
        const parts = tok.slice(2, -1).split(';').map(Number)
        for (let i = 0; i < parts.length; i++) {
          const c = parts[i]
          if (c === 0) {
            fg = undefined
            bg = undefined
            bold = false
          }
          else if (c === 1) {
            bold = true
          }
          else if (c === 49) {
            bg = undefined
          }
          else if (c === 38 && parts[i + 1] === 2 && i + 4 < parts.length) {
            fg = rgbHex(parts[i + 2], parts[i + 3], parts[i + 4])
            i += 4
          }
          else if (c === 48 && parts[i + 1] === 2 && i + 4 < parts.length) {
            bg = rgbHex(parts[i + 2], parts[i + 3], parts[i + 4])
            i += 4
          }
        }
        continue
      }
      for (const ch of graphemes(tok)) {
        const w = Math.max(1, stringWidth(ch))
        if (x + w > cols) {
          break
        }
        grid[r][x] = { ch, w, fg, bg, bold, osc8 }
        for (let k = 1; k < w; k++) {
          grid[r][x + k] = { ch: '', w: 0, fg, bg, bold, osc8, continuation: true }
        }
        x += w
      }
    }
  }
  return grid
}

function blendRgb(buf: Uint8Array, pxW: number, pxH: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || x >= pxW || y < 0 || y >= pxH || a <= 0.004) {
    return
  }
  const idx = (y * pxW + x) * 3
  if (a >= 0.996) {
    buf[idx] = r
    buf[idx + 1] = g
    buf[idx + 2] = b
    return
  }
  const inv = 1 - a
  buf[idx] = Math.round(buf[idx] * inv + r * a)
  buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * a)
  buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * a)
}

function fillRectFast(buf: Uint8Array, pxW: number, pxH: number, x0: number, y0: number, x1: number, y1: number, rgb: readonly [number, number, number]): void {
  const sx = Math.max(0, Math.floor(x0))
  const ex = Math.min(pxW, Math.ceil(x1))
  const sy = Math.max(0, Math.floor(y0))
  const ey = Math.min(pxH, Math.ceil(y1))
  const [r, g, b] = rgb
  for (let y = sy; y < ey; y++) {
    let idx = (y * pxW + sx) * 3
    for (let x = sx; x < ex; x++) {
      buf[idx] = r
      buf[idx + 1] = g
      buf[idx + 2] = b
      idx += 3
    }
  }
}

/** Signed distance to an axis-aligned rounded rectangle (negative inside, positive outside). */
function sdRoundedRect(px: number, py: number, cx: number, cy: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(px - cx) - (hw - r)
  const qy = Math.abs(py - cy) - (hh - r)
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

/**
 * Draw an anti-aliased desktop rounded card with optional 1px border, top specular rim,
 * soft drop shadow, and true curved left accent stripe (matching CSS border-left + border-radius).
 */
function drawRoundedCard(
  buf: Uint8Array,
  pxW: number,
  pxH: number,
  opts: {
    x0: number
    y0: number
    x1: number
    y1: number
    radius: number
    fill?: readonly [number, number, number]
    fillAlpha?: number
    border?: readonly [number, number, number]
    borderWidth?: number
    borderAlpha?: number
    leftAccent?: readonly [number, number, number]
    leftAccentWidth?: number
    rimAlpha?: number
    shadow?: boolean
    light?: boolean
  },
): void {
  const {
    x0,
    y0,
    x1,
    y1,
    fill,
    fillAlpha = 1,
    border,
    borderWidth = 1.0,
    borderAlpha = 1,
    leftAccent,
    leftAccentWidth = 2.8,
    rimAlpha = 0,
    shadow = false,
    light = false,
  } = opts
  const w = x1 - x0
  const h = y1 - y0
  if (w < 2 || h < 2) {
    return
  }
  const r = Math.min(opts.radius, w * 0.48, h * 0.48)
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5
  const hw = w * 0.5
  const hh = h * 0.5

  // Soft elevation drop shadow behind floating modals (e.g. /theme picker)
  if (shadow) {
    const spread = Math.max(18, Math.round(borderWidth * 18))
    const sx0 = Math.max(0, Math.floor(x0 - spread))
    const sx1 = Math.min(pxW - 1, Math.ceil(x1 + spread))
    const sy0 = Math.max(0, Math.floor(y0 - spread + spread * 0.22))
    const sy1 = Math.min(pxH - 1, Math.ceil(y1 + spread + spread * 0.44))
    const shCol: readonly [number, number, number] = light ? [15, 23, 42] : [0, 0, 0]
    const shPeak = light ? 0.24 : 0.68
    for (let y = sy0; y <= sy1; y++) {
      for (let x = sx0; x <= sx1; x++) {
        const d = sdRoundedRect(x + 0.5, y + 0.5, cx, cy + spread * 0.28, hw, hh, r)
        if (d > 0 && d < spread) {
          const u = 1 - d / spread
          blendRgb(buf, pxW, pxH, x, y, shCol[0], shCol[1], shCol[2], shPeak * u * u)
        }
      }
    }
  }

  // Fast interior fill (skipping SDF evaluation for interior pixels away from corners/edges)
  const margin = Math.ceil(Math.max(r, borderWidth, leftAccentWidth)) + 2
  if (fill && fillAlpha >= 0.996 && x1 - x0 > margin * 2 && y1 - y0 > margin * 2) {
    fillRectFast(buf, pxW, pxH, x0 + margin, y0 + margin, x1 - margin, y1 - margin, fill)
  }

  const bx0 = Math.max(0, Math.floor(x0 - 1))
  const bx1 = Math.min(pxW - 1, Math.ceil(x1 + 1))
  const by0 = Math.max(0, Math.floor(y0 - 1))
  const by1 = Math.min(pxH - 1, Math.ceil(y1 + 1))
  const innerSkipX0 = x0 + margin
  const innerSkipX1 = x1 - margin
  const innerSkipY0 = y0 + margin
  const innerSkipY1 = y1 - margin
  const canSkipInterior = Boolean(fill && fillAlpha >= 0.996 && innerSkipX1 > innerSkipX0 && innerSkipY1 > innerSkipY0)

  for (let y = by0; y <= by1; y++) {
    const py = y + 0.5
    const inFastY = canSkipInterior && y >= innerSkipY0 && y < innerSkipY1
    for (let x = bx0; x <= bx1; x++) {
      if (inFastY && x >= innerSkipX0 && x < innerSkipX1) {
        x = Math.floor(innerSkipX1) - 1
        continue
      }
      const px = x + 0.5
      const d = sdRoundedRect(px, py, cx, cy, hw, hh, r)
      if (d > 0.75) {
        continue
      }
      const cov = Math.max(0, Math.min(1, 0.5 - d))
      if (fill) {
        blendRgb(buf, pxW, pxH, x, y, fill[0], fill[1], fill[2], cov * fillAlpha)
      }
      if (rimAlpha > 0 && d < -borderWidth && py >= y0 + borderWidth && py < y0 + borderWidth + 1.1 && px > x0 + r && px < x1 - r) {
        blendRgb(buf, pxW, pxH, x, y, 255, 255, 255, rimAlpha)
      }
      if (border) {
        const innerCov = Math.max(0, Math.min(1, 0.5 - (d + borderWidth)))
        const stroke = Math.max(0, cov - innerCov)
        if (stroke > 0.004) {
          blendRgb(buf, pxW, pxH, x, y, border[0], border[1], border[2], stroke * borderAlpha)
        }
      }
      // Curved left accent stripe clipped mathematically to the rounded rectangle SDF!
      if (leftAccent && px < x0 + leftAccentWidth + r * 0.7) {
        const leftEdgeCov = Math.max(0, Math.min(1, (x0 + leftAccentWidth) - px + 0.5))
        // Follow the rounded top-left / bottom-left border smoothly where x < x0 + r
        const outerBand = Math.max(0, cov - Math.max(0, Math.min(1, 0.5 - (d + leftAccentWidth))))
        const accentCov = px < x0 + r
          ? Math.max(cov * leftEdgeCov, outerBand * Math.max(0, Math.min(1, (x0 + r * 0.65 - px) / (r * 0.45) + 0.5)))
          : 0
        if (accentCov > 0.004) {
          blendRgb(buf, pxW, pxH, x, y, leftAccent[0], leftAccent[1], leftAccent[2], accentCov)
        }
      }
    }
  }
}

interface DetectedBox {
  r0: number
  c0: number
  r1: number
  c1: number
  borderHex: string
  area: number
  isModal: boolean
  isOuterPane: boolean
}

function detectRoundedBoxes(grid: ParsedCell[][], rows: number, cols: number, theme: ThemeSpec): DetectedBox[] {
  const boxes: DetectedBox[] = []
  for (let r0 = 0; r0 < rows; r0++) {
    for (let c0 = 0; c0 < cols; c0++) {
      if (grid[r0][c0].ch !== '╭') {
        continue
      }
      // Find matching ╮ on same row (stopping at first valid box closure)
      for (let c1 = c0 + 2; c1 < cols; c1++) {
        if (grid[r0][c1].ch !== '╮') {
          continue
        }
        // Scan downward along c0 & c1 for ╰ and ╯
        let foundR1 = -1
        for (let r1 = r0 + 2; r1 < rows; r1++) {
          const leftCh = grid[r1][c0].ch
          const rightCh = grid[r1][c1].ch
          if (leftCh === '╰' && rightCh === '╯') {
            foundR1 = r1
            break
          }
          if (leftCh !== '│' && leftCh !== '▎') {
            break
          }
          if (rightCh !== '│') {
            break
          }
        }
        if (foundR1 !== -1) {
          const borderHex = grid[r0][c0].fg || theme.border
          const w = c1 - c0 + 1
          const h = foundR1 - r0 + 1
          const isModal = r0 >= 2 && c0 >= 8 && w >= 40 && h >= 12 && borderHex.toLowerCase() === theme.borderFocus.toLowerCase()
          const isOuterPane = !isModal && h >= 9 && w >= 24 && (c0 <= 1 || c0 >= 30)
          boxes.push({ r0, c0, r1: foundR1, c1, borderHex, area: w * h, isModal, isOuterPane })
          break
        }
      }
    }
  }
  // Draw outer containers first, then nested cards, and floating modal last on top!
  boxes.sort((a, b) => {
    if (a.isModal !== b.isModal) {
      return a.isModal ? 1 : -1
    }
    return b.area - a.area
  })
  return boxes
}

interface DetectedAccentCard {
  r0: number
  c0: number
  r1: number
  c1: number
  bgHex: string
  accentHex: string
  borderHex?: string
  hasCaps: boolean
}

function detectAccentCards(grid: ParsedCell[][], rows: number, cols: number): DetectedAccentCard[] {
  const cards: DetectedAccentCard[] = []
  const visited = new Set<string>()
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = grid[r][c]
      if (cell.ch !== '▎' || !cell.bg || visited.has(`${r}:${c}`)) {
        continue
      }
      const bgHex = cell.bg
      const accentHex = cell.fg || '#f472b6'
      // Measure horizontal extent of this card background on row r
      let c1 = c
      while (c1 + 1 < cols && grid[r][c1 + 1].bg) {
        const nextCh = grid[r][c1 + 1].ch
        if (nextCh === '│' || nextCh === '╮' || nextCh === '╯') {
          break
        }
        // Stop if we hit a contrasting outer pane background
        if (grid[r][c1 + 1].bg !== bgHex) {
          // Allow nested pills (like [stable], [create], [DEFAULT]) inside the highlighted row!
          let look = c1 + 1
          while (look < cols && grid[r][look].bg && grid[r][look].bg !== bgHex && grid[r][look].ch !== '│') {
            look++
          }
          if (look < cols && grid[r][look].bg === bgHex) {
            c1 = look
            continue
          }
          // Trailing badge right up to the right padding col of the highlighted row
          if (look < cols && (grid[r][look].ch === ' ' || grid[r][look].ch === '│')) {
            c1 = look - 1
          }
          break
        }
        c1++
      }
      if (c1 - c < 6) {
        continue
      }
      // Extend vertically across contiguous rows sharing the same ▎ at col c and bgHex
      let r1 = r
      while (r1 + 1 < rows - 1 && grid[r1 + 1][c].ch === '▎' && grid[r1 + 1][c].bg === bgHex) {
        r1++
      }
      for (let rr = r; rr <= r1; rr++) {
        visited.add(`${rr}:${c}`)
      }
      const hasTopCap = grid[r][c + 1]?.ch === '▔'
      const hasBotCap = grid[r1][c + 1]?.ch === '▁'
      const borderHex = hasTopCap ? grid[r][c + 1].fg : undefined
      cards.push({ r0: r, c0: c, r1, c1, bgHex, accentHex, borderHex, hasCaps: hasTopCap && hasBotCap })
    }
  }
  return cards
}

function serializeTransparentRow(row: ParsedCell[]): string {
  let line = '\u001B[49m'
  let curFg: string | undefined
  let curBold = false
  let curOsc: string | undefined
  for (let c = 0; c < row.length; c++) {
    const cell = row[c]
    if (cell.continuation) {
      continue
    }
    if (cell.osc8 !== curOsc) {
      if (curOsc) {
        line += '\u001B]8;;\u001B\\'
      }
      if (cell.osc8) {
        line += cell.osc8
      }
      curOsc = cell.osc8
    }
    const wantFg = cell.ch === ' ' ? undefined : cell.fg
    const wantBold = cell.ch === ' ' ? false : cell.bold
    if (wantFg !== curFg || wantBold !== curBold) {
      if (!wantFg && !wantBold) {
        line += '\u001B[0m\u001B[49m'
      }
      else {
        const [rr, gg, bb] = hexToRgb(wantFg || '#edf2ff')
        line += `\u001B[${wantBold ? '1;' : '22;'}38;2;${rr};${gg};${bb};49m`
      }
      curFg = wantFg
      curBold = wantBold
    }
    line += cell.ch
  }
  if (curOsc) {
    line += '\u001B]8;;\u001B\\'
  }
  return `${line}\u001B[0m`
}

function overlayText(lines: string[], grid: ParsedCell[][], labels: readonly DesktopText[]): string[] {
  if (!labels.length) {
    return lines
  }
  const changed = new Map<number, ParsedCell[]>()
  for (const label of labels) {
    const row = changed.get(label.row) || grid[label.row]
    const cells = graphemes(label.text).map(ch => ({ ch, w: Math.max(1, stringWidth(ch)), fg: label.fg, bold: label.bold }))
    const width = cells.reduce((sum, cell) => sum + cell.w, 0)
    const end = label.col + width
    if (!row || label.col < 0 || end > row.length || row.slice(label.col, end).some(cell => cell.ch !== ' ')) {
      continue
    }
    const next = changed.get(label.row) || row.slice()
    let col = label.col
    for (const cell of cells) {
      next[col++] = cell
      for (let i = 1; i < cell.w; i++) {
        next[col++] = { ch: '', w: 0, bold: false, continuation: true }
      }
    }
    changed.set(label.row, next)
  }
  const result = lines.slice()
  for (const [row, cells] of changed) {
    result[row] = serializeTransparentRow(cells)
  }
  return result
}

const surfaceCache = { key: '', surface: null as DesktopUiSurface | null, lines: [] as string[], grid: [] as ParsedCell[][] }

/**
 * Compile an ANSI frame into a Grok-Build-grade desktop UI surface (z=-3) + transparent Retina text overlay (z=0):
 * - All outer panes, modals, input boxes & sub-cards -> true anti-aliased rounded rects with subtle glass fill & shadows
 * - All selected/hovered rows -> true 7px rounded cards with curved 2.5px pink left stripe & 1px outline
 * - All pills, tabs, badges & keycaps -> true 5px rounded capsules with 4px vertical separation gap
 * - All 4-color theme swatches -> crisp 12x12 rounded squares with subtle specular borders
 */
export function compileDesktopUiFrame(
  rawLines: readonly string[],
  cols: number,
  rows: number,
  theme: ThemeSpec,
  stateKey: string,
  roomyChrome: boolean,
  labels: readonly DesktopText[] = [],
  chromePadding = 0,
): { surface: DesktopUiSurface, lines: string[] } {
  const cacheKey = `${cols}x${rows}:${theme.id}:${roomyChrome}:${chromePadding}:${stateKey}`
  if (surfaceCache.surface && surfaceCache.key === cacheKey) {
    return { surface: surfaceCache.surface, lines: overlayText(surfaceCache.lines, surfaceCache.grid, labels) }
  }

  // Render at true 2x Retina pixel density (16x36 per cell) so every 1pt rounded border, pill, and
  // curved accent stripe is razor-sharp on HiDPI displays with zero bilinear upscale blur!
  const S = 2
  const cellW = 8 * S
  const cellH = 18 * S
  const pxW = cols * cellW
  const pxH = rows * cellH
  const rgb = new Uint8Array(pxW * pxH * 3)
  const bgRgb = hexToRgb(theme.bg)
  const chromeRgb = hexToRgb(theme.chrome)
  const paneRgb = hexToRgb(theme.pane)
  const paneDeepRgb = hexToRgb(theme.paneDeep)
  const borderRgb = hexToRgb(theme.border)
  const strongBorderRgb = hexToRgb(mixHex(theme.border, theme.muted, theme.light ? 0.22 : 0.34))

  const headerRow = chromePadding
  const footerRow = rows - 1 - chromePadding
  const headerRuleY = (headerRow + 1 + chromePadding) * cellH + (chromePadding ? 0 : 2 * S)
  const footerRuleY = (footerRow - chromePadding) * cellH - (chromePadding ? 0 : 2.5 * S)
  fillRectFast(rgb, pxW, pxH, 0, 0, pxW, pxH, bgRgb)
  fillRectFast(rgb, pxW, pxH, 0, 0, pxW, headerRuleY, chromeRgb)
  fillRectFast(rgb, pxW, pxH, 0, footerRuleY, pxW, pxH, chromeRgb)
  fillRectFast(rgb, pxW, pxH, 0, headerRuleY, pxW, headerRuleY + S, borderRgb)
  fillRectFast(rgb, pxW, pxH, 0, footerRuleY, pxW, footerRuleY + S, borderRgb)

  const grid = parseAnsiGrid(rawLines, cols, rows)

  // Replace the title row's text dots with antialiased circles.
  for (let c = 1; c <= 7 && c < cols; c++) {
    if (grid[headerRow][c].ch === '●') {
      const dotCol = hexToRgb(grid[headerRow][c].fg || theme.border)
      const dcx = c * cellW + cellW * 0.5
      const dcy = (headerRow + 0.5) * cellH + S
      const dotR = 3.6 * S
      for (let y = Math.floor(dcy - dotR - 2); y <= Math.ceil(dcy + dotR + 2); y++) {
        for (let x = Math.floor(dcx - dotR - 2); x <= Math.ceil(dcx + dotR + 2); x++) {
          const dist = Math.hypot(x + 0.5 - dcx, y + 0.5 - dcy)
          if (dist < dotR + 1.2) {
            blendRgb(rgb, pxW, pxH, x, y, dotCol[0], dotCol[1], dotCol[2], Math.max(0, Math.min(1, dotR + 0.5 - dist)))
          }
        }
      }
      grid[headerRow][c].ch = ' '
    }
  }

  // 2. Detect all rounded panes/boxes AND accent cards BEFORE stripping box-drawing wall chars!
  const boxes = detectRoundedBoxes(grid, rows, cols, theme)
  const accentCards = detectAccentCards(grid, rows, cols)
  const modalBox = boxes.find(b => b.isModal)

  // Draw outer panes, nested sub-cards, and floating /theme modal at native 2x Retina precision
  for (const box of boxes) {
    if (box.isModal) {
      // Draw floating modal with deep elevation shadow + luminous 1.5pt rounded outline
      const x0 = box.c0 * cellW + 3 * S
      const y0 = box.r0 * cellH + 6 * S
      const x1 = (box.c1 + 1) * cellW - 3 * S
      const y1 = (box.r1 + 1) * cellH - 6 * S
      drawRoundedCard(rgb, pxW, pxH, {
        x0,
        y0,
        x1,
        y1,
        radius: 11 * S,
        fill: paneRgb,
        border: hexToRgb(box.borderHex),
        borderWidth: 1.5 * S,
        rimAlpha: theme.light ? 0.5 : 0.08,
        shadow: true,
        light: theme.light,
      })
    }
    else if (box.isOuterPane) {
      const x0 = box.c0 * cellW + 4 * S
      const y0 = box.r0 * cellH + 9 * S
      const x1 = (box.c1 + 1) * cellW - 4 * S
      const y1 = (box.r1 + 1) * cellH - 8 * S
      drawRoundedCard(rgb, pxW, pxH, {
        x0,
        y0,
        x1,
        y1,
        radius: 10 * S,
        fill: paneRgb,
        border: hexToRgb(box.borderHex),
        borderWidth: 1.0 * S,
        rimAlpha: theme.light ? 0.45 : 0.05,
        light: theme.light,
      })
      // Cut clean legend notches along top border row (e.g. 'Commands', '1–5', 'Living Constellation')
      let c = box.c0 + 1
      while (c < box.c1) {
        const ch = grid[box.r0][c].ch
        if (ch !== '─' && ch !== ' ') {
          const start = Math.max(box.c0 + 1, c - 1)
          while (c < box.c1 && grid[box.r0][c].ch !== '─') {
            c++
          }
          const end = Math.min(box.c1 - 1, c)
          fillRectFast(rgb, pxW, pxH, start * cellW, box.r0 * cellH + 6 * S, (end + 1) * cellW, box.r0 * cellH + 12 * S, bgRgb)
          fillRectFast(rgb, pxW, pxH, start * cellW, box.r0 * cellH + 10 * S, (end + 1) * cellW, box.r0 * cellH + 12 * S, paneRgb)
        }
        else {
          c++
        }
      }
    }
    else {
      // Inner sub-card / input box / command bar / GENERATED FILES / SAFETY & VERIFY
      const focused = box.borderHex.toLowerCase() === theme.borderFocus.toLowerCase()
      const x0 = box.c0 * cellW + 3 * S
      const y0 = box.r0 * cellH + 7 * S
      const x1 = (box.c1 + 1) * cellW - 3 * S
      const y1 = (box.r1 + 1) * cellH - 7 * S
      drawRoundedCard(rgb, pxW, pxH, {
        x0,
        y0,
        x1,
        y1,
        radius: 7 * S,
        fill: paneDeepRgb,
        border: hexToRgb(box.borderHex),
        borderWidth: (focused ? 1.25 : 1.0) * S,
        light: theme.light,
      })
    }

    // Strip raw Unicode box-drawing characters of this box from the text layer
    for (let c = box.c0; c <= box.c1; c++) {
      const topCh = grid[box.r0][c].ch
      if (topCh === '╭' || topCh === '╮' || topCh === '─') {
        grid[box.r0][c].ch = ' '
      }
      const botCh = grid[box.r1][c].ch
      if (botCh === '╰' || botCh === '╯' || botCh === '─') {
        grid[box.r1][c].ch = ' '
      }
    }
    for (let r = box.r0 + 1; r < box.r1; r++) {
      if (grid[r][box.c0].ch === '│') {
        grid[r][box.c0].ch = ' '
      }
      if (grid[r][box.c1].ch === '│') {
        grid[r][box.c1].ch = ' '
      }
    }
  }

  // Draw crisp 1pt internal horizontal rules (replacing '────' inside modal / stage caption)
  for (let r = 1; r < rows - 1; r++) {
    let c = 0
    while (c < cols) {
      if (grid[r][c].ch === '─') {
        const start = c
        const lineCol = hexToRgb(grid[r][c].fg || theme.border)
        while (c < cols && grid[r][c].ch === '─') {
          c++
        }
        if (c - start >= 6) {
          fillRectFast(rgb, pxW, pxH, start * cellW, r * cellH + 9 * S, c * cellW, r * cellH + 10 * S, lineCol)
          for (let k = start; k < c; k++) {
            grid[r][k].ch = ' '
          }
        }
      }
      else {
        c++
      }
    }
  }

  // 3. Paint all selected / hovered accent cards with TRUE 7pt rounded corners, curved pink left stripe,
  //    and real CSS-like vertical top/bottom padding (expanding cleanly into adjacent blank spacer rows!).
  const isRowBlank = (r: number, c0: number, c1: number) => {
    if (r <= 0 || r >= rows - 1) {
      return false
    }
    for (let c = c0; c <= c1; c++) {
      const cell = grid[r][c]
      if (cell.ch.trim().length > 0) {
        return false
      }
    }
    return true
  }
  const drawnCards: Array<{ r0: number, r1: number, c0: number, c1: number, y0: number, y1: number }> = []
  for (const card of accentCards) {
    const isInModal = Boolean(modalBox && card.r0 > modalBox.r0 && card.r1 < modalBox.r1 && card.c0 > modalBox.c0 && card.c1 < modalBox.c1)
    // Clamp right edge strictly inside the enclosing container pane so cards never cross a pane wall.
    const enclosing = boxes.find(b => card.r0 > b.r0 && card.r1 < b.r1 && card.c0 > b.c0 && card.c0 < b.c1)
    const clampedC1 = enclosing ? Math.min(card.c1, enclosing.c1 - 2) : card.c1
    const x0 = card.c0 * cellW + 1 * S
    const x1 = (clampedC1 + 1) * cellW - 1 * S
    const isSingleRow = card.r0 === card.r1 && !card.hasCaps
    const vPad = (isSingleRow ? 8 : 6) * S
    const padTop = card.hasCaps ? -7 * S : (isRowBlank(card.r0 - 1, card.c0, clampedC1) ? vPad : 0)
    const padBot = card.hasCaps ? -7 * S : (isRowBlank(card.r1 + 1, card.c0, clampedC1) ? vPad : 0)
    const y0 = card.r0 * cellH - padTop
    const y1 = (card.r1 + 1) * cellH + padBot
    const isHoverOnly = card.accentHex.toLowerCase() === theme.borderFocus.toLowerCase() && !card.hasCaps
    drawnCards.push({ r0: card.r0, r1: card.r1, c0: card.c0, c1: clampedC1, y0, y1 })
    drawRoundedCard(rgb, pxW, pxH, {
      x0,
      y0,
      x1,
      y1,
      radius: (card.hasCaps ? 8 : (card.r1 > card.r0 || padTop >= 5 * S ? 7 : 6)) * S,
      fill: hexToRgb(card.bgHex),
      border: isHoverOnly ? borderRgb : hexToRgb(card.borderHex || mixHex(card.bgHex, isInModal ? theme.muted : theme.border, 0.52)),
      borderWidth: 1.0 * S,
      borderAlpha: isHoverOnly ? 0.62 : 0.94,
      leftAccent: hexToRgb(card.accentHex),
      leftAccentWidth: (isHoverOnly ? 2.0 : 2.8) * S,
      light: theme.light,
    })

    // Strip ▎, ▔, ▁, ▕ and card-level bg from grid so nested pills remain cleanly detectable
    for (let r = card.r0; r <= card.r1; r++) {
      for (let c = card.c0; c <= clampedC1; c++) {
        const ch = grid[r][c].ch
        if (ch === '▎' || ch === '▔' || ch === '▁' || ch === '▕') {
          grid[r][c].ch = ' '
        }
        if (grid[r][c].bg?.toLowerCase() === card.bgHex.toLowerCase()) {
          grid[r][c].bg = undefined
        }
      }
    }
  }

  // 4. Paint 4-color theme swatch squares ('■■') as crisp 12x12pt Retina rounded squares with 1pt border!
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      if (grid[r][c].ch === '■' && grid[r][c + 1].ch === '■' && grid[r][c].fg === grid[r][c + 1].fg && grid[r][c].fg) {
        const swRgb = hexToRgb(grid[r][c].fg!)
        const sx0 = c * cellW + 2 * S
        const sy0 = r * cellH + 3 * S
        drawRoundedCard(rgb, pxW, pxH, {
          x0: sx0,
          y0: sy0,
          x1: sx0 + 12 * S,
          y1: sy0 + 12 * S,
          radius: 3 * S,
          fill: swRgb,
          border: theme.light ? [100, 116, 139] : [255, 255, 255],
          borderWidth: 1.0 * S,
          borderAlpha: theme.light ? 0.30 : 0.24,
          light: theme.light,
        })
        grid[r][c].ch = ' '
        grid[r][c + 1].ch = ' '
      }
    }
  }

  // 5. Automatically paint EVERY remaining pill / badge / tab / button / keycap as a crisp 2x Retina capsule
  //    with real CSS-like top/bottom & left/right padding (expanding cleanly into free adjacent pixels!).
  const dimmed = dimTheme(theme)
  const ignoredBgs = new Set([
    theme.bg.toLowerCase(),
    theme.chrome.toLowerCase(),
    theme.pane.toLowerCase(),
    dimmed.bg.toLowerCase(),
    dimmed.chrome.toLowerCase(),
    dimmed.pane.toLowerCase(),
  ])
  const isPillSpanFree = (row: number, c0: number, c1: number) => {
    if (row <= 0 || row >= rows - 1) {
      return false
    }
    for (let x = c0; x <= c1; x++) {
      const cell = grid[row][x]
      if (cell.ch.trim().length > 0) {
        return false
      }
      const cbg = cell.bg?.toLowerCase()
      if (cbg && !ignoredBgs.has(cbg)) {
        return false
      }
    }
    return true
  }
  const hasAdjacentPill = (row: number, c0: number, c1: number) => {
    if (row < 0 || row >= rows) {
      return false
    }
    for (let x = c0; x <= c1; x++) {
      const cbg = grid[row][x].bg?.toLowerCase()
      if (cbg && !ignoredBgs.has(cbg)) {
        return true
      }
    }
    return false
  }
  for (let r = 0; r < rows; r++) {
    let c = 0
    while (c < cols) {
      const cell = grid[r][c]
      const bg = cell.bg?.toLowerCase()
      if (!bg || ignoredBgs.has(bg)) {
        c++
        continue
      }
      const start = c
      let sampleFg = cell.fg
      let hasVisibleChar = cell.ch.trim().length > 0
      while (c < cols && grid[r][c].bg?.toLowerCase() === bg) {
        if (!sampleFg && grid[r][c].fg) {
          sampleFg = grid[r][c].fg
        }
        if (grid[r][c].ch.trim().length > 0) {
          hasVisibleChar = true
        }
        c++
      }
      if (!hasVisibleChar || c - start < 2) {
        continue
      }
      const pillFill = hexToRgb(bg)
      const pillBorder = sampleFg
        ? hexToRgb(mixHex(bg, sampleFg, 0.48))
        : strongBorderRgb
      const leftTouchingPill = start > 0 && Boolean(grid[r][start - 1].bg && !ignoredBgs.has(grid[r][start - 1].bg!.toLowerCase()))
      const rightTouchingPill = c < cols && Boolean(grid[r][c].bg && !ignoredBgs.has(grid[r][c].bg!.toLowerCase()))
      const paddedChromePill = chromePadding > 0 && (r === headerRow || r === footerRow)
      const leftPad = paddedChromePill && start > 0 && isPillSpanFree(r, start - 1, start - 1) ? 2 * S : 0
      const rightPad = paddedChromePill && c < cols && isPillSpanFree(r, c, c) ? 2 * S : 0
      const x0 = start * cellW + (leftTouchingPill ? 1.5 * S : 0) - leftPad
      const x1 = c * cellW - (rightTouchingPill ? 1.5 * S : 0) + rightPad
      let y0: number
      let y1: number
      if (paddedChromePill) {
        y0 = r * cellH - 2 * S
        y1 = (r + 1) * cellH + 2.5 * S
      }
      else if (r === headerRow) {
        y0 = r * cellH + 1.5 * S
        y1 = (r + 1) * cellH + 0.5 * S
      }
      else if (r === footerRow) {
        y0 = r * cellH
        y1 = (r + 1) * cellH - 1.5 * S
      }
      else {
        const parentCard = drawnCards.find(dc => r >= dc.r0 && r <= dc.r1 && start >= dc.c0 && c - 1 <= dc.c1)
        const freeAbove = isPillSpanFree(r - 1, start, c - 1)
        const freeBelow = isPillSpanFree(r + 1, start, c - 1)
        const pillAbove = !freeAbove && hasAdjacentPill(r - 1, start, c - 1)
        const pillBelow = !freeBelow && hasAdjacentPill(r + 1, start, c - 1)
        const maxPad = (parentCard ? 1.5 : 2.5) * S
        const padTop = freeAbove ? maxPad : (pillAbove ? -1 * S : 1 * S)
        const padBot = freeBelow ? maxPad : (pillBelow ? -1 * S : 1 * S)
        y0 = r * cellH - padTop
        y1 = (r + 1) * cellH + padBot
        if (parentCard && parentCard.y1 - parentCard.y0 >= 28 * S) {
          y0 = Math.max(y0, parentCard.y0 + 4.5 * S)
          y1 = Math.min(y1, parentCard.y1 - 4.5 * S)
        }
      }
      drawRoundedCard(rgb, pxW, pxH, {
        x0,
        y0,
        x1,
        y1,
        radius: ((y1 - y0) >= 21 * S ? 6 : 5) * S,
        fill: pillFill,
        border: pillBorder,
        borderWidth: 1.0 * S,
        borderAlpha: 0.86,
        light: theme.light,
      })
    }
  }

  const transparentLines = grid.map(serializeTransparentRow)
  const surface: DesktopUiSurface = {
    cols,
    rows,
    footerRow,
    pxW,
    pxH,
    rgb,
    compressed: deflateSync(rgb, { level: 1 }),
    key: cacheKey,
  }
  surfaceCache.key = cacheKey
  surfaceCache.surface = surface
  surfaceCache.lines = transparentLines
  surfaceCache.grid = grid
  return { surface, lines: overlayText(transparentLines, grid, labels) }
}
