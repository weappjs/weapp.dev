import type { StarLabelMask } from './star-label-font.js'
import { Buffer } from 'node:buffer'
import { deflateSync } from 'node:zlib'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { sanitize } from '../shared.js'
import { starLabelFontSize, starLabelGlyphHeight } from './star-label-font-data.js'
import { starLabelMask } from './star-label-font.js'
import { clipEllipsis, hexToRgb } from './theme.js'

export interface StarNodePosition {
  index: number
  /** Normalized horizontal coordinate in [0, 1] across the stage box. */
  nx: number
  /** Normalized vertical coordinate in [0, 1] across the stage box. */
  ny: number
  depth: number
  isFocus: boolean
}

export interface StarAtlasLayout {
  rxNorm: number
  ryNorm: number
  cxNorm: number
  cyNorm: number
  stars: StarNodePosition[]
}

export interface StarAtlasRenderParams {
  cols: number
  rows: number
  time: number
  focus: number
  nodeCount: number
  palette: readonly string[]
  bgHex: string
  borderHex: string
  paneDeepHex: string
  light?: boolean
  protocolBadgeLen?: number
  labels?: readonly string[]
  labelHex?: string
}

function hash(n: number): number {
  let x = Math.imul(n, 0x9E3779B1) >>> 0
  x = Math.imul(x ^ (x >>> 16), 0x7FEB352D) >>> 0
  x = Math.imul(x ^ (x >>> 15), 0x846CA68B) >>> 0
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

const DUST = Array.from({ length: 34 }, (_, i) => ({
  ux: hash(i * 17 + 3),
  uy: hash(i * 31 + 11),
  phase: hash(i * 43 + 7) * Math.PI * 2,
  size: i % 6 === 0 ? 1.85 : 1.25,
}))

const TILT = -0.14
const COS_T = Math.cos(TILT)
const SIN_T = Math.sin(TILT)

/** Compute exact normalized [0,1]x[0,1] star positions shared across Retina canvas & fallback renderers. */
export function computeStarAtlasLayout(time: number, focus: number, nodeCount: number): StarAtlasLayout {
  const cxNorm = 0.5
  const cyNorm = 0.49
  const rxNorm = 0.34
  const ryNorm = 0.37
  const count = Math.max(1, nodeCount)
  const activeIdx = focus >= 0 ? ((Math.round(focus) % count) + count) % count : 0
  const stars: StarNodePosition[] = []
  for (let i = 0; i < count; i++) {
    const ang = (i - Math.max(0, focus)) * ((Math.PI * 2) / count) + 0.36 + time * 0.24
    const lx = Math.cos(ang) * rxNorm
    const ly = Math.sin(ang) * ryNorm
    const nx = cxNorm + lx * COS_T - ly * SIN_T * 0.55
    const ny = cyNorm + lx * SIN_T * 0.42 + ly * COS_T
    const depth = (Math.sin(ang) + 1) * 0.5
    stars.push({ index: i, nx, ny, depth, isFocus: i === activeIdx })
  }
  return { rxNorm, ryNorm, cxNorm, cyNorm, stars }
}

export function placeStarLabels(layout: StarAtlasLayout, labels: readonly string[], cols: number, rows: number) {
  const stars = [...layout.stars].sort((a, b) => Number(b.isFocus) - Number(a.isFocus) || b.depth - a.depth)
  return stars.flatMap((star) => {
    const label = sanitize(labels[star.index] || '')
    const anchor = Math.floor(star.nx * cols)
    const gap = star.isFocus ? 3 : 2
    const leftEnd = anchor - gap + 1
    const rightStart = anchor + gap
    const leftSpace = leftEnd - 1
    const rightSpace = cols - 1 - rightStart
    let onRight = star.nx >= layout.cxNorm
    if (stringWidth(label) > (onRight ? rightSpace : leftSpace)) {
      onRight = rightSpace > leftSpace
    }
    const text = clipEllipsis(label, onRight ? rightSpace : leftSpace)
    const col = onRight ? rightStart : leftEnd - stringWidth(text)
    const row = Math.max(1, Math.min(rows - 2, Math.floor(star.ny * rows)))
    return text ? [{ row, col, text, isFocus: star.isFocus }] : []
  })
}

interface StaticLayerCache {
  key: string
  pxW: number
  pxH: number
  rgb: Uint8Array
  compressed: Uint8Array
}

let staticCache: StaticLayerCache | null = null
let dynamicScratch: Uint8Array | null = null

function blendRgb(buf: Uint8Array, pxW: number, pxH: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || x >= pxW || y < 0 || y >= pxH || a <= 0.004) {
    return
  }
  const idx = (y * pxW + x) * 3
  const alpha = a >= 1 ? 1 : a
  const inv = 1 - alpha
  buf[idx] = Math.round(buf[idx] * inv + r * alpha)
  buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * alpha)
  buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * alpha)
}

/** Straight-alpha Porter-Duff source-over compositing onto transparent RGBA buffer (Kitty f=32). */
function blendRgba(buf: Uint8Array, pxW: number, pxH: number, x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || x >= pxW || y < 0 || y >= pxH || a <= 0.004) {
    return
  }
  const idx = (y * pxW + x) * 4
  const srcA = a >= 1 ? 1 : a
  const dstAlphaByte = buf[idx + 3]
  if (dstAlphaByte === 0) {
    buf[idx] = r
    buf[idx + 1] = g
    buf[idx + 2] = b
    buf[idx + 3] = Math.round(srcA * 255)
    return
  }
  const dstA = dstAlphaByte / 255
  const invSrc = 1 - srcA
  const outA = srcA + dstA * invSrc
  const dstW = dstA * invSrc
  buf[idx] = Math.round((r * srcA + buf[idx] * dstW) / outA)
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstW) / outA)
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstW) / outA)
  buf[idx + 3] = Math.round(outA * 255)
}

function drawStarLabel(buf: Uint8Array, pxW: number, pxH: number, mask: StarLabelMask, x: number, y: number, scale: number, rgb: readonly [number, number, number]): void {
  const width = mask.width * scale
  const height = starLabelGlyphHeight * scale
  const left = Math.max(6, Math.min(pxW - width - 6, x - width / 2))
  const top = Math.min(pxH - height - 6, y + 6)
  const [r, g, b] = rgb
  const at = (sx: number, sy: number) => sx < 0 || sx >= mask.width || sy < 0 || sy >= starLabelGlyphHeight
    ? 0
    : mask.coverage[sy * mask.width + sx]

  for (let py = Math.floor(top); py < Math.ceil(top + height); py++) {
    const sy = (py + 0.5 - top) / scale - 0.5
    const y0 = Math.floor(sy)
    const fy = sy - y0
    for (let px = Math.floor(left); px < Math.ceil(left + width); px++) {
      const sx = (px + 0.5 - left) / scale - 0.5
      const x0 = Math.floor(sx)
      const fx = sx - x0
      const upper = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx
      const lower = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx
      blendRgba(buf, pxW, pxH, px, py, r, g, b, (upper * (1 - fy) + lower * fy) / 255)
    }
  }
}

function fillCircleAA(buf: Uint8Array, pxW: number, pxH: number, cx: number, cy: number, radius: number, rgb: readonly [number, number, number], alpha: number): void {
  const x0 = Math.max(0, Math.floor(cx - radius - 1))
  const x1 = Math.min(pxW - 1, Math.ceil(cx + radius + 1))
  const y0 = Math.max(0, Math.floor(cy - radius - 1))
  const y1 = Math.min(pxH - 1, Math.ceil(cy + radius + 1))
  const [r, g, b] = rgb
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx
      const dist = Math.hypot(dx, dy)
      if (dist >= radius + 0.9) {
        continue
      }
      const cov = dist <= radius - 0.5 ? 1 : Math.max(0, Math.min(1, radius + 0.5 - dist))
      blendRgba(buf, pxW, pxH, x, y, r, g, b, alpha * cov)
    }
  }
}

function fillRadialGlow(buf: Uint8Array, pxW: number, pxH: number, cx: number, cy: number, radius: number, rgb: readonly [number, number, number], peakAlpha: number): void {
  const x0 = Math.max(0, Math.floor(cx - radius))
  const x1 = Math.min(pxW - 1, Math.ceil(cx + radius))
  const y0 = Math.max(0, Math.floor(cy - radius))
  const y1 = Math.min(pxH - 1, Math.ceil(cy + radius))
  const [r, g, b] = rgb
  const invR = 1 / Math.max(1, radius)
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - cy) * invR
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) * invR
      const d2 = dx * dx + dy * dy
      if (d2 >= 1) {
        continue
      }
      const falloff = 1 - Math.sqrt(d2)
      blendRgba(buf, pxW, pxH, x, y, r, g, b, peakAlpha * falloff * falloff)
    }
  }
}

function drawDashedLineAA(
  buf: Uint8Array,
  pxW: number,
  pxH: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  dashPx: number,
  gapPx: number,
  colorAt: (t: number) => readonly [number, number, number, number],
  thickness = 1.0,
): void {
  const dx = x1 - x0
  const dy = y1 - y0
  const len = Math.hypot(dx, dy)
  if (len < 1) {
    return
  }
  const period = dashPx + gapPx
  const step = 0.75
  const r = thickness * 0.72
  for (let d = 0; d <= len; d += step) {
    const mod = d % period
    if (mod > dashPx) {
      continue
    }
    const t = d / len
    const [cr, cg, cb, ca] = colorAt(t)
    const px = x0 + dx * t
    const py = y0 + dy * t
    const ix = Math.floor(px)
    const iy = Math.floor(py)
    const fx = px - ix
    const fy = py - iy
    blendRgba(buf, pxW, pxH, ix, iy, cr, cg, cb, ca * (1 - fx) * (1 - fy) * r)
    blendRgba(buf, pxW, pxH, ix + 1, iy, cr, cg, cb, ca * fx * (1 - fy) * r)
    blendRgba(buf, pxW, pxH, ix, iy + 1, cr, cg, cb, ca * (1 - fx) * fy * r)
    blendRgba(buf, pxW, pxH, ix + 1, iy + 1, cr, cg, cb, ca * fx * fy * r)
  }
}

function drawLineH(buf: Uint8Array, pxW: number, pxH: number, x0: number, x1: number, y: number, rgb: readonly [number, number, number], alpha: number): void {
  const [r, g, b] = rgb
  const start = Math.max(0, Math.min(x0, x1))
  const end = Math.min(pxW - 1, Math.max(x0, x1))
  for (let x = start; x <= end; x++) {
    blendRgb(buf, pxW, pxH, x, y, r, g, b, alpha)
  }
}

function drawLineV(buf: Uint8Array, pxW: number, pxH: number, x: number, y0: number, y1: number, rgb: readonly [number, number, number], alpha: number): void {
  const [r, g, b] = rgb
  const start = Math.max(0, Math.min(y0, y1))
  const end = Math.min(pxH - 1, Math.max(y0, y1))
  for (let y = start; y <= end; y++) {
    blendRgb(buf, pxW, pxH, x, y, r, g, b, alpha)
  }
}

function buildStaticLayer(
  pxW: number,
  pxH: number,
  cols: number,
  rows: number,
  bgHex: string,
  borderHex: string,
  paneDeepHex: string,
  c1: readonly [number, number, number],
  c2: readonly [number, number, number],
  light: boolean,
  protocolBadgeLen: number,
): StaticLayerCache {
  const key = `${pxW}x${pxH}:${cols}x${rows}:${bgHex}:${borderHex}:${paneDeepHex}:${c1.join(',')}:${c2.join(',')}:${light ? 1 : 0}:${protocolBadgeLen}`
  if (staticCache && staticCache.key === key) {
    return staticCache
  }

  const rgb = new Uint8Array(pxW * pxH * 3)
  const [bgR, bgG, bgB] = hexToRgb(bgHex)
  const cx = pxW * 0.5
  const cy = pxH * 0.49
  const rx = pxW * 0.34
  const nebR = rx * 1.05
  const nebBoost = light ? 0.08 : 0.19
  const midBoost = light ? 0.03 : 0.055
  const hubGlowR = Math.min(pxW, pxH) * 0.22

  for (let y = 0; y < pxH; y++) {
    const dy = (y + 0.5 - cy) * 1.15
    const rowOff = y * pxW * 3
    for (let x = 0; x < pxW; x++) {
      const dx = x + 0.5 - cx
      const dist = Math.hypot(dx, dy)
      let r = bgR
      let g = bgG
      let b = bgB
      if (dist < nebR) {
        const u = dist / nebR
        const w1 = u < 0.58 ? (1 - u / 0.58) : 0
        const a1 = nebBoost * w1 * w1
        const w2 = 1 - u
        const a2 = midBoost * w2 * w2
        r = r * (1 - a1) + c1[0] * a1
        g = g * (1 - a1) + c1[1] * a1
        b = b * (1 - a1) + c1[2] * a1
        r = r * (1 - a2) + c2[0] * a2
        g = g * (1 - a2) + c2[1] * a2
        b = b * (1 - a2) + c2[2] * a2
        if (dist < hubGlowR) {
          const hw = 1 - dist / hubGlowR
          const ha = (light ? 0.05 : 0.11) * hw * hw
          r = r * (1 - ha) + c1[0] * ha
          g = g * (1 - ha) + c1[1] * ha
          b = b * (1 - ha) + c1[2] * ha
        }
      }
      const idx = rowOff + x * 3
      rgb[idx] = Math.round(r)
      rgb[idx + 1] = Math.round(g)
      rgb[idx + 2] = Math.round(b)
    }
  }

  // Crisp 1px optical 4-corner reticles
  const m = 13
  const arm = 15
  const retAlpha = light ? 0.34 : 0.32
  drawLineH(rgb, pxW, pxH, m, m + arm, m, c1, retAlpha)
  drawLineV(rgb, pxW, pxH, m, m, m + arm, c1, retAlpha)
  drawLineH(rgb, pxW, pxH, pxW - 1 - m - arm, pxW - 1 - m, m, c1, retAlpha)
  drawLineV(rgb, pxW, pxH, pxW - 1 - m, m, m + arm, c1, retAlpha)
  drawLineH(rgb, pxW, pxH, m, m + arm, pxH - 1 - m, c1, retAlpha)
  drawLineV(rgb, pxW, pxH, m, pxH - 1 - m - arm, pxH - 1 - m, c1, retAlpha)
  if (protocolBadgeLen <= 0) {
    drawLineH(rgb, pxW, pxH, pxW - 1 - m - arm, pxW - 1 - m, pxH - 1 - m, c1, retAlpha)
    drawLineV(rgb, pxW, pxH, pxW - 1 - m, pxH - 1 - m - arm, pxH - 1 - m, c1, retAlpha)
  }
  else {
    const cellW = pxW / Math.max(1, cols)
    const cellH = pxH / Math.max(1, rows)
    const badgeRow = rows >= 10 ? rows - 2 : rows - 1
    const boxX0 = Math.max(8, Math.round((cols - 3 - protocolBadgeLen) * cellW) - 10)
    const boxX1 = Math.min(pxW - 8, Math.round((cols - 3) * cellW) + 10)
    const boxY0 = Math.max(6, Math.round(badgeRow * cellH) - 4)
    const boxY1 = Math.min(pxH - 4, Math.round((badgeRow + 1) * cellH) + 4)
    const deepRgb = hexToRgb(paneDeepHex)
    const borderRgb = hexToRgb(borderHex)
    const cxBox = (boxX0 + boxX1) * 0.5
    const cyBox = (boxY0 + boxY1) * 0.5
    const hw = (boxX1 - boxX0) * 0.5
    const hh = (boxY1 - boxY0) * 0.5
    const rad = Math.min(5, hw * 0.45, hh * 0.45)
    for (let y = Math.max(0, boxY0 - 1); y <= Math.min(pxH - 1, boxY1 + 1); y++) {
      for (let x = Math.max(0, boxX0 - 1); x <= Math.min(pxW - 1, boxX1 + 1); x++) {
        const qx = Math.abs(x + 0.5 - cxBox) - (hw - rad)
        const qy = Math.abs(y + 0.5 - cyBox) - (hh - rad)
        const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad
        if (d > 0.75) {
          continue
        }
        const cov = Math.max(0, Math.min(1, 0.5 - d))
        blendRgb(rgb, pxW, pxH, x, y, deepRgb[0], deepRgb[1], deepRgb[2], cov * 0.88)
        const innerCov = Math.max(0, Math.min(1, 0.5 - (d + 1.0)))
        const stroke = Math.max(0, cov - innerCov)
        if (stroke > 0.004) {
          blendRgb(rgb, pxW, pxH, x, y, borderRgb[0], borderRgb[1], borderRgb[2], stroke * 0.82)
        }
      }
    }
  }

  staticCache = {
    key,
    pxW,
    pxH,
    rgb,
    compressed: deflateSync(rgb, { level: 1 }),
  }
  return staticCache
}

export interface RenderedStarAtlasLayers {
  pxW: number
  pxH: number
  staticKey: string
  staticRgb: Uint8Array
  staticCompressed: Uint8Array
  dynamicRgba: Uint8Array
  dynamicCompressed: Uint8Array
  layout: StarAtlasLayout
  fallbackLabels: string[]
}

/**
 * Dual-layer Retina Star-Atlas Renderer (702x320):
 * - Static layer (z=-2, RGB24): radial nebula + reticles + badge box, cached & transmitted ONCE!
 * - Dynamic layer (z=-1, transparent RGBA): orbits, chords, tether, glowing orbs and their labels.
 */
export function renderStarAtlasLayers(params: StarAtlasRenderParams): RenderedStarAtlasLayers {
  const { cols, rows, time, focus, nodeCount, palette, bgHex, borderHex, paneDeepHex, light = false, protocolBadgeLen = 0 } = params
  // 20/9 ≈ 2.22 aspect ratio matches Ghostty Retina JetBrains Mono cells at true HiDPI clarity!
  const pxW = Math.min(720, Math.max(360, cols * 9))
  const pxH = Math.min(336, Math.max(160, rows * 20))

  const c0 = hexToRgb(palette[0] || '#f472b6')
  const c1 = hexToRgb(palette[1] || '#a78bfa')
  const c2 = hexToRgb(palette[2] || '#60a5fa')
  const c3 = hexToRgb(palette[3] || '#4ade80')
  const palRgb = [c0, c1, c2, c3] as const

  const staticLayer = buildStaticLayer(pxW, pxH, cols, rows, bgHex, borderHex, paneDeepHex, c1, c2, light, protocolBadgeLen)

  const byteLen = pxW * pxH * 4
  if (!dynamicScratch || dynamicScratch.length !== byteLen) {
    dynamicScratch = new Uint8Array(byteLen)
  }
  else {
    dynamicScratch.fill(0)
  }
  const buf = dynamicScratch

  const layout = computeStarAtlasLayout(time, focus, nodeCount)
  const cx = layout.cxNorm * pxW
  const cy = layout.cyNorm * pxH
  const rx = layout.rxNorm * pxW
  const ry = layout.ryNorm * pxH

  // 1. Calm deep-space twinkling micro-dust
  for (let i = 0; i < DUST.length; i++) {
    const d = DUST[i]
    const px = 18 + d.ux * (pxW - 36)
    const py = 16 + d.uy * (pxH - 32)
    if (Math.hypot((px - cx) / (pxW * 0.16), (py - cy) / (pxH * 0.24)) < 1) {
      continue
    }
    const alpha = (light ? 0.28 : 0.20) + 0.24 * (0.5 + 0.5 * Math.sin(time * 1.1 + d.phase))
    fillCircleAA(buf, pxW, pxH, px, py, d.size, i % 2 === 0 ? c2 : c1, alpha)
  }

  // 2. Counter-tilted inner astrolabe ring (+0.19 rad)
  const cosIn = Math.cos(0.19)
  const sinIn = Math.sin(0.19)
  const innerDots = 80
  for (let i = 0; i < innerDots; i++) {
    const a = (i / innerDots) * Math.PI * 2 - time * 0.08
    const lx = Math.cos(a) * rx * 0.74
    const ly = Math.sin(a) * ry * 0.70
    const ix = cx + lx * cosIn - ly * sinIn * 0.55
    const iy = cy + lx * sinIn * 0.42 + ly * cosIn
    fillCircleAA(buf, pxW, pxH, ix, iy, 1.1, c1, light ? 0.26 : 0.22)
  }

  // 3. Primary 3D tilted outer orbit (96 crisp micro-dots with depth luminance)
  const ringDots = 96
  for (let i = 0; i < ringDots; i++) {
    const a = (i / ringDots) * Math.PI * 2 + time * 0.05
    const lx = Math.cos(a) * rx
    const ly = Math.sin(a) * ry
    const ox = cx + lx * COS_T - ly * SIN_T * 0.55
    const oy = cy + lx * SIN_T * 0.42 + ly * COS_T
    const depth = (Math.sin(a) + 1) * 0.5
    const alpha = (light ? 0.26 : 0.17) + depth * (light ? 0.40 : 0.36)
    fillCircleAA(buf, pxW, pxH, ox, oy, 1.25, i % 2 === 0 ? c2 : c0, alpha)
  }

  // 4. Delicate dashed constellation polygon chords + glowing gradient tether beam
  const starsPx = layout.stars.map(st => ({
    ...st,
    x: st.nx * pxW,
    y: st.ny * pxH,
  }))
  for (let i = 0; i < starsPx.length; i++) {
    const a = starsPx[i]
    const b = starsPx[(i + 1) % starsPx.length]
    const hot = a.isFocus || b.isFocus
    const col = hot ? c0 : c2
    const alpha = hot ? (light ? 0.50 : 0.40) : (light ? 0.24 : 0.17)
    drawDashedLineAA(buf, pxW, pxH, a.x, a.y, b.x, b.y, 3.6, 6.4, () => [col[0], col[1], col[2], alpha], 1.25)

    if (a.isFocus) {
      const sx = cx + (a.x - cx) * 0.30
      const sy = cy + (a.y - cy) * 0.30
      drawDashedLineAA(
        buf,
        pxW,
        pxH,
        sx,
        sy,
        a.x,
        a.y,
        5.0,
        4.6,
        (u) => {
          const r = c1[0] + (c0[0] - c1[0]) * u
          const g = c1[1] + (c0[1] - c1[1]) * u
          const bl = c1[2] + (c0[2] - c1[2]) * u
          const al = 0.14 + u * 0.84
          return [r, g, bl, al]
        },
        1.5,
      )
    }
  }

  // Draw glowing stars back-to-front so the closest nodes stay visible.
  const sorted = [...starsPx].sort((a, b) => a.depth - b.depth)
  for (const st of sorted) {
    const col = st.isFocus ? c0 : palRgb[(st.index + 1) % palRgb.length]
    const alpha = st.isFocus ? 1 : 0.50 + st.depth * 0.46
    if (st.isFocus) {
      fillRadialGlow(buf, pxW, pxH, st.x, st.y, 22, col, light ? 0.44 : 0.66)
      const flareH = 13
      const flareV = 10
      for (let d = -flareH; d <= flareH; d++) {
        const fall = 1 - Math.abs(d) / (flareH + 1)
        blendRgba(buf, pxW, pxH, Math.round(st.x + d), Math.round(st.y), col[0], col[1], col[2], 0.86 * fall)
      }
      for (let d = -flareV; d <= flareV; d++) {
        const fall = 1 - Math.abs(d) / (flareV + 1)
        blendRgba(buf, pxW, pxH, Math.round(st.x), Math.round(st.y + d), col[0], col[1], col[2], 0.86 * fall)
      }
      fillCircleAA(buf, pxW, pxH, st.x, st.y, 4.4, col, 0.98)
      fillCircleAA(buf, pxW, pxH, st.x, st.y, 1.9, [255, 232, 246], 0.78)
    }
    else {
      fillRadialGlow(buf, pxW, pxH, st.x, st.y, 7.5, col, alpha * 0.34)
      fillCircleAA(buf, pxW, pxH, st.x, st.y, 2.5 + st.depth * 1.2, col, alpha)
    }
  }

  const fallbackLabels: string[] = []
  const labelColor = hexToRgb(params.labelHex || '#edf2ff')
  const fontSize = Math.max(11, Math.min(16, pxH / rows * 0.9))
  const labelScale = fontSize / starLabelFontSize
  for (const star of sorted) {
    const text = clipEllipsis(sanitize(params.labels?.[star.index] || ''), Math.min(24, Math.max(14, Math.floor(cols / 3))))
    if (!text) {
      continue
    }
    const mask = starLabelMask(text, star.isFocus)
    if (!mask) {
      fallbackLabels[star.index] = text
      continue
    }
    drawStarLabel(buf, pxW, pxH, mask, star.x, star.y, labelScale, star.isFocus ? c0 : labelColor)
  }

  return {
    pxW,
    pxH,
    staticKey: staticLayer.key,
    staticRgb: staticLayer.rgb,
    staticCompressed: staticLayer.compressed,
    dynamicRgba: buf,
    dynamicCompressed: deflateSync(buf, { level: 1 }),
    layout,
    fallbackLabels,
  }
}

/** Encode zlib-compressed RGB24 (f=24) or RGBA32 (f=32) as Kitty Graphics APC chunks. */
export function encodeKittyCompressed(
  compressed: Uint8Array,
  options: { format: 24 | 32, pxW: number, pxH: number, cols: number, rows: number, id: number, zIndex: number },
): string {
  const encoded = Buffer.from(compressed).toString('base64')
  const chunkSize = 4096
  const chunks: string[] = []
  for (let offset = 0; offset < encoded.length; offset += chunkSize) {
    const slice = encoded.slice(offset, offset + chunkSize)
    const more = offset + chunkSize < encoded.length ? 1 : 0
    const header = offset === 0
      ? `a=T,f=${options.format},o=z,s=${options.pxW},v=${options.pxH},i=${options.id},p=${options.id},c=${options.cols},r=${options.rows},C=1,z=${options.zIndex},q=2,m=${more}`
      : `m=${more}`
    chunks.push(`\u001B_G${header};${slice}\u001B\\`)
  }
  return chunks.join('')
}
