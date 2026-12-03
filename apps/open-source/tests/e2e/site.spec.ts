import AxeBuilder from '@axe-core/playwright'
import { getBuildChannel } from '../../src/lib/build-channel'
import { isOpenSourceSite, siteOrigin } from './site-target'
import { expect, test } from './test'

async function enableAnalyticsTestMode(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, '__WEAPP_ANALYTICS_TEST__', { value: true })
  })
}

async function mockAnalyticsScripts(
  page: import('@playwright/test').Page,
  options: { failGa4Attempts?: number } = {},
) {
  let ga4Attempts = 0
  await page.route('https://www.googletagmanager.com/**', async route => route.fulfill({
    status: ga4Attempts++ < (options.failGa4Attempts ?? 0) ? 503 : 200,
    body: '',
    contentType: 'text/javascript',
  }))
  await page.route('https://hm.baidu.com/**', async route => route.fulfill({
    body: '',
    contentType: 'text/javascript',
    status: 200,
  }))
}

test('renders the bilingual open-source home with valid metadata', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#home-hero-title')).toBeVisible()
  await expect(page.locator('#theater')).toBeVisible()
  await expect(page.locator('#strength')).toBeVisible()
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${siteOrigin}/`)
  await expect(page.locator('link[hreflang="en-US"]')).toHaveAttribute('href', `${siteOrigin}/en/`)
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', getBuildChannel() === 'preview' ? 'noindex, follow' : 'index, follow')

  await page.locator('footer a[data-locale-choice="en"]').click()
  await expect(page).toHaveURL(/\/en\/$/)
  await expect(page.locator('#home-hero-title')).toBeVisible()
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${siteOrigin}/en/`)
  await expect(page.locator('link[hreflang="zh-CN"]')).toHaveAttribute('href', `${siteOrigin}/`)
})

test('theme control changes and persists the selected theme', async ({ page }) => {
  await page.goto('/')
  const initial = await page.locator('html').getAttribute('data-theme')
  await page.locator('[data-theme-toggle]').click()
  const next = initial === 'dark' ? 'light' : 'dark'
  await expect(page.locator('html')).toHaveAttribute('data-theme', next)
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', next)
})

test('publishes indexable SEO resources and keeps 404 out of the index', async ({ page, request }) => {
  const llms = await request.get('/llms.txt')
  expect(llms.ok()).toBeTruthy()
  expect(await llms.text()).toContain('weapp-tailwindcss')

  const sitemap = await request.get('/sitemap-index.xml')
  expect(sitemap.ok()).toBeTruthy()
  expect(await sitemap.text()).not.toContain('/404')

  await page.goto('/404/')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, follow')
})

for (const theme of ['light', 'dark']) {
  for (const path of (isOpenSourceSite ? ['/', '/en/', '/projects/', '/en/projects/'] : ['/', '/en/'])) {
    test(`passes automated accessibility checks in ${theme} theme on ${path}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.addInitScript(selectedTheme => localStorage.setItem('weapp-theme', selectedTheme), theme)
      await page.goto(path)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const results = await new AxeBuilder({ page }).analyze()
      expect(results.violations, `${path} ${theme} theme violations`).toEqual([])
    })
  }
}

test('supports keyboard navigation and activation', async ({ page }) => {
  await page.goto('/')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: '跳到主要内容' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/#main-content$/)

  const themeToggle = page.locator('[data-theme-toggle]')
  await themeToggle.focus()
  const initial = await page.locator('html').getAttribute('data-theme')
  await page.keyboard.press('Enter')
  await expect(page.locator('html')).toHaveAttribute('data-theme', initial === 'dark' ? 'light' : 'dark')
})

test('keeps home stable across responsive viewports', async ({ page }) => {
  const viewports = [
    { width: 320, height: 720 },
    { width: 390, height: 844 },
    { width: 768, height: 900 },
    { width: 1024, height: 900 },
    { width: 1440, height: 1000 },
  ]
  for (const viewport of viewports) {
    await page.setViewportSize(viewport)
    await page.goto('/')
    const layout = await page.evaluate(() => {
      const title = document.querySelector('#home-hero-title')
      const box = title?.getBoundingClientRect()
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        heroTitleVisible: Boolean(box && box.top >= 0 && box.bottom <= innerHeight),
      }
    })
    expect(layout, `${viewport.width}px layout`).toEqual({ overflow: false, heroTitleVisible: true })
  }
})

test('provides a working mobile navigation menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const menu = page.locator('[data-mobile-menu] summary')
  await menu.click()
  const mobileNav = page.locator('[data-mobile-menu] nav')
  await expect(mobileNav).toBeVisible()
  await expect(mobileNav.locator('a').first()).toBeVisible()
  await menu.click()
  await expect(mobileNav).not.toBeVisible()
})

test('opens analytics preferences directly from the privacy page', async ({ page }) => {
  await page.goto('/privacy/')
  await page.locator('[data-analytics-preferences-open]').first().click()
  await expect(page.getByRole('dialog', { name: '统计偏好' })).toBeVisible()
})

test('loads both analytics providers by default without a consent banner', async ({ page }) => {
  await enableAnalyticsTestMode(page)
  await mockAnalyticsScripts(page)

  await page.goto('/?token=secret&utm_source=e2e#projects')
  await expect(page.locator('#weapp-ga4')).toHaveCount(1)
  await expect(page.locator('#weapp-baidu-tongji')).toHaveCount(1)
  await expect(page.locator('[data-analytics-banner]')).toHaveCount(0)
})
