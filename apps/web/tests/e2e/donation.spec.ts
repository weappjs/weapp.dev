import AxeBuilder from '@axe-core/playwright'
import { isOpenSourceSite } from './site-target'
import { expect, test } from './test'
import { applyTheme } from './theme'

const routes = ['pricing/', 'contributors/', 'sponsors/']

for (const prefix of ['/', '/en/']) {
  test(`donation guidance is readable without JavaScript in ${prefix}`, async ({ browser }) => {
    test.skip(isOpenSourceSite, 'Donation pages belong to weapp.dev')
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()
    try {
      await page.goto(`${prefix}pricing/`)
      const guidance = page.locator('[data-donation-guidance]')
      await expect(guidance).toBeVisible()
      await expect(guidance).toContainText(prefix === '/' ? '捐给 XXX 项目' : 'Donate to XXX project')
      const question = page.locator('#faq details').first()
      await expect(question).toHaveAttribute('open', '')
      await expect(question.locator('p')).toBeVisible()
    }
    finally {
      await context.close()
    }
  })

  test(`contributors calculator and accessibility work in ${prefix}`, async ({ page }) => {
    test.skip(isOpenSourceSite, 'Donation pages belong to weapp.dev')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(`${prefix}contributors/`)
    const total = page.locator('#v-total')
    await expect(total).toHaveText(prefix === '/' ? '16 分' : '16 pts')
    await page.locator('.calc-row [data-d="1"]').first().click()
    await expect(total).not.toHaveText(prefix === '/' ? '16 分' : '16 pts')
    const results = await new AxeBuilder({ page }).include('main').analyze()
    expect(results.violations).toEqual([])
  })

  test(`release feed remains available in ${prefix}`, async ({ request }) => {
    const response = await request.get('/releases.xml')
    expect(response.ok()).toBe(true)
    expect(await response.text()).toContain('https://weapp.dev/')
  })
}

for (const width of [320, 390, 768, 1024, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`support layouts fit ${width}px ${theme}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop', 'Explicit viewport matrix runs once')
      await page.setViewportSize({ width, height: 1000 })
      await applyTheme(page, theme, { reducedMotion: 'reduce' })
      for (const route of isOpenSourceSite ? [''] : routes) {
        await page.goto(`/${route}`)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `/${route}`).toBe(true)
      }
    })
  }
}
