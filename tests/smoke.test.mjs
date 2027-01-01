// Playwright smoke test: loads the unpacked dist/chromium build into
// Chromium against a local fixture page and asserts the real engine path
// (check, ranked suggestions, semantic rerank, contenteditable highlights,
// options, auto language detection and network discipline) end to end.
//
// The first check downloads the pinned registry and the English language
// pack (~15 MB) from the checksummed registry mirror; later runs load from
// the extension's Cache Storage. Generous timeouts cover the first load.
//
// Network observation: Playwright's context request events do not include
// extension service-worker / offscreen-document fetches, so the test also
// opens the browser's DevTools protocol endpoint (a free local debugging
// port) to record Network.requestWillBeSent across every target and to
// read the offscreen engine host's Resource Timing entries.
//
//   npm run build && npm run test:smoke
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const distDir = path.join(root, 'dist', 'chromium')
const fixtureDir = path.join(root, 'tests', 'fixtures')
const scratchRoot = process.env.KOTOSHU_TEST_TMP || path.join(os.homedir(), '.cache', 'kotoshu-browser-tests')
const profileDir = path.join(scratchRoot, `profile-${process.pid}`)

// The only hosts the extension may contact are the pinned artifact hosts
// (registry mirror + dictionary fallback) plus the local fixture server.
const ARTIFACT_HOSTS = new Set([
  'raw.githubusercontent.com',
  'cdn.jsdelivr.net',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

let server
let fixtureOrigin
let context
let extensionId
let page
let profileCreated = false
let debugPort
let cdp
const fixtureRequests = []
const cdpRequests = []
const consoleMessages = []

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

function startFixtureServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const file = path.join(fixtureDir, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''))
      if (!file.startsWith(fixtureDir) || !existsSync(file)) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
      const body = readFileSync(file)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(body)
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      fixtureOrigin = `http://127.0.0.1:${port}`
      resolve()
    })
  })
}

async function connectCdp(port) {
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('could not open the DevTools protocol socket'))
  })
  let nextId = 1
  const pending = new Map()
  const send = (method, params = {}, sessionId) => {
    const id = nextId++
    return new Promise((resolve) => {
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
      return
    }
    if (message.method === 'Network.requestWillBeSent') {
      cdpRequests.push({
        url: message.params.request.url,
        type: message.params.type || '',
        sessionId: message.sessionId || null,
      })
    }
    if (message.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo } = message.params
      if (!['browser', 'browser_ui'].includes(targetInfo.type)) {
        void send('Network.enable', {}, sessionId)
      }
    }
  }
  await send('Target.setDiscoverTargets', { discover: true })
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
  const { result } = await send('Target.getTargets')
  for (const target of result.targetInfos) {
    if (['browser', 'browser_ui'].includes(target.type)) continue
    const reply = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    if (!reply.error) void send('Network.enable', {}, reply.result.sessionId)
  }
  return { send, close: () => ws.close() }
}

async function launch() {
  mkdirSync(scratchRoot, { recursive: true })
  rmSync(profileDir, { recursive: true, force: true })
  profileCreated = true
  debugPort = await freePort()
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1000, height: 800 },
    args: [
      `--remote-debugging-port=${debugPort}`,
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
    ],
  })
  cdp = await connectCdp(debugPort)
  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 30000 })
  extensionId = new URL(worker.url()).host
  page = await context.newPage()
  page.on('request', (request) => fixtureRequests.push(request.url()))
  page.on('console', (message) => consoleMessages.push(`${message.type()}: ${message.text()}`))
  page.on('pageerror', (error) => consoleMessages.push(`pageerror: ${error.message}`))
  await page.goto(`${fixtureOrigin}/`, { waitUntil: 'load' })
  // Let the content script load its options before the first interaction.
  await page.waitForTimeout(300)
}

async function debugState() {
  let popup = ''
  try {
    popup = await page.evaluate(() => document.getElementById('kotoshu-popup')?.textContent || '')
  } catch {
    popup = '(page unavailable)'
  }
  return `popup=[${popup}] console=[${consoleMessages.slice(-8).join(' | ')}]`
}

async function waitForMarks(expected, timeout = 180000) {
  try {
    await page.waitForFunction(
      (words) => {
        const marks = [...document.querySelectorAll('#kotoshu-overlay .kotoshu-mark')].map((el) => el.textContent)
        return words.every((word) => marks.includes(word))
      },
      expected,
      { timeout, polling: 100 },
    )
  } catch {
    assert.fail(`expected overlay marks ${JSON.stringify(expected)}; ${await debugState()}`)
  }
}

async function marks() {
  return page.$$eval('#kotoshu-overlay .kotoshu-mark', (els) => els.map((el) => el.textContent))
}

async function openOptions() {
  const optionsPage = await context.newPage()
  await optionsPage.goto(`chrome-extension://${extensionId}/options.html`, { waitUntil: 'load' })
  await optionsPage.waitForFunction(() => document.getElementById('language')?.value !== undefined)
  return optionsPage
}

async function saveOptions(optionsPage, { language, personalWords, disabledSites }) {
  if (language !== undefined) await optionsPage.selectOption('#language', language)
  if (personalWords !== undefined) await optionsPage.fill('#personal-words', personalWords)
  if (disabledSites !== undefined) await optionsPage.fill('#disabled-sites', disabledSites)
  await optionsPage.click('#save')
  await optionsPage.waitForFunction(() => document.getElementById('status')?.textContent === 'Saved.', null, { timeout: 5000 })
}

before(async () => {
  assert.equal(existsSync(path.join(distDir, 'manifest.json')), true, 'run npm run build first')
  await startFixtureServer()
  await launch()
})

after(async () => {
  if (cdp) cdp.close()
  if (context) await context.close().catch(() => {})
  if (server) await new Promise((resolve) => server.close(resolve))
  if (profileCreated) rmSync(profileDir, { recursive: true, force: true })
})

test('textarea: checking, overlay underline and ranked suggestions', async () => {
  const ta = page.locator('#ta')
  await ta.click()
  await ta.fill('This guide has a recieve misspelling.')
  await waitForMarks(['recieve'])

  // The popup lists the word with the top ranked suggestions from the engine.
  await page.waitForSelector('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion', { timeout: 60000 })
  const popupInfo = await page.evaluate(() => {
    const popup = document.getElementById('kotoshu-popup')
    return {
      semantic: popup.dataset.semantic,
      language: popup.dataset.language,
      tier: popup.dataset.tier,
      suggestions: [...popup.querySelectorAll('.kotoshu-entry[data-word="recieve"] .kotoshu-suggestion')].map((b) => b.textContent),
    }
  })
  assert.equal(popupInfo.language, 'en')
  assert.equal(popupInfo.semantic, 'true', `semantic tier should be active; ${await debugState()}`)
  assert.equal(popupInfo.tier, 'semantic')
  assert.equal(popupInfo.suggestions[0], 'receive', `top suggestion: ${JSON.stringify(popupInfo.suggestions)}`)

  // Clicking a suggestion replaces the word in the field.
  await page.click('#kotoshu-popup .kotoshu-suggestion[data-suggestion="receive"]')
  await page.waitForFunction(() => document.getElementById('ta').value === 'This guide has a receive misspelling.', null, { timeout: 10000 })
  await page.waitForFunction(() => document.querySelectorAll('#kotoshu-overlay .kotoshu-mark').length === 0, null, { timeout: 10000 })
})

test('textarea: multiple misspellings and a second suggestion click', async () => {
  const ta = page.locator('#ta')
  await ta.fill('I recieved teh seperate leters')
  await waitForMarks(['recieved', 'teh', 'seperate', 'leters'], 60000)
  await page.waitForSelector('#kotoshu-popup .kotoshu-suggestion[data-key="teh"]', { timeout: 60000 })
  const tehSuggestions = await page.$$eval('#kotoshu-popup .kotoshu-entry[data-word="teh"] .kotoshu-suggestion', (els) => els.map((el) => el.textContent))
  assert.equal(tehSuggestions[0], 'the', `suggestions for teh: ${JSON.stringify(tehSuggestions)}`)
  await page.click('#kotoshu-popup .kotoshu-suggestion[data-key="teh"][data-suggestion="the"]')
  await page.waitForFunction(() => document.getElementById('ta').value === 'I recieved the seperate leters', null, { timeout: 10000 })
  await page.waitForFunction(
    () => ![...document.querySelectorAll('#kotoshu-overlay .kotoshu-mark')].some((el) => el.textContent === 'teh'),
    null,
    { timeout: 30000 },
  )
  await waitForMarks(['recieved', 'seperate', 'leters'], 60000)
  const after = await marks()
  assert.equal(after.includes('teh'), false)
  // Clear the field so the next step starts from a clean overlay.
  await ta.fill('')
  await page.waitForFunction(() => document.querySelectorAll('#kotoshu-overlay .kotoshu-mark').length === 0, null, { timeout: 10000 })
})

test('input: underlines in a text input', async () => {
  const input = page.locator('#inp')
  await input.click()
  await input.fill('teh')
  await waitForMarks(['teh'], 60000)
  await page.waitForSelector('#kotoshu-popup .kotoshu-entry[data-word="teh"]', { timeout: 60000 })
})

test('contenteditable: CSS Custom Highlight underline and replacement', async () => {
  const ce = page.locator('#ce')
  // Blur the input so its suggestion panel closes before clicking the editable
  // (with some font metrics the panel sits over the next field).
  await page.click('h1')
  await page.waitForFunction(() => !document.getElementById('kotoshu-popup'), null, { timeout: 10000 })
  await ce.click()
  await page.keyboard.type('This has a recieve typo')
  await page.waitForFunction(
    () => {
      const highlight = CSS.highlights.get('kotoshu-misspelling')
      if (!highlight) return false
      return [...highlight].some((range) => range.toString().toLowerCase() === 'recieve')
    },
    null,
    { timeout: 60000 },
  )
  await page.waitForSelector('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion[data-suggestion="receive"]', { timeout: 60000 })
  await page.click('#kotoshu-popup .kotoshu-suggestion[data-suggestion="receive"]')
  await page.waitForFunction(() => document.getElementById('ce').textContent === 'This has a receive typo', null, { timeout: 10000 })
  await page.waitForFunction(
    () => {
      const highlight = CSS.highlights.get('kotoshu-misspelling')
      return !highlight || ![...highlight].some((range) => range.toString().toLowerCase() === 'recieve')
    },
    null,
    { timeout: 10000 },
  )
})

test('options: personal words suppress a flagged word without suppressing others', async () => {
  const optionsPage = await openOptions()
  assert.equal(await optionsPage.inputValue('#language'), 'en')
  assert.equal(await optionsPage.inputValue('#tier'), 'semantic')
  await saveOptions(optionsPage, { personalWords: 'recieve' })
  await optionsPage.close()

  await page.reload({ waitUntil: 'load' })
  await page.waitForTimeout(300)
  const ta = page.locator('#ta')
  await ta.click()
  await ta.fill('recieve teh')
  await waitForMarks(['teh'], 60000)
  const marked = await marks()
  assert.equal(marked.includes('recieve'), false, `personal word recieve must not be marked: ${JSON.stringify(marked)}`)
  const popupWords = await page.$$eval('#kotoshu-popup .kotoshu-entry', (els) => els.map((el) => el.dataset.word))
  assert.equal(popupWords.includes('recieve'), false)
})

test('options: auto language detection picks the dictionary from the typed text', async () => {
  const optionsPage = await openOptions()
  await saveOptions(optionsPage, { language: 'auto', personalWords: '', disabledSites: '' })
  await optionsPage.close()

  await page.reload({ waitUntil: 'load' })
  await page.waitForTimeout(300)
  const ta = page.locator('#ta')
  await ta.click()
  await ta.fill('This guide has a recieve misspelling and the rest of the sentence is plain English text.')
  await waitForMarks(['recieve'], 180000)
  await page.waitForSelector('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion', { timeout: 60000 })
  const info = await page.evaluate(() => {
    const popup = document.getElementById('kotoshu-popup')
    return { language: popup.dataset.language, semantic: popup.dataset.semantic }
  })
  assert.equal(info.language, 'en')
  assert.equal(info.semantic, 'true')
})

test('options: disabling the site stops all checking there', async () => {
  const optionsPage = await openOptions()
  await saveOptions(optionsPage, { language: 'en', personalWords: '', disabledSites: '127.0.0.1' })
  await optionsPage.close()

  await page.reload({ waitUntil: 'load' })
  await page.waitForTimeout(300)
  const ta = page.locator('#ta')
  await ta.click()
  await ta.fill('teh recieve seperate')
  await page.waitForTimeout(1500)
  const marked = await marks()
  assert.deepEqual(marked, [], `no marks expected on a disabled site: ${JSON.stringify(marked)}`)
  assert.equal(await page.locator('#kotoshu-popup').count(), 0, 'no popup on a disabled site')
})

test('network: only the fixture page and checksummed artifact hosts were contacted', async () => {
  // 1. Page-level requests never leave the fixture origin.
  assert.ok(fixtureRequests.length > 0, 'fixture page made its document request')
  for (const url of fixtureRequests) {
    assert.ok(url.startsWith(fixtureOrigin), `page request left the fixture origin: ${url}`)
  }

  // 2. Browser-wide CDP network log: every non-extension, non-fixture URL
  //    resolves to an artifact host.
  const artifactUrls = []
  const disallowed = []
  for (const { url } of cdpRequests) {
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (parsed.protocol === 'chrome-extension:' || parsed.protocol === 'data:' || parsed.protocol === 'blob:') continue
    if (parsed.origin === fixtureOrigin) continue
    if (ARTIFACT_HOSTS.has(parsed.hostname)) artifactUrls.push(url)
    else disallowed.push(url)
  }
  assert.deepEqual(disallowed, [], 'no requests to hosts outside the artifact mirror allowlist')
  assert.ok(
    artifactUrls.some((url) => url.includes('registry.json')),
    `expected the registry JSON fetch in the CDP network log: ${JSON.stringify(artifactUrls)}`,
  )
  assert.ok(
    artifactUrls.some((url) => url.includes('/packs/en-')),
    `expected the en language pack fetch in the CDP network log: ${JSON.stringify(artifactUrls)}`,
  )

  // 3. The offscreen engine host's own Resource Timing entries: only
  //    registry artifacts (or its own extension files).
  const { result } = await cdp.send('Target.getTargets')
  const offscreen = result.targetInfos.find((target) => target.url.endsWith('/offscreen.html'))
  assert.ok(offscreen, 'the offscreen engine host target is present')
  const attached = await cdp.send('Target.attachToTarget', { targetId: offscreen.targetId, flatten: true })
  const evaluated = await cdp.send(
    'Runtime.evaluate',
    { expression: 'JSON.stringify(performance.getEntriesByType("resource").map((entry) => entry.name))', returnByValue: true },
    attached.result.sessionId,
  )
  const resources = JSON.parse(evaluated.result.result.value)
  assert.ok(resources.length >= 2, `engine host resource entries: ${JSON.stringify(resources)}`)
  for (const url of resources) {
    const parsed = new URL(url)
    if (parsed.protocol === 'chrome-extension:') continue
    assert.ok(ARTIFACT_HOSTS.has(parsed.hostname), `engine host fetched a non-artifact URL: ${url}`)
  }
  assert.ok(resources.some((url) => url.includes('registry.json')), 'registry JSON was fetched by the engine host')
  assert.ok(resources.some((url) => url.includes('/packs/en-')), 'en language pack was fetched by the engine host')
  console.log(`artifact hosts observed: ${JSON.stringify([...new Set(artifactUrls.map((url) => new URL(url).hostname))])}; engine host resources: ${resources.length}`)
})
