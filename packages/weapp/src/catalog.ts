import type { CatalogProject, CliContext, CliOptions } from './types.js'
import { sanitize, t, write } from './shared.js'
import { fg, getTheme, linkOsc8, paneFooter, paneHeader, pill } from './terminal/theme.js'

export const aliases: Record<string, string> = { vite: 'weapp-vite', tw: 'weapp-tailwindcss', vpt: 'vite-plugin-taro', taro: 'vite-plugin-taro', uni: 'uni-helper', vue: 'vue-mini' }
const ecosystems = ['weapp', 'taro', 'vue-mini', 'rezor', 'uni-app']
const statuses = ['stable', 'beta', 'planned']

/** Human discovery starts with weapp; machine output retains the whole catalog. */
export function mainProjects(catalog: CatalogProject[]): CatalogProject[] {
  return catalog.filter(project => project.ecosystem === 'weapp')
}

export function findProject(catalog: CatalogProject[], input: string): CatalogProject | undefined {
  const key = input.toLowerCase()
  return catalog.find(project => project.slug === (aliases[key] || key) || project.packageName.toLowerCase() === key || Object.values(project.locales).some(locale => locale.name.toLowerCase() === key))
}

export function searchProjects(catalog: CatalogProject[], query = '', options: CliOptions = {}): CatalogProject[] {
  if (options.ecosystem && !ecosystems.includes(options.ecosystem)) {
    throw new Error(`Unknown ecosystem: ${options.ecosystem}. Choose ${ecosystems.join(', ')}`)
  }
  if (options.status && !statuses.includes(options.status)) {
    throw new Error(`Unknown status: ${options.status}. Choose ${statuses.join(', ')}`)
  }
  const needle = query.toLowerCase()
  const alias = aliases[needle]
  return catalog.filter((project) => {
    const terms = [project.slug, project.packageName, project.role, project.ecosystem, ...project.keywords, ...Object.values(project.locales).flatMap(locale => [locale.name, locale.tagline, locale.description, locale.audience, ...locale.useCases, ...locale.capabilities])].join(' ').toLowerCase()
    return (!options.ecosystem || project.ecosystem === options.ecosystem)
      && (!options.status || project.status === options.status)
      && (!needle || terms.includes(needle) || project.slug === alias)
  })
}

export function renderProject(ctx: Pick<CliContext, 'lang'> & Partial<Pick<CliContext, 'color' | 'theme'>>, project: CatalogProject): string {
  const content = project.locales[ctx.lang]
  const label = (zh: string, en: string) => t(ctx, zh, en)
  const start = project.status === 'planned'
    ? label('当前还没有安装命令。', 'No install command is available yet.')
    : project.quickStart?.command || project.installCommand
  const note = project.quickStart?.note
  if (ctx.color) {
    const theme = getTheme(ctx.theme)
    const width = 68
    const rail = fg(theme.borderFocus, '│', true)
    const tree = fg(theme.border, '├─', true)
    const leaf = fg(theme.border, '└─', true)
    const statusColor = project.status === 'beta' ? theme.warn : project.status === 'planned' ? theme.muted : theme.ok
    const statusPill = pill(statusColor, theme.pillBg, ` ${project.status} `, true, true)
    const docsUrl = project.docsUrl
    const repoUrl = `https://github.com/${project.github}`
    return [
      paneHeader(sanitize(content.name), `${project.ecosystem} · ${theme.label}`, width, true, theme, true),
      `${rail} ${statusPill}  ${fg(theme.text, sanitize(content.tagline), true, true)}`,
      `${rail} ${fg(theme.body, sanitize(content.description), true)}`,
      `${rail}`,
      `${rail} ${tree} ${fg(theme.muted, label('适合', 'Best for'), true)}: ${fg(theme.body, sanitize(content.audience), true)}`,
      `${rail} ${tree} ${fg(theme.muted, label('生态', 'Ecosystem'), true)}: ${fg(theme.accent2, project.ecosystem, true)} · ${fg(theme.body, project.role, true)}`,
      `${rail} ${tree} ${fg(theme.muted, label('平台', 'Platforms'), true)}: ${fg(theme.body, (project.platforms || [label('待确认', 'To be confirmed')]).join(', '), true)}`,
      `${rail} ${tree} ${fg(theme.muted, label('能力', 'Capabilities'), true)}: ${fg(theme.text, content.capabilities.map(value => sanitize(value)).join(' · '), true)}`,
      `${rail} ${tree} ${fg(theme.muted, label('场景', 'Use cases'), true)}: ${fg(theme.body, content.useCases.map(value => sanitize(value)).join(' · '), true)}`,
      `${rail} ${tree} ${fg(theme.muted, label('开始', 'Start'), true)}: ${fg(project.status === 'planned' ? theme.warn : theme.ok, start || label('请查看官方指南', 'See the official guide'), true, project.status !== 'planned')}`,
      ...(note ? [`${rail} ${fg(theme.border, '│ ', true)} ${fg(theme.muted, sanitize(typeof note === 'string' ? note : note[ctx.lang]), true)}`] : []),
      `${rail} ${tree} ${fg(theme.muted, 'Docs', true)}: ${fg(theme.accent3, linkOsc8(docsUrl, docsUrl, true), true)}`,
      `${rail} ${tree} ${fg(theme.muted, 'Source', true)}: ${fg(theme.accent3, linkOsc8(repoUrl, repoUrl, true), true)}`,
      ...(project.npmUrl ? [`${rail} ${tree} ${fg(theme.muted, 'npm', true)}: ${fg(theme.accent3, linkOsc8(project.npmUrl, project.npmUrl, true), true)}`] : []),
      `${rail} ${leaf} ${fg(theme.muted, label('相关项目', 'Related'), true)}: ${fg(theme.accent2, project.relatedProjects.join(', '), true)}`,
      paneFooter(width, true, theme, true),
    ].join('\n')
  }
  return [
    `${sanitize(content.name)} · ${project.status}`,
    sanitize(content.tagline),
    '',
    sanitize(content.description),
    '',
    `${label('适合', 'Best for')}: ${sanitize(content.audience)}`,
    `${label('生态', 'Ecosystem')}: ${project.ecosystem} · ${project.role}`,
    `${label('平台', 'Platforms')}: ${(project.platforms || [label('待确认', 'To be confirmed')]).join(', ')}`,
    '',
    `${label('能力', 'Capabilities')}:`,
    ...content.capabilities.map(value => `  • ${sanitize(value)}`),
    '',
    `${label('场景', 'Use cases')}:`,
    ...content.useCases.map(value => `  • ${sanitize(value)}`),
    '',
    `${label('开始', 'Start')}: ${start || label('请查看官方指南', 'See the official guide')}`,
    ...(note ? [sanitize(typeof note === 'string' ? note : note[ctx.lang])] : []),
    `Docs: ${project.docsUrl}`,
    `Source: https://github.com/${project.github}`,
    ...(project.npmUrl ? [`npm: ${project.npmUrl}`] : []),
    `${label('相关项目', 'Related')}: ${project.relatedProjects.join(', ')}`,
  ].join('\n')
}

export function printProjects(ctx: CliContext, projects: CatalogProject[], options: CliOptions): void {
  if (options.json) {
    write(ctx, JSON.stringify(projects))
    return
  }
  if (!projects.length) {
    write(ctx, t(ctx, '没有匹配的项目。试试 vite、样式、Vue 或 uni。', 'No projects matched. Try vite, styling, Vue, or uni.'))
    return
  }
  if (ctx.color) {
    const theme = getTheme(ctx.theme)
    const width = 68
    write(ctx, paneHeader('WEAPP / PROJECTS', `${projects.length} · ${theme.label}`, width, true, theme, true))
    projects.forEach((project, index) => {
      const content = project.locales[ctx.lang]
      const dot = project.status === 'beta' ? fg(theme.warn, '◐', true, true) : project.status === 'planned' ? fg(theme.muted, '○', true) : fg(theme.ok, '●', true, true)
      const branch = index === projects.length - 1 ? '└─' : '├─'
      const cont = index === projects.length - 1 ? '  ' : '│ '
      write(ctx, `${fg(theme.borderFocus, '│', true)} ${fg(theme.border, branch, true)} ${dot} ${fg(theme.accent1, sanitize(content.name), true, true)} ${fg(theme.muted, `[${project.status}] · ${project.ecosystem}`, true)}`)
      write(ctx, `${fg(theme.borderFocus, '│', true)} ${fg(theme.border, cont, true)}   ${fg(theme.body, sanitize(content.tagline), true)}  ${fg(theme.accent3, `weapp info ${project.slug}`, true)}`)
    })
    write(ctx, paneFooter(width, true, theme, true))
    return
  }
  for (const project of projects) {
    const content = project.locales[ctx.lang]
    write(ctx, `${sanitize(content.name)} [${project.status}] · ${project.ecosystem}\n  ${sanitize(content.tagline)}\n  weapp info ${project.slug}`)
  }
}
