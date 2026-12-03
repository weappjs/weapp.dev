import { parse } from 'node-html-parser'
import { getBuildChannel } from '../../src/lib/build-channel'
import { isOpenSourceSite } from './site-target'
import { expect, test } from './test'

test.skip(!isOpenSourceSite, 'Open-source publishing contract applies to the Pages target')

const retiredRoutes = ['pricing', 'sponsors', 'contributors']
const fundingCopy = /赞助|资金|基金|付费|商业服务|商业化|\bsponsor(?:ship|s)?\b|\bfund(?:ing|raising)?\b|\bpaid (?:plans?|services?|support)\b|[¥￥]/i

for (const prefix of ['', '/en']) {
  test(`publishes an open-source identity and clean navigation on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.goto(`${prefix}/`)
    await expect(page.locator('#home-hero-title')).toBeVisible()
    await expect(page.locator('[data-site-header] .brand')).toContainText('weapp.js.org')
    await expect(page.locator('[data-site-header] [data-analytics-target="site_source"]')).toHaveAttribute('href', 'https://github.com/weappjs')
    await expect(page.locator('#theater')).toBeVisible()
    await expect(page.locator('#strength')).toBeVisible()
    await expect(page.locator('#patrons, .hero-patron-strip, #commercial, #vision, [data-sponsor-graphs], [data-allocation-simulator]')).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(fundingCopy)
  })

  test(`keeps all eleven projects and their real status on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.goto(`${prefix}/projects/`)
    await expect(page.locator('.p-card')).toHaveCount(11)
    const sqlite = page.locator('.p-card[href$="weapp-sqlite/"]')
    await expect(sqlite).toContainText(prefix ? 'Beta' : '测试版')
    await expect(sqlite).toContainText('weapp-sqlite')
  })

  for (const route of retiredRoutes) {
    test(`retires ${prefix}/${route}/ with a static, localized redirect`, async ({ request }) => {
      const pathname = `${prefix}/${route}/`
      const response = await request.get(pathname)
      expect(response.status()).toBe(200)
      const document = parse(await response.text())
      expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toMatch(/noindex/)
      expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`https://weapp.js.org${prefix}/projects/`)
      const refresh = document.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content')
      expect(refresh).toMatch(/^0\s*;\s*url=/i)
      const destination = refresh!.replace(/^0\s*;\s*url=/i, '')
      expect(destination).not.toMatch(/^(?:\/|https?:)/)
      expect(new URL(destination, `https://example.test${pathname}`).pathname).toBe(`${prefix}/projects/`)
      const link = document.querySelector('a[href]')
      expect(link?.textContent.trim()).toBeTruthy()
      expect(link?.getAttribute('href')).toBe(destination)
      expect(document.querySelector('script')).toBeNull()
      document.querySelectorAll('style').forEach(element => element.remove())
      expect(document.textContent).not.toMatch(fundingCopy)
    })
  }
}

test('all indexed HTML and discovery resources keep the open-source boundary', async ({ request }) => {
  const sitemapResponse = await request.get('/sitemap-0.xml')
  expect(sitemapResponse.ok()).toBe(true)
  const sitemap = await sitemapResponse.text()
  expect(sitemap).not.toMatch(/\/(?:pricing|sponsors|contributors|404)\//)
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => new URL(match[1]!))
  expect(locations.length).toBeGreaterThanOrEqual(24)
  for (const location of locations) {
    expect(location.origin).toBe('https://weapp.js.org')
    const response = await request.get(location.pathname)
    expect(response.ok(), location.pathname).toBe(true)
    const document = parse(await response.text())
    const metadata = document.querySelectorAll('title, meta[name="description"], script[type="application/ld+json"]')
      .map(element => element.getAttribute('content') ?? element.textContent)
      .join(' ')
    expect(metadata, location.pathname).not.toMatch(fundingCopy)
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(location.href)
    for (const link of document.querySelectorAll('a[href]')) {
      const destination = new URL(link.getAttribute('href')!, location)
      expect(destination.href, `${location.pathname}: ${link.textContent}`).not.toMatch(/^https:\/\/(?:www\.)?weapp\.dev(?:\/|$)/)
      if (destination.origin === location.origin) {
        expect(destination.pathname).not.toMatch(/\/(?:pricing|sponsors|contributors)\//)
      }
    }
    document.querySelectorAll('script, style').forEach(element => element.remove())
    expect(document.textContent, location.pathname).not.toMatch(fundingCopy)
  }
  for (const path of ['/llms.txt', '/llms-full.txt', '/robots.txt', '/releases.xml']) {
    const response = await request.get(path)
    expect(response.ok(), path).toBe(true)
    const content = await response.text()
    if (path === '/robots.txt' && getBuildChannel() === 'preview') {
      expect(content).toBe('User-agent: *\nDisallow: /\n')
    }
    else {
      expect(content, path).toContain('https://weapp.js.org')
    }
    expect(content, path).not.toMatch(/https:\/\/(?:www\.)?weapp\.dev(?:\/|$)/)
    expect(content, path).not.toMatch(fundingCopy)
    expect(content, path).not.toMatch(/\/(?:pricing|sponsors|contributors)\//)
  }
})

test.describe('retired routes without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  for (const prefix of ['', '/en']) {
    for (const route of retiredRoutes) {
      test(`opens the project catalog from ${prefix}/${route}/`, async ({ page }) => {
        await page.goto(`${prefix}/${route}/`)
        await expect(page).toHaveURL(`${prefix}/projects/`)
        await expect(page.locator('.p-card')).toHaveCount(11)
      })
    }
  }
})
