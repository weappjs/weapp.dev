import AxeBuilder from '@axe-core/playwright'
import snapshot from '@weapp-io/project-catalog/snapshot' with { type: 'json' }
import { expectSiteLink, siteOrigin } from './site-target'
import { expect, test } from './test'

for (const prefix of ['', '/en']) {
  const zh = prefix === ''

  test(`does not fetch sponsor chart runtime on ${prefix || 'zh-CN'} project routes`, async ({ page }) => {
    const chartRequests: string[] = []
    page.on('request', (request) => {
      if (/\/_astro\/(?:core|charts|components|renderers|SponsorGraphs)\./.test(request.url())) {
        chartRequests.push(request.url())
      }
    })
    await page.goto(`${prefix}/projects/`)
    await page.goto(`${prefix}/projects/weapp-vite/`)
    expect(chartRequests).toEqual([])
  })

  test(`shows the full ecosystem and switches live examples on ${prefix || 'zh-CN'}`, async ({ page, context, isMobile }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    if (isMobile) {
      await page.setViewportSize({ width: 390, height: 844 })
    }
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(`${prefix}/`)
    const lines = page.locator('#home-hero-title .hero-line')
    await expect(lines).toHaveText(zh ? ['用现代前端技术', '重做跨端开发'] : ['Modern frontend stack', 'for cross-platform apps'])
    expect(await lines.evaluateAll(spans => spans.every((span) => {
      const range = document.createRange()
      range.selectNodeContents(span)
      const box = range.getBoundingClientRect()
      return range.getClientRects().length === 1 && box.left >= 0 && box.right <= innerWidth
    }))).toBe(true)
    const marks = page.locator('.loop-band').getByRole('link')
    await expect(marks.locator('strong')).toHaveText(['weapp-vite', 'weapp-tailwindcss', 'weapp-pandacss', 'weapp-stylex', 'wevu', 'Varo', 'weapp-sqlite', 'weapp-container', 'Vue Mini', 'VPT', 'Rezor', 'Uni Helper', 'Wot UI'])
    const theater = page.locator('#theater')
    await theater.getByRole('tab', { name: /weapp-tailwindcss/ }).click()
    const exhibit = theater.getByRole('tabpanel')
    await expect(exhibit.getByRole('img')).toHaveAttribute('src', zh ? /theater-weapp-tailwindcss-light\.webp$/ : /theater-weapp-tailwindcss-en-light\.webp$/)
    await expect(exhibit.locator('.metric-val')).toHaveText('Tailwind v4 · Panda CSS · StyleX')
    await exhibit.getByRole('button').click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('pnpm add -D weapp-tailwindcss')

    await page.locator('.eco-node[href="#layer-wevu"]').click()
    const stack = page.locator('#strength')
    await expect(stack.getByRole('tabpanel').locator('h3')).toContainText('wevu')
    const runtime = stack.getByRole('tab', { name: /wevu/ })
    await runtime.press('ArrowDown')
    await expect(stack.getByRole('tabpanel')).toContainText('StyleX')
    await expect(stack.getByRole('tabpanel').locator('.good small')).toHaveText('weapp')
    await expect(stack.getByRole('navigation').getByRole('link')).toHaveCount(11)
    const format = new Intl.NumberFormat(zh ? 'zh-CN' : 'en').format
    const week = zh ? '/ 周' : '/ wk'
    const downloads = zh ? 'npm 下载' : 'npm downloads'
    await expect(page.getByRole('region', { name: zh ? '生态数据' : 'Ecosystem metrics' })).toMatchAriaSnapshot(`
      - button "${format(snapshot['weapp-tailwindcss'].weeklyDownloads)} ${week} weapp-tailwindcss ${downloads}" [disabled]
      - button "${format(snapshot['weapp-vite'].weeklyDownloads)} ${week} weapp-vite ${downloads}" [disabled]
      - button "${format(snapshot['weapp-tailwindcss'].stars)} ★ weapp-tailwindcss GitHub Stars" [disabled]
      - button "11 MIT ${zh ? '纯开源生态项目' : 'Open-source projects'}" [disabled]
    `)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  })

  test(`filters project cards and recovers from empty search on ${prefix}/projects/`, async ({ page }) => {
    await page.goto(`${prefix}/projects/`)
    const cards = page.locator('.p-card:visible')
    await expect(cards).toHaveCount(11)

    await page.locator('.f-pill[data-cat="style"]').click()
    await expect(cards).toHaveCount(3)
    await expect(page).toHaveURL(new RegExp(`${prefix}/projects/\\?cat=style$`))

    const search = page.locator('#q')
    await search.fill('no-such-weapp-tool')
    await expect(cards).toHaveCount(0)
    await expect(page.locator('[data-empty]')).toBeVisible()

    await page.locator('[data-reset]').click()
    await expect(cards).toHaveCount(11)
    await expect(page.locator('[data-empty]')).toBeHidden()
  })

  test(`persists project filters in the URL on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.goto(`${prefix}/projects/?cat=ui&q=sqlite`)
    const cards = page.locator('.p-card:visible')
    await expect(cards).toHaveCount(1)
    await expect(cards.first().locator('h2')).toHaveText('weapp-sqlite')
    await expect(page.locator('#q')).toHaveValue('sqlite')
    await expect(page.locator('.f-pill[data-cat="ui"]')).toHaveAttribute('aria-pressed', 'true')
  })

  test(`passes automated accessibility checks on ${prefix}/projects/`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`${prefix}/projects/`)
    const results = await new AxeBuilder({ page }).include('main').analyze()
    expect(results.violations, `${prefix || 'zh-CN'} project index accessibility violations`).toEqual([])
  })

  test(`renders project detail page with copyable command and FAQ on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`${prefix}/projects/weapp-vite/`)
    await expect(page.getByRole('heading', { level: 1, name: 'weapp-vite' })).toBeVisible()
    await expect(page.locator('#install-cmd')).toHaveText('pnpm add -D weapp-vite')
    await expect(page.locator('[data-copy]')).toBeVisible()
    await expect(page.locator('.faq-item').first()).toBeVisible()
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${siteOrigin}${prefix}/projects/weapp-vite/`)
    await expectSiteLink(page.locator('.back-link').first(), `${prefix}/projects/`)

    const results = await new AxeBuilder({ page }).include('main').analyze()
    expect(results.violations, `${prefix || 'zh-CN'} project detail violations`).toEqual([])
    expect(zh ? await page.locator('h1').textContent() : await page.locator('h1').textContent()).toBe('weapp-vite')
  })
}
