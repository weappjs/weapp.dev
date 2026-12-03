import AxeBuilder from '@axe-core/playwright'
import { isOpenSourceSite } from './site-target'
import { expect, test } from './test'
import { applyTheme } from './theme'

test.skip(isOpenSourceSite, 'Sponsorship pages are retired on weapp.js.org')

test('opens only one homepage partner and closes it outside the cards', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  const showcase = page.locator('#patrons')
  const gcc = showcase.getByRole('button', { name: /GCC/ })
  const easysearch = showcase.getByRole('button', { name: /Easysearch/i })
  await gcc.press('Enter')
  await expect(gcc).toHaveAttribute('aria-expanded', 'true')
  await easysearch.press('Space')
  await expect(gcc).toHaveAttribute('aria-expanded', 'false')
  await expect(easysearch).toHaveAttribute('aria-expanded', 'true')
  await expect(showcase.getByRole('link', { name: /easysearch\.cn/ })).toHaveAttribute('href', 'https://easysearch.cn/')
  await showcase.getByRole('heading').click()
  await expect(easysearch).toHaveAttribute('aria-expanded', 'false')
  await expect(showcase.getByRole('link', { name: /easysearch\.cn/ })).toHaveCount(0)
})

for (const route of ['/sponsors/', '/en/sponsors/']) {
  test(`passes automated accessibility checks on ${route}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(route)
    const results = await new AxeBuilder({ page }).include('main').analyze()
    expect(results.violations, `${route} accessibility violations`).toEqual([])
  })

  test(`protects external links on ${route}`, async ({ page }) => {
    await page.goto(route)
    const links = await page.locator('a[target="_blank"]').evaluateAll(elements => elements.map(element => element.getAttribute('rel')))
    expect(links.length).toBeGreaterThanOrEqual(1)
    expect(links.every(rel => rel?.split(/\s+/).includes('noopener') && rel.split(/\s+/).includes('noreferrer'))).toBe(true)
  })

  test(`simulates sponsor fund allocation and renders ledger on ${route}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(route)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://weapp.dev${route}`)
    await expect(page.locator(`link[hreflang="${route.startsWith('/en') ? 'zh-CN' : 'en-US'}"]`)).toHaveAttribute('href', `https://weapp.dev${route.startsWith('/en') ? '/sponsors/' : '/en/sponsors/'}`)

    const sim = page.locator('[data-allocation-simulator]')
    await expect(sim).toBeVisible()
    await expect(page.locator('#src-amt')).toHaveText('¥1,000')
    await expect(page.locator('#a-core')).toHaveText('¥600')
    await expect(page.locator('#a-fund')).toHaveText('¥250')
    await expect(page.locator('#a-eco')).toHaveText('¥150')

    await sim.locator('.sim-btn[data-amt="8000"]').click()
    await expect(page.locator('#src-amt')).toHaveText('¥8,000')
    await expect(page.locator('#a-core')).toHaveText('¥4,800')
    await expect(page.locator('#a-fund')).toHaveText('¥2,000')
    await expect(page.locator('#a-eco')).toHaveText('¥1,200')

    await expect(page.locator('#ledger')).toBeVisible()
    expect(errors).toEqual([])
  })

  test(`fits light and dark themes on ${route}`, async ({ page }) => {
    for (const theme of ['light', 'dark'] as const) {
      await applyTheme(page, theme, { reducedMotion: 'reduce' })
      await page.goto(route)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
  })
}
