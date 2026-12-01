import { Buffer } from 'node:buffer'
import process from 'node:process'
import { LOGO_PNG_BASE64 } from './logo-pngs.js'

export type GraphicsProtocol = 'kitty' | 'iterm2' | 'sixel' | 'unicode'

export const SYNC_BEGIN = '\u001B[?2026h'
export const SYNC_END = '\u001B[?2026l'

const SYNC_TERM_PROGRAMS = new Set([
  'ghostty',
  'iTerm.app',
  'WezTerm',
  'WarpTerminal',
  'vscode',
  'rio',
  'contour',
  'Tabby',
  'Hyper',
])

const KITTY_TERM_PROGRAMS = new Set([
  'ghostty',
  'wezterm',
  'rio',
  'konsole',
])

const ITERM_TERM_PROGRAMS = new Set([
  'iterm.app',
  'iterm2',
  'warpterminal',
  'tabby',
  'hyper',
  'mintty',
])

function isWindowsTerminal(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.WT_SESSION || env.TERM_PROGRAM?.toLowerCase() === 'windows_terminal')
}

/** Detect whether the terminal supports CSI 2026 synchronized output frames. */
export function supportsSyncOutput(env: NodeJS.ProcessEnv = process.env, color = false): boolean {
  if (!color || env.CI || env.TERM === 'dumb') {
    return false
  }
  if (env.KITTY_WINDOW_ID || env.ALACRITTY_SOCKET || env.WEZTERM_EXECUTABLE || env.GHOSTTY_RESOURCES_DIR) {
    return true
  }
  if (env.TERM === 'xterm-kitty' || env.TERM === 'xterm-ghostty' || env.TERM === 'foot') {
    return true
  }
  return Boolean(env.TERM_PROGRAM && SYNC_TERM_PROGRAMS.has(env.TERM_PROGRAM))
}

/** Detect inline raster graphics protocol for crisp official brand marks, with Unicode fallback. */
export function detectGraphicsProtocol(env: NodeJS.ProcessEnv = process.env, color = false, platform: NodeJS.Platform = process.platform): GraphicsProtocol {
  if (!color || env.CI || env.TERM === 'dumb') {
    return 'unicode'
  }
  const override = env.WEAPP_GRAPHICS?.toLowerCase()
  if (override === 'kitty' || override === 'iterm2' || override === 'unicode') {
    return override
  }
  // Avoid emitting raw graphics escapes inside unconfigured multiplexers.
  if (env.TMUX || env.STY) {
    return 'unicode'
  }
  const program = env.TERM_PROGRAM?.toLowerCase()
  const vscode = program === 'vscode' || (!program && env.VSCODE_PID)
  const windowsWarp = program === 'warpterminal' && (platform === 'win32' || env.WSL_INTEROP || env.WSL_DISTRO_NAME)
  if (isWindowsTerminal(env) || vscode || windowsWarp) {
    return 'unicode'
  }
  if (
    env.KITTY_WINDOW_ID
    || env.GHOSTTY_RESOURCES_DIR
    || env.WEZTERM_EXECUTABLE
    || env.KONSOLE_VERSION
    || env.TERM === 'xterm-kitty'
    || env.TERM === 'xterm-ghostty'
    || (program && KITTY_TERM_PROGRAMS.has(program))
  ) {
    return 'kitty'
  }
  if (env.ITERM_SESSION_ID || (program && ITERM_TERM_PROGRAMS.has(program))) {
    return 'iterm2'
  }
  return 'unicode'
}

export function canProbeSixel(env: NodeJS.ProcessEnv, color: boolean, platform: NodeJS.Platform = process.platform): boolean {
  const program = env.TERM_PROGRAM?.toLowerCase()
  return color && !env.CI && env.TERM !== 'dumb' && !env.WEAPP_GRAPHICS
    && !env.TMUX && !env.STY && !env.SSH_TTY && !env.SSH_CONNECTION && !env.SSH_CLIENT
    && !/^(?:tmux|screen)(?:[.-]|$)/i.test(env.TERM ?? '')
    && (!program || program === 'windows_terminal') && (platform === 'win32' || isWindowsTerminal(env))
    && detectGraphicsProtocol(env, color, platform) === 'unicode'
}

/** Encode a PNG buffer or base64 payload as Kitty graphics APC chunks (4096-byte slices). */
export function encodeKittyPng(png: Uint8Array | string, options: { cols?: number, rows?: number, id?: number } = {}): string {
  const encoded = typeof png === 'string' ? png : Buffer.from(png).toString('base64')
  const chunkSize = 4096
  const cols = options.cols ?? 8
  const rows = options.rows ?? 4
  const id = options.id ?? 1
  const chunks: string[] = []
  for (let offset = 0; offset < encoded.length; offset += chunkSize) {
    const slice = encoded.slice(offset, offset + chunkSize)
    const more = offset + chunkSize < encoded.length ? 1 : 0
    const header = offset === 0 ? `a=T,f=100,i=${id},p=1,c=${cols},r=${rows},C=1,z=1,q=2,m=${more}` : `m=${more}`
    chunks.push(`\u001B_G${header};${slice}\u001B\\`)
  }
  return chunks.join('')
}

/** Encode a PNG buffer or base64 payload as iTerm2 OSC 1337 inline image escape sequence. */
export function encodeIterm2Png(png: Uint8Array | string, options: { cols?: number, rows?: number, name?: string } = {}): string {
  const encoded = typeof png === 'string' ? png : Buffer.from(png).toString('base64')
  const size = typeof png === 'string' ? Math.floor(encoded.length * 0.75) : png.byteLength
  const name = Buffer.from(options.name || 'logo.png').toString('base64')
  const width = options.cols ?? 8
  const height = options.rows ?? 4
  return `\u001B]1337;File=name=${name};size=${size};width=${width};height=${height};preserveAspectRatio=1;inline=1:${encoded}\u0007`
}

/** Encode a bundled official brand PNG for the active terminal graphics protocol. */
export function encodeInlineLogo(slug: string, protocol: Exclude<GraphicsProtocol, 'sixel'>, cols = 8, rows = 4): string {
  if (protocol === 'unicode') {
    return ''
  }
  const b64 = LOGO_PNG_BASE64[slug] || LOGO_PNG_BASE64.weapp
  if (!b64) {
    return ''
  }
  return protocol === 'kitty'
    ? encodeKittyPng(b64, { cols, rows, id: 1 })
    : encodeIterm2Png(b64, { cols, rows, name: `${slug}.png` })
}

/** Delete previously placed Kitty graphics IDs cleanly when leaving a screen. */
export function clearKittyGraphics(): string {
  return '\u001B_Ga=d,d=A,q=2\u001B\\'
}
