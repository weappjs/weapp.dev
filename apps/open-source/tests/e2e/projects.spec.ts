import AxeBuilder from '@axe-core/playwright'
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

  test(`renders OrbitHero and HomeTheater interactions on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`${prefix}/`)
    await expect(page.locator('#home-hero-title')).toBeVisible()
    await expect(page.locator('#theater .spotlight-card')).toHaveCount(4)

    const secondTab = page.locator('#theater .spotlight-card').nth(1)
    await secondTab.click()
    await expect(secondTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('#t-pkg')).toContainText('weapp-tailwindcss')
    await expect(page.locator('#t-label')).toContainText('Tailwind CSS v4')

    await expect(page.locator('#compare #hmr-slider')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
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
