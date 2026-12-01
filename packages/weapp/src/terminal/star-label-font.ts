import { Buffer } from 'node:buffer'
import { inflateSync } from 'node:zlib'
import { starLabelExtraGlyphs, starLabelFaces, starLabelGlyphHeight } from './star-label-font-data.js'

export interface StarLabelMask {
  width: number
  coverage: Uint8Array
}

const cachedFaces = starLabelFaces.map(({ advances, coverage }) => {
  let width = 0
  const offsets = advances.map((advance) => {
    const offset = width
    width += advance
    return offset
  })
  return { advances, coverage: inflateSync(Buffer.from(coverage, 'base64')), offsets, width }
})
const masks = new Map<string, StarLabelMask>()

export function starLabelMask(text: string, focus: boolean): StarLabelMask | undefined {
  if (!text.length || /[^\x20-\x7E…✓✗▲]/u.test(text)) {
    return undefined
  }
  const key = `${Number(focus)}:${text}`
  const cached = masks.get(key)
  if (cached) {
    return cached
  }
  const face = cachedFaces[focus ? 1 : 0]
  const glyphs = Array.from(text, char => char.charCodeAt(0) <= 126 ? char.charCodeAt(0) - 32 : 95 + starLabelExtraGlyphs.indexOf(char))
  const width = glyphs.reduce((sum, glyph) => sum + face.advances[glyph], 0)
  const coverage = new Uint8Array(width * starLabelGlyphHeight)
  let x = 0
  for (const glyph of glyphs) {
    const start = face.offsets[glyph]
    const advance = face.advances[glyph]
    for (let y = 0; y < starLabelGlyphHeight; y++) {
      const offset = y * face.width + start
      coverage.set(face.coverage.subarray(offset, offset + advance), y * width + x)
    }
    x += advance
  }
  if (masks.size >= 128) {
    masks.clear()
  }
  const mask = { width, coverage }
  masks.set(key, mask)
  return mask
}
