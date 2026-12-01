import type { CliContext } from '../src/types.js'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../src/registry.js'
import { asciiTerminalLine, usesAsciiGlyphs } from '../src/terminal/glyphs.js'
import { canProbeSixel, clearKittyGraphics, detectGraphicsProtocol, encodeIterm2Png, encodeKittyPng, supportsSyncOutput } from '../src/terminal/graphics.js'
import { DEFAULT_THEME, fg, getTheme, hexToRgb, keycap, paneFooter, paneHeader, paneRow, pill, readSavedTheme, resolveTheme, saveTheme, THEME_SPECS, THEMES } from '../src/terminal/theme.js'
import { compileDesktopUiFrame } from '../src/terminal/ui-surface-raster.js'
import { Workbench } from '../src/terminal/workbench.js'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('multi-theme engine & terminal graphics', () => {
  it('keeps the vertical chrome padding inside the title and shortcut bars', () => {
    const theme = getTheme('prism')
    const lines = ['', 'weapp', '', '', '', '', '', 'Q quit', '']
    const { surface } = compileDesktopUiFrame(lines, 24, lines.length, theme, 'padded-chrome', true, [], 1)
    const colorAtRow = (row: number) => {
      const y = Math.floor((row + 0.5) * surface.pxH / surface.rows)
      const offset = (y * surface.pxW + surface.pxW - 1) * 3
      return [...surface.rgb.subarray(offset, offset + 3)]
    }
    expect([0, 2, 6, 8].map(colorAtRow)).toEqual(Array.from({ length: 4 }, () => hexToRgb(theme.chrome)))
    expect(colorAtRow(4)).toEqual(hexToRgb(theme.bg))
    expect(surface.footerRow).toBe(7)
  })

  it('pads the title badge and shortcut key without changing their text positions', () => {
    const theme = getTheme('prism')
    const lines = ['', `  ${pill(theme.accent2, theme.accentBg, ' PRISM ', true)}`, '', '', '', '', '', `  ${keycap('Tab', true, theme)}`, '']
    const { surface } = compileDesktopUiFrame(lines, 24, lines.length, theme, 'padded-capsules', true, [], 1)
    const cellW = surface.pxW / surface.cols
    const cellH = surface.pxH / surface.rows
    const at = (x: number, y: number) => {
      const offset = (y * surface.pxW + x) * 3
      return [...surface.rgb.subarray(offset, offset + 3)]
    }
    expect(at(cellW * 4, cellH - 1)).toEqual(hexToRgb(theme.accentBg))
    expect(at(cellW * 4, cellH * 8 + 2)).toEqual(hexToRgb(theme.keyBg))
    expect(at(cellW * 2 - 1, Math.floor(cellH * 7.5))).toEqual(hexToRgb(theme.keyBg))
  })

  it('falls back on unidentified Windows hosts and leaves hyperlink destinations intact', () => {
    expect(usesAsciiGlyphs({ TERM: 'xterm-256color' }, 'win32')).toBe(true)
    expect(usesAsciiGlyphs({ WT_SESSION: 'terminal' }, 'win32')).toBe(false)
    expect(usesAsciiGlyphs({ TERM_PROGRAM: 'VSCode' }, 'win32')).toBe(false)
    expect(usesAsciiGlyphs({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(false)
    expect(usesAsciiGlyphs({ WEAPP_GLYPHS: 'unicode' }, 'win32')).toBe(false)

    const link = '\u001B]8;;https://example.test/a·b\u001B\\'
    const end = '\u001B]8;;\u001B\\'
    expect(asciiTerminalLine(`${link}╭✓ 中文⠃⚠️${end}`)).toBe(`${link}++ 中文:! ${end}`)
    expect(asciiTerminalLine('▀▄█')).toBe('▀▄█')
  })

  it('defaults to prism and resolves flag > env > saved > default', async () => {
    const configHome = await mkdtemp(path.join(os.tmpdir(), 'weapp-theme-'))
    tempDirs.push(configHome)
    const env = { XDG_CONFIG_HOME: configHome }

    expect(DEFAULT_THEME).toBe('prism')
    expect(THEMES).toEqual(['prism', 'aurora', 'amber', 'paper'])
    expect(resolveTheme({ env })).toBe('prism')
    expect(readSavedTheme(env)).toBeUndefined()

    expect(saveTheme('amber', env)).toBe(true)
    expect(readSavedTheme(env)).toBe('amber')
    expect(JSON.parse(await readFile(path.join(configHome, 'weapp', 'theme.json'), 'utf8'))).toEqual({ theme: 'amber' })

    expect(resolveTheme({ env })).toBe('amber')
    expect(resolveTheme({ env: { ...env, WEAPP_THEME: 'aurora' } })).toBe('aurora')
    expect(resolveTheme({ flag: 'paper', env: { ...env, WEAPP_THEME: 'aurora' } })).toBe('paper')
  })

  it('validates --theme option in CLI argument parsing', () => {
    for (const theme of THEMES) {
      expect(parseArgs(['--theme', theme, 'doctor']).options.theme).toBe(theme)
      expect(parseArgs([`--theme=${theme}`, 'lab']).options.theme).toBe(theme)
    }
    expect(() => parseArgs(['--theme', 'neon'])).toThrow(/--theme must be prism, aurora, amber, or paper/)
  })

  it('respects NO_COLOR when formatting theme primitives', () => {
    const prism = getTheme('prism')
    expect(fg(prism.accent1, 'WEAPP', false, true)).toBe('WEAPP')
    expect(fg(prism.accent1, 'WEAPP', true, true)).toContain('\u001B[1;38;2;')
    expect(paneHeader('Commands', 'PRISM', 32, false, prism)).toMatch(/^╭─ Commands ─+ PRISM ─╮$/)
    expect(paneFooter(20, false, prism)).toBe(`╰${'─'.repeat(18)}╯`)
    for (const name of THEMES) {
      expect(THEME_SPECS[name].palette).toHaveLength(4)
    }
  })

  it('leaves the pane title and trailing label clear of the top border after adding chrome space', () => {
    const theme = getTheme('prism')
    const lines = [
      '',
      '',
      ` ${paneHeader('Commands', '1–8', 42, false, theme)}`,
      ...Array.from({ length: 8 }, () => ` ${paneRow('', 42, false, theme)}`),
      ` ${paneFooter(42, false, theme)}`,
    ]
    const { surface } = compileDesktopUiFrame(lines, 44, 14, theme, 'pane-title', true)
    const atBorder = (column: number) => {
      const y = 2 * (surface.pxH / surface.rows) + 18
      const x = (column + 0.5) * (surface.pxW / surface.cols)
      const offset = (y * surface.pxW + x) * 3
      return [...surface.rgb.subarray(offset, offset + 3)]
    }
    expect(atBorder(6)).toEqual(hexToRgb(theme.bg))
    expect(atBorder(38)).toEqual(hexToRgb(theme.bg))
    expect(atBorder(20)).not.toEqual(hexToRgb(theme.bg))
  })

  it('detects CSI 2026 sync output and Kitty/iTerm2 graphics capabilities safely', () => {
    expect(supportsSyncOutput({ TERM_PROGRAM: 'ghostty' }, false)).toBe(false)
    expect(supportsSyncOutput({ TERM_PROGRAM: 'ghostty', CI: 'true' }, true)).toBe(false)
    expect(supportsSyncOutput({ TERM_PROGRAM: 'ghostty' }, true)).toBe(true)
    expect(supportsSyncOutput({ KITTY_WINDOW_ID: '1' }, true)).toBe(true)
    expect(supportsSyncOutput({ TERM: 'dumb' }, true)).toBe(false)

    expect(detectGraphicsProtocol({ KITTY_WINDOW_ID: '1' }, true)).toBe('kitty')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'iTerm.app' }, true)).toBe('iterm2')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'iTerm.app' }, false)).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM: 'xterm-256color' }, true)).toBe('unicode')
    expect(detectGraphicsProtocol({ ComSpec: 'cmd.exe' }, true, 'win32')).toBe('unicode')
    expect(detectGraphicsProtocol({ WT_SESSION: 'session', TERM: 'xterm-kitty' }, true, 'linux')).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'Windows_Terminal', ITERM_SESSION_ID: 'inherited' }, true, 'win32')).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'vscode', TERM: 'xterm-kitty' }, true, 'win32')).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'WarpTerminal' }, true, 'win32')).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'WarpTerminal', WSL_INTEROP: 'present' }, true, 'linux')).toBe('unicode')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'WarpTerminal' }, true, 'darwin')).toBe('iterm2')
    expect(detectGraphicsProtocol({ TERM_PROGRAM: 'WezTerm' }, true, 'win32')).toBe('kitty')
    expect(canProbeSixel({ ComSpec: 'cmd.exe' }, true, 'win32')).toBe(true)
    expect(canProbeSixel({ WT_SESSION: 'session', TERM: 'xterm-256color' }, true, 'linux')).toBe(true)
    expect(canProbeSixel({ WT_SESSION: 'session', TERM: 'screen-256color' }, true, 'linux')).toBe(false)
    expect(canProbeSixel({ WT_SESSION: 'session', TERM_PROGRAM: 'vscode' }, true, 'win32')).toBe(false)
    expect(canProbeSixel({ WT_SESSION: 'session', WEAPP_GRAPHICS: 'unicode' }, true, 'win32')).toBe(false)

    const samplePng = new Uint8Array([137, 80, 78, 71])
    expect(encodeKittyPng(samplePng, { cols: 4, rows: 2, id: 7 })).toContain('\u001B_Ga=T,f=100,i=7,p=1,c=4,r=2,C=1,z=1,q=2,m=0;')
    expect(encodeIterm2Png(samplePng, { cols: 4, rows: 2 })).toContain('\u001B]1337;File=')
    expect(clearKittyGraphics()).toBe('\u001B_Ga=d,d=A,q=2\u001B\\')
  })

  it('opens the interactive theme picker with T, previews themes live, and restores on Esc', () => {
    const input = new PassThrough()
    const stdout = Object.assign(new EventEmitter(), { columns: 120, rows: 30, write: () => true })
    const ctx: CliContext = {
      lang: 'en',
      theme: 'prism',
      stdin: input,
      stdout,
      stderr: stdout,
      color: true,
      motion: false,
      interactive: true,
      resources: {},
      openUrl: async () => {},
    }
    const workbench = new Workbench(ctx)
    workbench.key('t', { name: 't' }, () => {})
    expect(workbench.screen.type).toBe('theme')
    expect(workbench.frame().join('\n')).toContain('/theme')

    workbench.key('', { name: 'down' }, () => {})
    expect(ctx.theme).toBe('aurora')

    workbench.key('', { name: 'escape' }, () => {})
    expect(workbench.screen).toBe(workbench.hall)
    expect(ctx.theme).toBe('prism')
  })

  it.each([30, 39])('handles command, theme, and footer mouse targets at %i rows', async (rows) => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} })
    let output = ''
    const stdout = Object.assign(new EventEmitter(), {
      isTTY: true,
      columns: 120,
      rows,
      write(chunk: string) {
        output += chunk
        return true
      },
    })
    const ctx: CliContext = {
      lang: 'en',
      theme: 'prism',
      stdin: input,
      stdout,
      stderr: stdout,
      color: true,
      motion: false,
      interactive: true,
      resources: {},
      openUrl: async () => {},
      discoverProject: async (directory = '/empty-project') => ({
        requestedDirectory: directory,
        projectRoot: directory,
        kind: 'unknown',
        packageManager: { source: 'unresolved', conflicts: [] },
        frameworks: [],
        configs: [],
        lockfiles: [],
        issues: [],
      }),
    }
    const workbench = new Workbench(ctx)
    workbench.projectPending = false
    const running = workbench.run()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(output).toContain('\u001B[?1000h\u001B[?1003h\u001B[?1006h')

    const chromePadding = rows === 39 ? 1 : 0
    const contentOffset = rows === 39 ? 2 : 0
    const ecosystemRow = 11 + contentOffset
    input.write(`\u001B[<35;12;${ecosystemRow}M`)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.hoveredKey).toBe('item:1')
    expect(workbench.hall.selected).toBe(0)

    // Trackpad two-finger scroll down moves selection from 0 -> 1 and clears hover.
    input.write('\u001B[<65;20;10M')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.hall.selected).toBe(1)
    expect(workbench.hoveredKey).toBe('')

    // Clicking the already-selected ecosystem row opens the Projects screen.
    input.write(`\u001B[<0;12;${ecosystemRow}M`)
    await vi.waitFor(() => expect(workbench.screen.type).toBe('projects'))

    // Clicking the top-right PRISM theme pill opens the centered /theme modal (even from Projects).
    input.write(`\u001B[<0;96;${1 + chromePadding}M`)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.screen.type).toBe('theme')

    // Clicking outside the modal closes it and restores the previous screen.
    input.write('\u001B[<0;2;2M')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.screen.type).toBe('projects')

    // Return to Hall, click the top filter box, type to filter commands, and Esc to clear.
    workbench.key('', { name: 'escape' }, () => {})
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.screen).toBe(workbench.hall)
    input.write(`\u001B[<0;14;${4 + contentOffset}M`)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.hallSearchFocused).toBe(true)
    input.write('lab')
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(workbench.hallQuery).toBe('lab')
    expect(workbench.entries(workbench.hall).some(e => e.value === 'lab')).toBe(true)
    workbench.key('', { name: 'escape' }, () => {})
    expect(workbench.hallSearchFocused).toBe(false)
    expect(workbench.hallQuery).toBe('')

    if (chromePadding) {
      input.write(`\u001B[<0;116;${rows}M`)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(workbench.screen).toBe(workbench.hall)
      expect(output).not.toContain('\u001B[?1006l')
    }
    input.write(`\u001B[<0;116;${rows - chromePadding}M`)
    expect(await running).toBe(0)
    expect(output).toContain('\u001B[?1006l\u001B[?1003l\u001B[?1000l')
  })
})
