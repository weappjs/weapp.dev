import { expect, test } from '@playwright/test'

test('project cards carry their own layout and keep filtered entries hidden', async ({ page }) => {
  await page.goto('/projects/')
  const card = page.locator('.p-card').first()
  await expect(card).toBeVisible()
  await expect(card).toHaveCSS('display', 'flex')
  await page.locator('.f-pill[data-cat="style"]').click()
  await expect(card).toBeHidden()
})
