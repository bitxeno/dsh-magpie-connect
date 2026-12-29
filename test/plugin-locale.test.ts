import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const localeDir = resolve(root, 'locale')
const readLocale = (language: string): { meta: { title: string; description: string } } =>
  JSON.parse(readFileSync(resolve(localeDir, `${language}.json`), 'utf8'))

test('the package exports and publishes its plugin-page locale resources', () => {
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.ok(manifest.files.includes('locale/*.json'), 'npm files whitelist carries the locale JSON')
  assert.deepEqual(readdirSync(localeDir).sort(), ['en.json', 'zh.json'])
  for (const language of ['en', 'zh']) assert.ok(existsSync(resolve(localeDir, `${language}.json`)))
})

test('both locales provide plain title and description metadata for the plugin page', () => {
  for (const language of ['en', 'zh']) {
    const { meta } = readLocale(language)
    assert.deepEqual(Object.keys(meta).sort(), ['description', 'title'])
    for (const value of [meta.title, meta.description]) {
      assert.equal(typeof value, 'string')
      assert.ok(value.trim().length > 0, `${language} metadata is not empty`)
      assert.ok(!/[<>]|https?:\/\//u.test(value), `${language} metadata stays plain text without links`)
    }
  }
})

test('the English and Chinese plugin-page copy is actually localized', () => {
  const en = readLocale('en').meta
  const zh = readLocale('zh').meta
  assert.equal(en.title, 'Magpie gateway')
  assert.equal(zh.title, 'Magpie 网关')
  assert.notEqual(en.description, zh.description)
  assert.doesNotMatch(en.title + en.description, /[\u3400-\u9fff]/u)
  assert.match(zh.description, /[\u3400-\u9fff]/u)
})
