import type { Buffer } from 'node:buffer'
import type { EventEmitter } from 'node:events'
import type { Key } from 'node:readline'
import type { CliContext, CliInput, CliOutput } from '../types.js'
import type { GraphicsProtocol } from './graphics.js'
import type { CellPixels, GraphicsReply } from './sixel.js'
import type { DesktopUiSurface } from './ui-surface-raster.js'
import process from 'node:process'
import { emitKeypressEvents } from 'node:readline'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'
import { asciiTerminalLine, usesAsciiGlyphs } from './glyphs.js'
import { canProbeSixel, clearKittyGraphics, detectGraphicsProtocol, encodeInlineLogo, supportsSyncOutput, SYNC_BEGIN, SYNC_END } from './graphics.js'
import { encodeSixelLogo, SIXEL_PROBE, SixelInput } from './sixel.js'
import { encodeKittyCompressed } from './star-atlas-raster.js'

// Node's type declaration requires a full readline Interface, while its decoder
// only reads escapeCodeTimeout here. Keep the runtime option on this API boundary.
const emitTerminalKeypressEvents = emitKeypressEvents as unknown as (input: CliInput, options: { escapeCodeTimeout: number }) => void
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function graphemes(value: string): string[] {
  return Array.from(segmenter.segment(value), ({ segment }) => segment)
}

export function clipLine(value: unknown, columns: number): string {
  let output = ''
  let width = 0
  let inOsc8 = false
  const escape = String.fromCharCode(27)
  const tokens = (String(value).match(new RegExp(`${escape}\\[[\\d;]*m|${escape}\\]8;;[^${escape}]*${escape}\\\\|[^${escape}]+`, 'gu')) || [])
    .flatMap(token => token.startsWith('\u001B[') || token.startsWith('\u001B]8;;') ? [token] : graphemes(token))
  for (const token of tokens) {
    if (token.startsWith('\u001B]8;;')) {
      inOsc8 = token !== '\u001B]8;;\u001B\\'
      output += token
      continue
    }
    if (token.startsWith('\u001B[')) {
      output += token
      continue
    }
    const size = stringWidth(token)
    if (width + size > columns) {
      break
    }
    output += token
    width += size
  }
  return `${output}${inOsc8 ? '\u001B]8;;\u001B\\' : ''}${output.includes('\u001B[') ? '\u001B[0m' : ''}`
}

export function padLine(value: string, columns: number): string {
  const clipped = clipLine(value, columns)
  return `${clipped}${' '.repeat(Math.max(0, columns - stringWidth(clipped)))}`
}

export interface InlineOverlay {
  slug: string
  row: number
  col: number
  cols: number
  rows: number
}

export interface StageBackdrop {
  row: number
  col: number
  cols: number
  rows: number
  pxW: number
  pxH: number
  staticKey: string
  staticRgb: Uint8Array
  staticCompressed: Uint8Array
  dynamicKey: string
  dynamicRgba: Uint8Array
  dynamicCompressed: Uint8Array
}

export interface MouseEvent {
  action: 'click' | 'release' | 'move' | 'scroll-up' | 'scroll-down' | 'other'
  button: number
  col: number
  row: number
}

export type TerminalFinish<T = number> = (value?: T | number) => void
export type TerminalFrame = readonly string[] | (() => readonly string[])
export interface TerminalController<T = number> {
  start?: (finish: TerminalFinish<T>, session: TerminalSession) => void
  key?: (value: string, key: Key, finish: TerminalFinish<T>, session: TerminalSession) => void | Promise<unknown>
  mouse?: (event: MouseEvent, finish: TerminalFinish<T>, session: TerminalSession) => void | Promise<unknown>
  resize?: (finish: TerminalFinish<T>, session: TerminalSession) => void
  render?: (session: TerminalSession) => void
  tick?: (finish: TerminalFinish<T>, session: TerminalSession) => void | boolean
  cancel?: (reason: unknown) => void
  interval?: number
}
interface TerminalSessionOptions {
  alternateScreen?: boolean
  inlineImages?: boolean
  signals?: Pick<EventEmitter, 'on' | 'removeListener'>
}

/** One input owner and one paced, backpressure-aware output queue. */
export class TerminalSession {
  readonly ctx: CliContext
  readonly input: CliInput
  readonly output: CliOutput
  readonly signals: Pick<EventEmitter, 'on' | 'removeListener'>
  readonly alternateScreen: boolean
  readonly asciiGlyphs: boolean
  private readonly inlineImages: boolean
  readonly timers: Set<ReturnType<typeof setTimeout>>
  readonly wasRaw: boolean
  readonly wasPaused: boolean
  closed: boolean
  started: boolean
  suspended: boolean
  lines: string[]
  private rawLines: string[]
  private lastWidth: number
  pending: TerminalFrame | null
  lastFlush: number
  blocked: boolean
  reset: boolean
  externalInterrupt?: (signal: 'SIGINT' | 'SIGTERM') => boolean
  private overlay?: InlineOverlay
  private renderedOverlayKey = ''
  private sixelInput?: SixelInput
  private sixelCell?: CellPixels
  private sixelProbe?: { timer: ReturnType<typeof setTimeout>, advertised?: boolean, cell?: CellPixels }
  private probeAgain = false
  private sixelOverlay?: { key: string, data: string }
  private graphicsChanged?: () => void
  private stageBackdrop?: StageBackdrop
  private renderedStaticBackdropKey = ''
  private renderedDynamicBackdropKey = ''
  private activeBackdropId: 0 | 2 | 3 = 0
  private desktopSurface?: DesktopUiSurface
  private renderedDesktopKey = ''
  private activeDesktopId: 0 | 5 | 6 = 0
  private cursorPos?: { row: number, col: number }
  private renderedCursorKey = ''
  private readingMouse = false
  private mouseBuffer = ''
  private mouseEnabled = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private drainListener: (() => void) | null = null
  private interruptListener?: () => void
  private terminateListener?: () => void
  private keyListener: (value: string, key?: Key) => void = () => {}
  private resizeListener: () => void = () => {}
  private failure?: (error: unknown) => void

  constructor(ctx: CliContext, { alternateScreen = true, inlineImages = false, signals = process }: TerminalSessionOptions = {}) {
    this.ctx = ctx
    this.input = ctx.stdin
    this.output = ctx.stdout
    this.signals = signals
    this.alternateScreen = alternateScreen
    this.asciiGlyphs = usesAsciiGlyphs()
    this.inlineImages = inlineImages
    this.timers = new Set()
    this.closed = false
    this.started = false
    this.suspended = false
    this.wasRaw = Boolean(this.input.isRaw)
    this.wasPaused = 'readableFlowing' in this.input ? this.input.readableFlowing !== true : (this.input.isPaused?.() ?? true)
    this.lines = []
    this.rawLines = []
    this.lastWidth = 0
    this.pending = null
    this.lastFlush = -Infinity
    this.blocked = false
    this.reset = true
  }

  dimensions() {
    return {
      // Leave the final column free so writing a full row cannot wrap the terminal.
      width: Math.max(1, (this.output.columns || 80) - 1),
      height: Math.max(1, this.output.rows || 24),
    }
  }

  get graphicsProtocol(): GraphicsProtocol {
    return this.sixelCell ? 'sixel' : detectGraphicsProtocol(process.env, this.ctx.color)
  }

  private readonly readSixelInput = (chunk: Buffer | string) => this.sixelInput?.receive(chunk)

  private requestSixelSupport() {
    if (!this.sixelInput) {
      return
    }
    if (this.sixelProbe) {
      this.probeAgain = true
      return
    }
    this.sixelProbe = { timer: this.timeout(() => this.cancelSixelProbe(), 350) }
    this.output.write(SIXEL_PROBE)
  }

  private cancelSixelProbe() {
    if (this.sixelProbe) {
      clearTimeout(this.sixelProbe.timer)
      this.timers.delete(this.sixelProbe.timer)
      this.sixelProbe = undefined
    }
    this.probeAgain = false
  }

  private finishSixelProbe() {
    const probe = this.sixelProbe
    const retry = this.probeAgain
    this.cancelSixelProbe()
    if (retry) {
      this.requestSixelSupport()
    }
    else if (probe?.advertised && probe.cell) {
      this.sixelCell = probe.cell
      this.graphicsChanged?.()
    }
  }

  private receiveGraphicsReport(reply: GraphicsReply) {
    const probe = this.sixelProbe
    if (!probe) {
      return
    }
    if (reply.type === 'attributes') {
      probe.advertised = reply.sixel
    }
    else if (reply.size.width >= 2 && reply.size.height >= 3 && reply.size.width <= 128 && reply.size.height <= 128) {
      probe.cell = reply.size
    }
    if (probe.advertised === false || (probe.advertised && probe.cell)) {
      this.finishSixelProbe()
    }
  }

  render(frame: TerminalFrame) {
    if (this.closed) {
      return
    }
    // Keep only the latest request. Its layout is evaluated after pacing and
    // backpressure gates, using the dimensions at the time it is displayed.
    this.pending = frame
    this.schedule()
  }

  private frameIntervalMs(): number {
    if (this.stageBackdrop && this.graphicsProtocol === 'kitty') {
      // Sparse transparent Retina RGBA layer (~9 KB, ~3-4 chunks, <0.5ms) glides smoothly at 45-60fps!
      return 20
    }
    if (supportsSyncOutput(process.env, this.ctx.color)) {
      return 16
    }
    if (this.ctx.color && this.output.isTTY && !process.env.CI) {
      return 33
    }
    return 50
  }

  schedule() {
    if (!this.started || this.closed || this.suspended || this.blocked || this.flushTimer || !this.pending) {
      return
    }
    const delay = Math.max(0, this.frameIntervalMs() - (performance.now() - this.lastFlush))
    if (delay === 0) {
      this.flush()
      return
    }
    this.flushTimer = this.timeout(() => {
      this.flushTimer = null
      this.flush()
    }, delay)
  }

  flush() {
    try {
      this.writeFrame()
    }
    catch (error) {
      if (this.failure) {
        this.failure(error)
      }
      else {
        throw error
      }
    }
  }

  setOverlay(overlay?: InlineOverlay) {
    this.overlay = overlay
  }

  setStageBackdrop(backdrop?: StageBackdrop) {
    this.stageBackdrop = backdrop
  }

  setDesktopSurface(surface?: DesktopUiSurface) {
    this.desktopSurface = surface
  }

  setCursor(pos?: { row: number, col: number }) {
    this.cursorPos = pos
  }

  writeFrame() {
    if (this.closed || this.suspended || this.blocked || !this.pending) {
      return
    }
    const frameStart = performance.now()
    const frame = this.pending
    this.pending = null
    const { width, height } = this.dimensions()
    const rawNext = (typeof frame === 'function' ? frame() : frame).slice(0, height)
    const sameWidth = !this.reset && this.lastWidth === width
    const next: string[] = Array.from({ length: rawNext.length })
    for (let row = 0; row < rawNext.length; row++) {
      next[row] = sameWidth && this.rawLines[row] === rawNext[row] && row < this.lines.length
        ? this.lines[row]
        : clipLine(this.asciiGlyphs ? asciiTerminalLine(rawNext[row]) : rawNext[row], width)
    }
    const overlay = this.overlay
    const protocol = this.graphicsProtocol
    const overlayKey = overlay ? `${protocol}:${overlay.slug}:${overlay.row}:${overlay.col}:${overlay.cols}:${overlay.rows}` : ''
    const desktop = this.desktopSurface
    const desktopUpdate = protocol === 'kitty' && desktop && (this.reset || desktop.key !== this.renderedDesktopKey) ? desktop : undefined
    // Write the footer and any rows below it after Kitty placement, which can clear those cells in Ghostty.
    const footerRow = desktopUpdate && next.length === height ? desktopUpdate.footerRow : -1
    // SIXEL is painted into terminal cells. Clear the old placement when it moves or disappears.
    const repaint = this.reset || (this.renderedOverlayKey.startsWith('sixel:') && this.renderedOverlayKey !== overlayKey)
    let output = repaint ? '\u001B[H\u001B[2J' : ''
    let touchedOverlayRows = repaint
    for (let row = 0; row < Math.max(this.lines.length, next.length); row++) {
      if ((footerRow < 0 || row < footerRow) && (repaint || this.lines[row] !== next[row])) {
        output += `\u001B[${row + 1};1H${next[row] || ''}\u001B[K`
        if (overlay && row + 1 >= overlay.row && row + 1 < overlay.row + overlay.rows) {
          touchedOverlayRows = true
        }
      }
    }
    const backdrop = this.stageBackdrop
    if (protocol === 'kitty') {
      // Full-window Desktop UI Chrome surface (i=5 <-> i=6, z=-3): updates ONLY on UI state change (0 B/s during star animation!).
      if (desktopUpdate) {
        const prevDesk = this.activeDesktopId
        const nextDesk: 5 | 6 = prevDesk === 5 ? 6 : 5
        const encodedDesk = encodeKittyCompressed(desktopUpdate.compressed, {
          format: 24,
          pxW: desktopUpdate.pxW,
          pxH: desktopUpdate.pxH,
          cols: desktopUpdate.cols,
          rows: desktopUpdate.rows,
          id: nextDesk,
          zIndex: -3,
        })
        output += `\u001B[1;1H${encodedDesk}`
        if (prevDesk) {
          output += `\u001B_Ga=d,d=I,i=${prevDesk},q=2\u001B\\`
        }
        this.activeDesktopId = nextDesk
        this.renderedDesktopKey = desktopUpdate.key
      }
      else if (!desktop && this.activeDesktopId) {
        output += `\u001B_Ga=d,d=I,i=${this.activeDesktopId},q=2\u001B\\`
        this.activeDesktopId = 0
        this.renderedDesktopKey = ''
      }
      if (backdrop) {
        // Static nebula + reticles layer (i=4, z=-2): transmitted ONLY ONCE per resize/theme!
        if (this.reset || backdrop.staticKey !== this.renderedStaticBackdropKey) {
          const encodedStatic = encodeKittyCompressed(backdrop.staticCompressed, {
            format: 24,
            pxW: backdrop.pxW,
            pxH: backdrop.pxH,
            cols: backdrop.cols,
            rows: backdrop.rows,
            id: 4,
            zIndex: -2,
          })
          output += `\u001B[${backdrop.row};${backdrop.col}H${encodedStatic}`
          this.renderedStaticBackdropKey = backdrop.staticKey
        }
        // Dynamic transparent star + locked-label layer (i=2 <-> i=3, z=-1): double-buffered atomic swap!
        if (this.reset || backdrop.dynamicKey !== this.renderedDynamicBackdropKey) {
          const prevId = this.activeBackdropId
          const nextId: 2 | 3 = prevId === 2 ? 3 : 2
          const encodedDynamic = encodeKittyCompressed(backdrop.dynamicCompressed, {
            format: 32,
            pxW: backdrop.pxW,
            pxH: backdrop.pxH,
            cols: backdrop.cols,
            rows: backdrop.rows,
            id: nextId,
            zIndex: -1,
          })
          output += `\u001B[${backdrop.row};${backdrop.col}H${encodedDynamic}`
          if (prevId) {
            output += `\u001B_Ga=d,d=I,i=${prevId},q=2\u001B\\`
          }
          this.activeBackdropId = nextId
          this.renderedDynamicBackdropKey = backdrop.dynamicKey
        }
      }
      else {
        if (this.activeBackdropId) {
          output += `\u001B_Ga=d,d=I,i=${this.activeBackdropId},q=2\u001B\\`
          this.activeBackdropId = 0
          this.renderedDynamicBackdropKey = ''
        }
        if (this.renderedStaticBackdropKey) {
          output += '\u001B_Ga=d,d=I,i=4,q=2\u001B\\'
          this.renderedStaticBackdropKey = ''
        }
      }
      if (this.reset || overlayKey !== this.renderedOverlayKey) {
        if (!overlay && this.renderedOverlayKey) {
          output += '\u001B_Ga=d,d=I,i=1,q=2\u001B\\'
        }
        if (overlay) {
          const encoded = encodeInlineLogo(overlay.slug, 'kitty', overlay.cols, overlay.rows)
          if (encoded) {
            output += `\u001B[${overlay.row};${overlay.col}H${encoded}`
          }
        }
        this.renderedOverlayKey = overlayKey
      }
    }
    else if (protocol === 'iterm2') {
      this.renderedStaticBackdropKey = ''
      this.renderedDynamicBackdropKey = ''
      this.activeBackdropId = 0
      if (overlay && (this.reset || overlayKey !== this.renderedOverlayKey || touchedOverlayRows)) {
        const encoded = encodeInlineLogo(overlay.slug, 'iterm2', overlay.cols, overlay.rows)
        if (encoded) {
          output += `\u001B[${overlay.row};${overlay.col}H${encoded}`
        }
        this.renderedOverlayKey = overlayKey
      }
      else if (!overlay) {
        this.renderedOverlayKey = ''
      }
    }
    else if (protocol === 'sixel' && overlay && this.sixelCell) {
      const cell = this.sixelCell
      const key = `${overlayKey}:${cell.width}:${cell.height}`
      if (this.sixelOverlay?.key !== key) {
        this.sixelOverlay = { key, data: encodeSixelLogo(overlay.slug, cell, overlay.cols, overlay.rows) }
      }
      if (this.sixelOverlay.data && (repaint || overlayKey !== this.renderedOverlayKey || touchedOverlayRows)) {
        output += `\u001B7\u001B[${overlay.row};${overlay.col}H${this.sixelOverlay.data}\u001B8`
      }
      this.renderedOverlayKey = overlayKey
    }
    else {
      this.renderedOverlayKey = ''
      this.renderedStaticBackdropKey = ''
      this.renderedDynamicBackdropKey = ''
      this.activeBackdropId = 0
    }
    if (footerRow >= 0) {
      for (let row = footerRow; row < next.length; row++) {
        output += `\u001B[${row + 1};1H${next[row]}\u001B[K`
      }
    }
    const cursor = this.ctx.color ? this.cursorPos : undefined
    const cursorKey = cursor ? `${cursor.row}:${cursor.col}` : ''
    if (cursor && (output || this.reset || cursorKey !== this.renderedCursorKey)) {
      output += `\u001B[${cursor.row};${cursor.col}H\u001B[5 q\u001B[?25h`
      this.renderedCursorKey = cursorKey
    }
    else if (!cursor && this.renderedCursorKey) {
      output += '\u001B[?25l\u001B[0 q'
      this.renderedCursorKey = ''
    }
    this.reset = false
    this.lines = next
    this.rawLines = [...rawNext]
    this.lastWidth = width
    this.lastFlush = frameStart
    if (!output) {
      return
    }
    const payload = supportsSyncOutput(process.env, this.ctx.color)
      ? `${SYNC_BEGIN}${output}${SYNC_END}`
      : output
    if (this.output.write(payload) === false) {
      this.blocked = true
      this.drainListener = () => {
        this.blocked = false
        this.drainListener = null
        this.schedule()
      }
      this.output.once?.('drain', this.drainListener)
    }
  }

  interval(callback: () => void, milliseconds = this.frameIntervalMs()) {
    const timer = setInterval(callback, Math.max(this.frameIntervalMs(), milliseconds))
    this.timers.add(timer)
    return timer
  }

  timeout(callback: () => void, milliseconds: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      try {
        callback()
      }
      catch (error) {
        if (this.failure) {
          this.failure(error)
        }
        else {
          throw error
        }
      }
    }, milliseconds)
    this.timers.add(timer)
    return timer
  }

  attachInput() {
    const keys = this.sixelInput || this.input
    keys.on?.('keypress', this.keyListener)
    if (this.sixelInput) {
      this.input.on?.('data', this.readSixelInput)
    }
    this.output.on?.('resize', this.resizeListener)
    this.input.setRawMode?.(true)
    this.input.resume?.()
  }

  detachInput() {
    const keys = this.sixelInput || this.input
    keys.removeListener?.('keypress', this.keyListener)
    if (this.sixelInput) {
      this.input.removeListener?.('data', this.readSixelInput)
      this.sixelInput.discard()
    }
    this.output.removeListener?.('resize', this.resizeListener)
    this.input.setRawMode?.(this.wasRaw)
    if (this.wasPaused) {
      this.input.pause?.()
    }
    else {
      this.input.resume?.()
    }
  }

  open() {
    if (this.started) {
      return
    }
    this.started = true
    if (this.inlineImages && this.alternateScreen && this.input.isTTY && this.output.isTTY && canProbeSixel(process.env, this.ctx.color)) {
      this.sixelInput = new SixelInput(reply => this.receiveGraphicsReport(reply))
    }
    // Keep a lone Escape responsive while allowing split arrow-key sequences.
    emitTerminalKeypressEvents(this.sixelInput || this.input, { escapeCodeTimeout: 50 })
    this.attachInput()
    this.mouseEnabled = Boolean(this.alternateScreen && this.input.isTTY && this.ctx.color)
    const mouseOn = this.mouseEnabled ? '\u001B[?1000h\u001B[?1003h\u001B[?1006h' : ''
    this.output.write(`${this.alternateScreen ? '\u001B[?1049h' : ''}\u001B[?25l${mouseOn}`)
  }

  suspend() {
    if (this.closed || this.suspended) {
      return
    }
    this.suspended = true
    this.cancelSixelProbe()
    this.sixelCell = undefined
    const clearImg = (this.renderedOverlayKey.startsWith('kitty:') || this.renderedStaticBackdropKey || this.activeBackdropId || this.activeDesktopId) ? clearKittyGraphics() : ''
    const mouseOff = this.mouseEnabled ? '\u001B[?1006l\u001B[?1003l\u001B[?1000l' : ''
    this.renderedOverlayKey = ''
    this.renderedStaticBackdropKey = ''
    this.renderedDynamicBackdropKey = ''
    this.renderedDesktopKey = ''
    this.renderedCursorKey = ''
    this.activeBackdropId = 0
    this.activeDesktopId = 0
    this.detachInput()
    this.output.write(`${mouseOff}${clearImg}\u001B[0m\u001B[0 q\u001B[?25h${this.alternateScreen ? '\u001B[?1049l' : ''}`)
  }

  resume() {
    if (this.closed || !this.suspended) {
      return
    }
    this.suspended = false
    this.attachInput()
    this.reset = true
    this.lines = []
    this.rawLines = []
    const mouseOn = this.mouseEnabled ? '\u001B[?1000h\u001B[?1003h\u001B[?1006h' : ''
    this.output.write(`${this.alternateScreen ? '\u001B[?1049h' : ''}\u001B[?25l${mouseOn}`)
    this.schedule()
    this.requestSixelSupport()
  }

  close() {
    if (this.closed) {
      return
    }
    this.closed = true
    this.cancelSixelProbe()
    for (const timer of this.timers) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.pending = null
    this.flushTimer = null
    this.externalInterrupt = undefined
    if (this.drainListener) {
      this.output.removeListener?.('drain', this.drainListener)
    }
    if (this.interruptListener) {
      this.signals.removeListener('SIGINT', this.interruptListener)
    }
    if (this.terminateListener) {
      this.signals.removeListener('SIGTERM', this.terminateListener)
    }
    if (!this.started) {
      return
    }
    try {
      this.detachInput()
    }
    finally {
      if (!this.suspended) {
        const clearImg = (this.renderedOverlayKey.startsWith('kitty:') || this.renderedStaticBackdropKey || this.activeBackdropId || this.activeDesktopId) ? clearKittyGraphics() : ''
        const mouseOff = this.mouseEnabled ? '\u001B[?1006l\u001B[?1003l\u001B[?1000l' : ''
        this.renderedOverlayKey = ''
        this.renderedStaticBackdropKey = ''
        this.renderedDynamicBackdropKey = ''
        this.renderedDesktopKey = ''
        this.renderedCursorKey = ''
        this.activeBackdropId = 0
        this.activeDesktopId = 0
        this.output.write(`${mouseOff}${clearImg}\u001B[0m\u001B[0 q\u001B[?25h${this.alternateScreen ? '\u001B[?1049l' : ''}`)
      }
    }
  }

  run<T = number>(controller: TerminalController<T>): Promise<T | number> {
    return new Promise<T | number>((resolve, reject) => {
      const fail = (error: unknown) => {
        try {
          this.close()
        }
        catch { /* Preserve the controller failure. */ }
        try {
          controller.cancel?.(error)
        }
        catch { /* A cleanup callback must not replace the failure. */ }
        reject(error)
      }
      this.failure = fail
      const finish: TerminalFinish<T> = (value = 0) => {
        if (this.closed) {
          return
        }
        try {
          this.close()
          resolve(value)
        }
        catch (error) {
          reject(error)
        }
      }
      const guarded = <Args extends unknown[]>(callback: ((...args: Args) => void | Promise<unknown>) | undefined) => (...args: Args) => {
        if (this.closed || this.suspended) {
          return
        }
        try {
          const value = callback?.(...args)
          if (value instanceof Promise) {
            void value.catch(fail)
          }
        }
        catch (error) {
          fail(error)
        }
      }
      const cancel = (code: number) => {
        this.ctx.cancelled = true
        this.ctx.cancelledCode = code
        controller.cancel?.(code)
        finish(code)
      }
      const emitMouse = (raw: string, terminator: string) => {
        const parts = raw.split(';').map(Number)
        if (parts.length !== 3 || !parts.every(Number.isFinite)) {
          return
        }
        const [button, col, row] = parts
        const release = terminator === 'm'
        const isMotion = (button & 32) !== 0 && button !== 64 && button !== 65
        const action: MouseEvent['action'] = button === 64
          ? 'scroll-up'
          : button === 65
            ? 'scroll-down'
            : isMotion
              ? 'move'
              : (button & 3) === 0
                  ? (release ? 'release' : 'click')
                  : 'other'
        return controller.mouse?.({ action, button, col, row }, finish, this)
      }
      this.keyListener = guarded((value: string, key: Key = {}) => {
        // Parse SGR mouse sequences (\x1b[<Cb;Cx;CyM / m) whether emitted whole or split across keypresses.
        const fullMouse = key.sequence?.startsWith('\u001B[<') ? /^(\d+;\d+;\d+)(m)$/i.exec(key.sequence.slice(3)) : null
        if (fullMouse) {
          this.readingMouse = false
          this.mouseBuffer = ''
          return emitMouse(fullMouse[1], fullMouse[2])
        }
        if (key.sequence === '\u001B[<') {
          this.readingMouse = true
          this.mouseBuffer = ''
          return
        }
        if (this.readingMouse) {
          if (value === 'M' || value === 'm') {
            const raw = this.mouseBuffer
            this.readingMouse = false
            this.mouseBuffer = ''
            return emitMouse(raw, value)
          }
          if (value && /^[\d;]+$/.test(value) && this.mouseBuffer.length < 24) {
            this.mouseBuffer += value
            return
          }
          this.readingMouse = false
          this.mouseBuffer = ''
        }
        if (key.ctrl && key.name === 'c') {
          cancel(130)
        }
        else {
          return controller.key?.(value, key, finish, this)
        }
      })
      this.resizeListener = guarded(() => {
        this.reset = true
        this.sixelCell = undefined
        controller.resize?.(finish, this)
        controller.render?.(this)
        this.requestSixelSupport()
      })
      this.graphicsChanged = guarded(() => controller.render?.(this))
      const signal = (name: 'SIGINT' | 'SIGTERM', code: number) => {
        try {
          if (!this.suspended || !this.externalInterrupt?.(name)) {
            cancel(code)
          }
        }
        catch (error) {
          fail(error)
        }
      }
      this.interruptListener = () => signal('SIGINT', 130)
      this.terminateListener = () => signal('SIGTERM', 143)
      this.signals.on('SIGINT', this.interruptListener)
      this.signals.on('SIGTERM', this.terminateListener)
      try {
        this.open()
        controller.start?.(finish, this)
        if (this.closed) {
          return
        }
        controller.render?.(this)
        this.requestSixelSupport()
        if (controller.tick) {
          this.interval(guarded(() => {
            if (controller.tick?.(finish, this) !== false && !this.closed) {
              controller.render?.(this)
            }
          }), controller.interval)
        }
      }
      catch (error) {
        fail(error)
      }
    })
  }
}
