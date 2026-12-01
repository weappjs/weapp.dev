import type { Buffer } from 'node:buffer'
import { PassThrough } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { LOGO_SPRITE_HEIGHT, LOGO_SPRITE_WIDTH, LOGO_SPRITES } from './logo-sprites.js'

export interface CellPixels { width: number, height: number }
export type GraphicsReply = { type: 'attributes', sixel: boolean } | { type: 'cell', size: CellPixels }

// Ask for cell pixel dimensions before DA1, which reports the SIXEL attribute (4).
export const SIXEL_PROBE = '\u001B[16t\u001B[c'

const escapeCode = String.fromCharCode(27)
const report = new RegExp(`${escapeCode}\\[(?:\\?([\\d;]{1,48})c|6;(\\d{1,4});(\\d{1,4})t)`, 'g')
const reportPrefix = new RegExp(`^${escapeCode}(?:\\[(?:\\?[\\d;]{0,48}|6(?:;\\d{0,4}(?:;\\d{0,4})?)?)?)?$`)

/** Route terminal replies before readline can split their parameters into keystrokes. */
export class SixelInput extends PassThrough {
  private decoder = new StringDecoder()
  private pending = ''
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly onReport: (reply: GraphicsReply) => void) {
    super()
  }

  receive(chunk: Buffer | string) {
    clearTimeout(this.timer)
    const data = this.pending + (typeof chunk === 'string' ? chunk : this.decoder.write(chunk))
    this.pending = ''
    let start = 0
    for (const match of data.matchAll(report)) {
      const index = match.index
      if (index > start) {
        this.write(data.slice(start, index))
      }
      if (match[1] === undefined) {
        this.onReport({ type: 'cell', size: { height: Number(match[2]), width: Number(match[3]) } })
      }
      else {
        this.onReport({ type: 'attributes', sixel: match[1].split(';').slice(1).includes('4') })
      }
      start = index + match[0].length
    }
    const tail = data.slice(start)
    const escape = tail.lastIndexOf('\u001B')
    if (escape < 0 || !reportPrefix.test(tail.slice(escape))) {
      if (tail) {
        this.write(tail)
      }
      return
    }
    if (escape > 0) {
      this.write(tail.slice(0, escape))
    }
    this.pending = tail.slice(escape)
    const delay = this.pending.length <= 2 ? 50 : 120
    this.timer = setTimeout(() => {
      const pending = this.pending
      this.pending = ''
      this.timer = undefined
      // A lone Escape or a partial keyboard CSI must still reach readline.
      if (!pending.startsWith('\u001B[?')) {
        this.write(pending)
      }
    }, delay)
  }

  discard() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = ''
    this.decoder = new StringDecoder()
  }
}

function sixelRun(mask: number, count: number): string {
  const char = String.fromCharCode(63 + mask)
  return count >= 4 ? `!${count}${char}` : char.repeat(count)
}

/** Fit the existing brand sprite inside the reserved terminal cells. */
export function encodeSixelLogo(slug: string, cell: CellPixels, cols: number, rows: number): string {
  const sprite = LOGO_SPRITES[slug] || LOGO_SPRITES.weapp
  const boxWidth = cell.width * cols
  const boxHeight = cell.height * rows
  const scale = Math.min(6, Math.floor(boxWidth / LOGO_SPRITE_WIDTH), Math.floor(boxHeight / LOGO_SPRITE_HEIGHT))
  if (scale < 1) {
    return ''
  }
  const width = LOGO_SPRITE_WIDTH * scale
  const height = LOGO_SPRITE_HEIGHT * scale
  const left = Math.floor((boxWidth - width) / 2)
  const top = Math.floor((boxHeight - height) / 2)
  const palette = new Map<string, number>()
  const colors: string[] = []
  const pixels = sprite.map(row => row.map((hex) => {
    if (!hex) {
      return undefined
    }
    let index = palette.get(hex)
    if (index === undefined) {
      index = palette.size
      palette.set(hex, index)
      const rgb = [1, 3, 5].map(offset => Math.round(Number.parseInt(hex.slice(offset, offset + 2), 16) * 100 / 255))
      colors.push(`#${index};2;${rgb.join(';')}`)
    }
    return index
  }))
  const bands: string[] = []
  for (let y = 0; y < top + height; y += 6) {
    const masksByColor = new Map<number, Uint8Array>()
    for (let bit = 0; bit < 6; bit++) {
      const row = pixels[Math.floor((y + bit - top) / scale)]
      if (!row) {
        continue
      }
      row.forEach((index, x) => {
        if (index === undefined) {
          return
        }
        let masks = masksByColor.get(index)
        if (!masks) {
          masks = new Uint8Array(LOGO_SPRITE_WIDTH)
          masksByColor.set(index, masks)
        }
        masks[x] |= 1 << bit
      })
    }
    const planes: string[] = []
    for (const [index, masks] of masksByColor) {
      let plane = `#${index}${sixelRun(0, left)}`
      for (let x = 0; x < masks.length;) {
        const start = x++
        while (x < masks.length && masks[x] === masks[start]) {
          x++
        }
        plane += sixelRun(masks[start], (x - start) * scale)
      }
      planes.push(plane)
    }
    bands.push(planes.join('$'))
  }
  return `\u001BP0;1q"1;1;${left + width};${top + height}${colors.join('')}${bands.join('-')}\u001B\\`
}
