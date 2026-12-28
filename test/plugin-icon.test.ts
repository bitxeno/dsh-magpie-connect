import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BIRD_PATH } from '../src/client/nav-icon.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const iconPath = resolve(root, manifest.icon)
const icon = readFileSync(iconPath, 'utf8')

test('the package declares its own icon and exposes the same file to DSH', () => {
  assert.equal(manifest.icon, './assets/icon.svg')
  assert.equal(manifest.exports['./icon'], manifest.icon)
  assert.ok(existsSync(iconPath), 'declared icon exists')
})

test('the icon stays within DSH limits and is included in the published package', () => {
  const bytes = statSync(iconPath).size
  assert.ok(bytes > 0 && bytes <= 256 * 1024, `icon is ${bytes} bytes`)
  assert.ok(manifest.files.includes('assets/icon.svg'), 'npm files whitelist carries the icon')
})

test('the icon is the original Magpie bird mark without a tile or extra artwork', () => {
  assert.match(icon, /^<svg\b[^>]*\bwidth="36"[^>]*\bheight="36"[^>]*\bviewBox="0 0 36 36"/)
  const path = icon.match(/<path\b[^>]*\bd="([^"]+)"/)
  assert.equal(path?.[1], BIRD_PATH, 'icon path stays verbatim with nav-icon.ts')
  assert.ok(!icon.includes('<rect'), 'no rounded tile behind the mark')
  assert.ok(!icon.includes('<linearGradient'), 'no added gradient')
})

test('the icon pads the artwork evenly inside its 36x36 viewport', () => {
  assert.match(icon, /\btransform="translate\(5 5\) scale\(0\.5909091\)"/)
  const scale = Number(icon.match(/\btransform="translate\([^ ]+ [^)]+\) scale\(([^)]+)\)"/)?.[1])
  assert.ok(Math.abs(scale - 26 / 44) < 1e-6, `44-unit artboard fits the inset 26-unit box, got ${scale}`)
})

test('the icon is self-contained artwork that DSH can load as an image', () => {
  for (const forbidden of ['<script', '<style', '<image', '<foreignObject', 'onload=', 'onerror=', 'href=', 'url(http']) {
    assert.ok(!icon.includes(forbidden), `icon must not contain ${forbidden}`)
  }
})
