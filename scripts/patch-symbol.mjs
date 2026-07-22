import fs from 'node:fs/promises'
import path from 'node:path'
import { existsSync } from 'node:fs'

const fontDir = path.resolve('projects/test/dist')
const fontName = 'iconfont'
const symbolSvgName = `${fontName}.symbol.svg`
const symbolHtmlPath = path.join(fontDir, 'symbol.html')
const symbolSvgPath = path.join(fontDir, symbolSvgName)

if (!existsSync(symbolHtmlPath) || !existsSync(symbolSvgPath)) {
  console.log('skip: files missing')
  process.exit(0)
}

let html = await fs.readFile(symbolHtmlPath, 'utf8')
let sprite = await fs.readFile(symbolSvgPath, 'utf8')

sprite = sprite
  .replace(/\sstyle="display:none;?"/i, '')
  .replace(
    /<svg\b/,
    '<svg aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden"',
  )

html = html.replace(
  /(?:xlink:)?href="[^"]+\.symbol\.svg#([^"]+)"/g,
  'href="#$1" xlink:href="#$1"',
)

if (!html.includes('position:absolute;width:0;height:0;overflow:hidden')) {
  html = html.replace(/<body([^>]*)>/i, `<body$1>\n  ${sprite}\n`)
}

html = html.replace(
  '.icons ul li.symbol svg {width: 34px; height: 34px;}',
  '.icons ul li.symbol svg {width: 34px; height: 34px; color: #333;}',
)

await fs.writeFile(symbolHtmlPath, html, 'utf8')
console.log('patched ok')
console.log('inline print:', html.includes('id="icon-print"'))
console.log('local href:', html.includes('href="#icon-print"'))
