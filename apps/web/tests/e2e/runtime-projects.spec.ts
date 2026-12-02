import { expectSiteLink } from './site-target'
import { expect, test } from './test'

const runtimes = [
  { id: 'vue-mini', name: 'Vue Mini', docs: 'https://vuemini.org/' },
  { id: 'rezor', name: 'Rezor', docs: 'https://github.com/rezorjs/rezor' },
]

test.use({ reducedMotion: 'reduce' })

for (const prefix of ['', '/en']) {
  test(`discovers Vue Mini and Rezor under runtime filter on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.goto(`${prefix}/projects/?cat=runtime`)
    const cards = page.locator('.p-card:visible')
    await expect(cards).toHaveCount(2)
    for (const project of runtimes) {
      const card = cards.filter({ hasText: project.name })
      await expect(card).toBeVisible()
      await expectSiteLink(card, `${prefix}/projects/${project.id}/`)
      await card.click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(project.name)
      await expect(page.locator(`main a[href="${project.docs}"]`).first()).toBeVisible()
      await page.goto(`${prefix}/projects/?cat=runtime`)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test.describe('runtime projects without scripts', () => {
  test.use({ javaScriptEnabled: false })
  for (const prefix of ['', '/en']) {
    test(`keeps both runtime choices readable and linked on ${prefix || 'zh-CN'}`, async ({ page }) => {
      for (const project of runtimes) {
        await page.goto(`${prefix}/projects/`)
        const card = page.locator(`.p-card[href="${prefix}/projects/${project.id}/"]`)
        await expect(card).toBeVisible()
        await card.click()
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(project.name)
        await expect(page.locator(`main a[href="${project.docs}"]`).first()).toBeVisible()
      }
    })
  }
})
