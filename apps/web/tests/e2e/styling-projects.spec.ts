import { expectSiteLink } from './site-target'
import { expect, test } from './test'

const stylingProjects = [
  { id: 'weapp-tailwindcss', docs: 'https://tw.weapp.dev/', status: 'stable', command: 'pnpm add -D weapp-tailwindcss' },
  { id: 'weapp-pandacss', docs: 'https://panda.weapp.dev/', status: 'stable', command: 'pnpm add -D @pandacss/dev@2.1.2 @pandacss/preset-base@2.1.2 @pandacss/preset-panda@2.1.2 weapp-pandacss postcss' },
  { id: 'weapp-stylex', docs: 'https://stylex.weapp.dev/', status: 'beta', command: 'pnpm add weapp-stylex' },
]

for (const prefix of ['', '/en']) {
  test(`offers three independent styling paths on ${prefix || 'zh-CN'}`, async ({ page }) => {
    await page.goto(`${prefix}/projects/?role=styling`)
    const cards = page.locator('.p-card:visible')
    await expect(cards).toHaveCount(3)
    for (const project of stylingProjects) {
      const card = cards.filter({ has: page.locator('h2', { hasText: project.id }) })
      await expect(card).toBeVisible()
      await expect(card).toHaveAttribute('data-maturity', project.status)
      await expectSiteLink(card, `${prefix}/projects/${project.id}/`)
      await card.click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(project.id)
      await expect(page.locator(`main a[href="${project.docs}"]`).first()).toBeVisible()
      await expect(page.locator('#install-cmd')).toHaveText(project.command)
      await page.goto(`${prefix}/projects/?role=styling`)
    }
    await page.goto(`${prefix}/projects/?role=styling&maturity=beta`)
    await expect(cards).toHaveCount(1)
    await expect(cards.getByRole('heading')).toHaveText('weapp-stylex')
  })
}

test.describe('styling projects without scripts', () => {
  test.use({ javaScriptEnabled: false, reducedMotion: 'reduce' })
  for (const prefix of ['', '/en']) {
    test(`keeps all three styling routes usable on ${prefix || 'zh-CN'}`, async ({ page }) => {
      for (const project of stylingProjects) {
        await page.goto(`${prefix}/projects/`)
        const card = page.locator(`.p-card[href="${prefix}/projects/${project.id}/"]`)
        await expect(card).toBeVisible()
        await card.click()
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(project.id)
        await expect(page.locator('#install-cmd')).toHaveText(project.command)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await expect(page.locator(`main a[href="${project.docs}"]`).first()).toBeVisible()
      }
    })
  }
})
