import test from 'node:test'
import assert from 'node:assert/strict'
import { EN, ZH, setLocaleRuntime, text } from '../src/client/i18n.ts'

const placeholders = (value: string): string[] => [...value.matchAll(/\{([^}]+)\}/g)].map(match => match[1] ?? '').sort()

test('English and Chinese dictionaries cover the same non-empty keys and placeholders', () => {
  const en = EN as Record<string, string>
  const zh = ZH as Record<string, string>
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(en)) {
    assert.ok(en[key]?.trim(), `English copy for ${key} is not empty`)
    assert.ok(zh[key]?.trim(), `Chinese copy for ${key} is not empty`)
    assert.deepEqual(placeholders(zh[key] ?? ''), placeholders(en[key] ?? ''), `placeholders match for ${key}`)
  }
})

test('text follows the active locale and falls back to English for other languages', () => {
  let active = 'en'
  setLocaleRuntime({ subscribe: () => () => {}, getSnapshot: () => ({ active, revision: 0 }) })
  try {
    assert.equal(text('title'), 'Magpie gateway')
    active = 'zh'
    assert.equal(text('title'), 'Magpie 网关')
    assert.equal(text('testOk', { count: 3 }), '连接正常，共发现 3 个模型。')
    active = 'ja'
    assert.equal(text('title'), 'Magpie gateway')
  } finally {
    setLocaleRuntime(undefined)
  }
})

test('text interpolates parameters in English and returns the key when no copy exists', () => {
  setLocaleRuntime({ subscribe: () => () => {}, getSnapshot: () => ({ active: 'en', revision: 0 }) })
  try {
    assert.equal(text('testOk', { count: 3 }), 'Connection OK: 3 models found.')
    assert.equal(text('__missing_key__'), '__missing_key__')
  } finally {
    setLocaleRuntime(undefined)
  }
})
