import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const chromium = JSON.parse(readFileSync(path.join(root, 'manifest', 'chromium.json'), 'utf8'))
const firefox = JSON.parse(readFileSync(path.join(root, 'manifest', 'firefox.json'), 'utf8'))
const ALLOWED_HOSTS = new Set(['https://raw.githubusercontent.com/*', 'https://cdn.jsdelivr.net/*'])
const ICONS = { 16: 'icons/icon16.png', 32: 'icons/icon32.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' }

function assertCommon(manifest, label) {
  assert.equal(manifest.manifest_version, 3, `${label}: MV3`)
  assert.equal(manifest.version, pkg.version, `${label}: version matches package.json`)
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, `${label}: extension version format`)
  assert.equal(manifest.name, 'Kotoshu – offline proofreading')
  assert.deepEqual(manifest.icons, ICONS, `${label}: icons`)
  for (const file of Object.values(ICONS)) {
    assert.equal(existsSync(path.join(root, 'assets', file)), true, `${label}: icon asset ${file}`)
  }
  assert.deepEqual(
    [...manifest.permissions].sort().filter((name) => name !== 'offscreen'),
    ['activeTab', 'storage'],
    `${label}: minimal permissions`,
  )
  for (const host of manifest.host_permissions) {
    assert.equal(ALLOWED_HOSTS.has(host), true, `${label}: host permission ${host} is an artifact host`)
  }
  const [script] = manifest.content_scripts
  assert.deepEqual(script.matches, ['<all_urls>'])
  assert.deepEqual(script.js, ['lib/text.js', 'content.js'], `${label}: text helpers load before content.js`)
  assert.equal(existsSync(path.join(root, 'src', 'lib', 'text.js')), true)
  assert.equal(existsSync(path.join(root, 'src', 'content.js')), true)
  assert.equal(manifest.options_ui.page, 'options.html')
  assert.equal(existsSync(path.join(root, 'src', manifest.options_ui.page)), true)
  assert.equal(manifest.action.default_popup, 'popup.html')
  assert.equal(existsSync(path.join(root, 'src', manifest.action.default_popup)), true)
  const csp = manifest.content_security_policy.extension_pages
  assert.match(csp, /script-src 'self'/)
  assert.match(csp, /object-src 'self'/)
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/, `${label}: wasm compilation allowed in the worker`)
  // No remote script may be loaded by the extension pages.
  assert.equal(/https?:\/\//.test(csp), false, `${label}: CSP has no remote origins`)
}

test('chromium manifest is a valid MV3 manifest with the bundled wasm CSP', () => {
  assertCommon(chromium, 'chromium')
  assert.deepEqual(chromium.background, { service_worker: 'background.js', type: 'module' })
  assert.equal(existsSync(path.join(root, 'src', 'background.js')), true)
  assert.equal('browser_specific_settings' in chromium, false)
  // The wasm engine runs in an offscreen document because MV3 service
  // workers cannot dynamic-import the glue module.
  assert.equal(chromium.permissions.includes('offscreen'), true)
  assert.equal(existsSync(path.join(root, 'src', 'offscreen.html')), true)
  assert.equal(existsSync(path.join(root, 'src', 'offscreen.js')), true)
})

test('firefox manifest is a valid MV3 manifest with an event-page module background', () => {
  assertCommon(firefox, 'firefox')
  assert.deepEqual(firefox.background, { scripts: ['background.js'], type: 'module' })
  assert.equal('service_worker' in firefox.background, false)
  assert.equal(firefox.browser_specific_settings.gecko.id, 'kotoshu-browser@kotoshu.github.io')
  assert.equal(firefox.browser_specific_settings.gecko.strict_min_version, '140.0')
  // Firefox event pages import the glue module directly; no offscreen API.
  assert.equal(firefox.permissions.includes('offscreen'), false)
})

test('manifests are identical outside the background, gecko and offscreen blocks', () => {
  const strip = (manifest) => {
    const copy = structuredClone(manifest)
    delete copy.background
    delete copy.browser_specific_settings
    copy.permissions = copy.permissions.filter((name) => name !== 'offscreen')
    return copy
  }
  assert.deepEqual(strip(firefox), strip(chromium))
})

test('background imports only bundled vendor modules and makes no remote imports', () => {
  const background = readFileSync(path.join(root, 'src', 'background.js'), 'utf8')
  const offscreen = readFileSync(path.join(root, 'src', 'offscreen.js'), 'utf8')
  const content = readFileSync(path.join(root, 'src', 'content.js'), 'utf8')
  const textLib = readFileSync(path.join(root, 'src', 'lib', 'text.js'), 'utf8')
  assert.match(background, /from '\.\/vendor\/worker\/index\.js'/)
  assert.match(offscreen, /from '\.\/vendor\/worker\/index\.js'/)
  assert.match(background, /api\.offscreen\.createDocument/)
  assert.match(background, /url: 'offscreen\.html'/)
  assert.match(offscreen, /getURL\('vendor\/kotoshu_wasm_bg\.js'\)/)
  assert.match(offscreen, /getURL\('vendor\/kotoshu_wasm_bg\.wasm'\)/)
  assert.equal(/https?:\/\//.test(background.replace(/\/\/.*$/gm, '')), false, 'background has no remote URLs')
  assert.equal(/https?:\/\//.test(offscreen.replace(/\/\/.*$/gm, '')), false, 'offscreen host has no remote URLs')
  assert.equal(/fetch\s*\(/.test(background), false, 'background does not fetch directly')
  assert.equal(/fetch\s*\(/.test(offscreen), false, 'offscreen host does not fetch directly')
  assert.equal(/fetch\s*\(/.test(content), false, 'content script does not fetch')
  assert.equal(/XMLHttpRequest|sendBeacon|WebSocket/.test(content + textLib + background + offscreen), false)
  assert.equal(/https?:\/\//.test(content.replace(/\/\/.*$/gm, '')), false, 'content script has no remote URLs')
  assert.equal(/https?:\/\//.test(textLib.replace(/\/\/.*$/gm, '')), false, 'text helpers have no remote URLs')
})
