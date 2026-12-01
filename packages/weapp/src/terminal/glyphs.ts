import process from 'node:process'
// eslint-disable-next-line e18e/ban-dependencies -- Version 7 preserves the CLI's Node 18 baseline.
import stringWidth from 'string-width'

const unicodeTerminals = new Set([
  'windows_terminal',
  'windowsterminal',
  'vscode',
  'cursor',
  'windsurf',
  'zed',
  'wezterm',
  'kitty',
  'ghostty',
  'alacritty',
  'rio',
  'mintty',
])

export function usesAsciiGlyphs(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const override = env.WEAPP_GLYPHS?.trim().toLowerCase()
  if (override === 'ascii' || override === 'unicode') {
    return override === 'ascii'
  }
  if (platform !== 'win32') {
    return false
  }
  const program = env.TERM_PROGRAM?.toLowerCase() ?? ''
  // A bare ConHost session may only report a generic TERM, which says nothing about its font.
  return !env.WT_SESSION && !env.VSCODE_PID && !env.WEZTERM_PANE && !env.WEZTERM_EXECUTABLE
    && !env.KITTY_WINDOW_ID && !env.GHOSTTY_RESOURCES_DIR && !unicodeTerminals.has(program)
}

const fallbackGlyphs = new Map<string, string>()
for (const [ascii, glyphs] of Object.entries({
  '+': '╭╮╰╯┌┐└┘├┤┬┴┼✓',
  '-': '─━▔–—',
  '|': '│▏▎▕',
  '_': '▁',
  '.': '·•◦',
  '~': '…≈',
  '*': '●◆✦❖◈◐',
  'o': '○◎',
  '#': '◫■⎇',
  'x': '✗✕×',
  '!': '⚠',
  '>': '›→↵▶',
  '<': '‹←',
  '^': '↑▲',
  'v': '↓▽',
  '=': '⏸',
})) {
  for (const glyph of glyphs) {
    fallbackGlyphs.set(glyph, ascii)
  }
}

const braille = Array.from({ length: 256 }, (_, mask) => {
  let dots = 0
  for (let bits = mask; bits; bits &= bits - 1) {
    dots++
  }
  return ' .::**###'[dots]
})
const esc = String.fromCharCode(27)
const bell = String.fromCharCode(7)
const hyperlink = `${esc}\\]8;;[^${esc}${bell}]*(?:${esc}\\\\|${bell})`
const replacements = new RegExp(`${hyperlink}|[\\u2800-\\u28ff${[...fallbackGlyphs.keys()].join('')}][\\uFE0E\\uFE0F]?`, 'gu')

/** Replace terminal decorations in place, retaining cell widths and OSC 8 URLs. */
export function asciiTerminalLine(line: string): string {
  return line.replace(replacements, (token) => {
    if (token[0] === esc) {
      return token
    }
    const code = token.charCodeAt(0)
    const glyph = braille[code - 0x2800] ?? fallbackGlyphs.get(token[0]) ?? token
    return glyph.padEnd(stringWidth(token))
  })
}
