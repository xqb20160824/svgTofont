import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'

const require = createRequire(import.meta.url)
const SVGFixer = require('oslllo-svg-fixer')

const svgDir = path.resolve('projects/test/svg')
const rawDir = path.resolve('projects/test/svg-raw')

await fs.mkdir(rawDir, { recursive: true })

const files = (await fs.readdir(svgDir)).filter(
  (f) => f.endsWith('.svg') && !f.includes('.fixed-preview'),
)

for (const file of files) {
  const filePath = path.join(svgDir, file)
  const text = await fs.readFile(filePath, 'utf8')
  const needs =
    /stroke\s*=\s*["'](?!none\b)[^"']*["']/i.test(text) ||
    /stroke-width\s*=/i.test(text)
  console.log(file, needs ? 'FIX' : 'skip')
  if (!needs) continue
  const rawPath = path.join(rawDir, file)
  if (!existsSync(rawPath)) await fs.writeFile(rawPath, text)
  const fixed = await SVGFixer.fixString(text)
  await fs.writeFile(filePath, fixed)
}

const preview = path.join(svgDir, 'print.fixed-preview.svg')
if (existsSync(preview)) await fs.rm(preview)
console.log('done')
