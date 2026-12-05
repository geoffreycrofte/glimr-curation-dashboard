// Renders docs/brand/og-image.html into apps/board/public/og-image.jpg (1200 x 630).
// Usage: node scripts/og-image.cjs (Playwright and its Chromium must be installed).
const path = require('node:path')
const { chromium } = require('playwright')

const root = path.resolve(__dirname, '..')
;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.goto('file://' + path.join(root, 'docs/brand/og-image.html'))
  await page.evaluate(() => document.fonts.ready)
  await page.locator('.card').screenshot({
    path: path.join(root, 'apps/board/public/og-image.jpg'),
    type: 'jpeg',
    quality: 88,
  })
  await browser.close()
})()
