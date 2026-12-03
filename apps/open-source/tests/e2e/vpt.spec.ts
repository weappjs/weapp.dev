import AxeBuilder from '@axe-core/playwright'
import vpt from '@weapp-io/project-catalog/projects/vite-plugin-taro.json' with { type: 'json' }
import { expectSiteLink, siteOrigin } from './site-target'
import { expect, test } from './test'

for (const locale of ['zh-CN', 'en'] as const) {
  const home = locale === 'zh-CN' ? '/' : '/en/'
  const path = `${home}projects/vite-plugin-taro/`
  const alternate = locale === 'zh-CN' ? '/en/projects/vite-plugin-taro/' : '/projects/vite-plugin-taro/'

  test(`discovers and renders the ${locale} VPT project`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.goto(home)
    const heroLink = page.locator('main a[href$="vite-plugin-taro/"]').first()
    await expectSiteLink(heroLink, path)
    await heroLink.click()

    await expect(page).toHaveURL(path)
    await expect(page.getByRole('heading', { level: 1, name: 'VPT' })).toBeVisible()
    const accessibility = await new AxeBuilder({ page }).include('main').analyze()
    expect(accessibility.violations).toEqual([])
    await expect(page.locator('main')).toContainText(vpt.locales[locale].description)
    await expect(page.locator(`main a[href="${vpt.docsUrl}"]`).first()).toBeVisible()
    await expect(page.locator(`main a[href="https://github.com/${vpt.github}"]`).first()).toBeVisible()
    await expect(page.locator('#install-cmd')).toHaveText(vpt.installCommand)
    await expect(page.locator('[data-copy]')).toBeVisible()
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${siteOrigin}${path}`)
    await expect(page.locator(`link[hreflang="${locale === 'zh-CN' ? 'en-US' : 'zh-CN'}"]`)).toHaveAttribute('href', `${siteOrigin}${alternate}`)
    const schemas = (await page.locator('script[type="application/ld+json"]').allTextContents()).map(text => JSON.parse(text))
    expect(schemas).toContainEqual(expect.objectContaining({
      '@type': 'SoftwareSourceCode',
      'name': 'VPT',
      'url': `${siteOrigin}${path}`,
    }))

    for (const image of await page.locator('main img').all()) {
      await image.scrollIntoViewIfNeeded()
      await expect.poll(() => image.evaluate(element => element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0)).toBe(true)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await page.locator(`footer a[data-locale-choice="${locale === 'zh-CN' ? 'en' : 'zh-CN'}"]`).click()
    await expect(page).toHaveURL(alternate)
    await expect(page.getByRole('heading', { level: 1, name: 'VPT' })).toBeVisible()
  })
}

test('includes VPT in discovery resources', async ({ request }) => {
  for (const path of ['/llms.txt', '/llms-full.txt', '/releases.xml']) {
    const response = await request.get(path)
    expect(response.ok()).toBe(true)
    expect(await response.text()).toContain('vite-plugin-taro')
  }
  const sitemap = await request.get('/sitemap-0.xml')
  expect(sitemap.ok()).toBe(true)
  const content = await sitemap.text()
  expect(content).toContain(`${siteOrigin}/projects/vite-plugin-taro/`)
  expect(content).toContain(`${siteOrigin}/en/projects/vite-plugin-taro/`)
})
