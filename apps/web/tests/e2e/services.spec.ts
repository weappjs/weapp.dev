import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './test'

for (const prefix of ['', '/en']) {
  test(`service home and project scope: ${prefix || 'zh'}`, async ({ page }) => {
    await page.goto(`${prefix}/`)
    await expect(page.locator('#home-hero-title')).toBeVisible()
    await expect(page.locator('#theater')).toBeVisible()
    await expect(page.locator('#strength')).toBeVisible()
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://weapp.dev${prefix}/`)

    await page.goto(`${prefix}/projects/`)
    await expect(page.locator('.p-card')).toHaveCount(11)

    for (const slug of ['weapp-vite', 'weapp-tailwindcss', 'weapp-pandacss', 'weapp-stylex', 'varo', 'weapp-sqlite', 'vite-plugin-taro', 'vue-mini', 'rezor', 'uni-helper', 'wot-ui']) {
      await page.goto(`${prefix}/projects/${slug}/`)
      await expect(page.locator('h1')).toBeVisible()
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://weapp.dev${prefix}/projects/${slug}/`)
      const schemas = await page.locator('script[type="application/ld+json"]').allTextContents()
      expect(schemas.join(' ')).not.toContain('SoftwareSourceCode')
    }
  })

  test(`service pages are accessible in both themes: ${prefix || 'zh'}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    for (const path of ['/', '/projects/', '/projects/weapp-vite/', '/projects/weapp-sqlite/']) {
      await page.goto(prefix + path)
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => document.documentElement.dataset.theme = value, theme)
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([])
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      }
    }
  })
}

test.describe('static commercial content', () => {
  test.use({ javaScriptEnabled: false })
  test('services and existing contact methods work without scripts', async ({ page }) => {
    for (const prefix of ['', '/en']) {
      await page.goto(`${prefix}/pricing/`)
      await expect(page.locator('#services')).toBeVisible()
      await expect(page.locator('#contact a[href^="mailto:"]')).toBeVisible()
    }
  })
})
