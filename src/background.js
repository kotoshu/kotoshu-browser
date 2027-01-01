// Kotoshu background service worker (Chromium) / background script (Firefox).
//
// Owns the engine protocol seen by content scripts and extension pages
// (check / suggest / detect / status over runtime.sendMessage).
//
// Where the engine runs differs per browser:
// - Chromium MV3 service workers disallow dynamic import(), which
//   @kotoshu/worker needs to load the wasm glue module. The engine is
//   therefore hosted in a hidden offscreen document (chrome.offscreen,
//   reason WORKERS), whose module script imports the bundled
//   @kotoshu/wasm build. This worker relays engine messages to it and
//   pairs the events it posts back with pending requests.
// - Firefox MV3 backgrounds are event pages (a window-like context where
//   dynamic import is allowed), so the engine runs in the background
//   script directly.
//
// Privacy: the only network calls made anywhere in the extension are the
// engine's own artifact downloads — the pinned registry JSON and the
// checksummed packs / model tiers / dictionaries it points at. Checked
// text stays in extension memory and never leaves the browser.

import { createEngine } from './vendor/worker/index.js'

const api = globalThis.browser ?? globalThis.chrome

// Pinned defaults from @kotoshu/worker (registry v1.8.0: en/de/pt language
// packs, per-artifact fallback for every other language). The wasm engine
// is bundled locally instead of fetched from the CDN, so no remote script
// is ever loaded and the only requests are artifact downloads.
const ENGINE_OPTIONS = Object.freeze({
  pack: true,
  cacheName: 'kotoshu-browser-v1',
  engineSource: Object.freeze({
    glue: api.runtime.getURL('vendor/kotoshu_wasm_bg.js'),
    wasm: api.runtime.getURL('vendor/kotoshu_wasm_bg.wasm'),
  }),
})

const listeners = new Set()

function dispatchEngineEvent(event) {
  for (const listener of [...listeners]) {
    try {
      listener(event)
    } catch (error) {
      console.error('[kotoshu] event listener failed', error)
    }
  }
}

const hasOffscreen = Boolean(api.offscreen?.createDocument)
let localEngine = null
if (!hasOffscreen) {
  // Firefox: the background script is a window-like context; run the
  // engine in-process.
  localEngine = createEngine(dispatchEngineEvent, ENGINE_OPTIONS)
} else {
  api.runtime.onMessage.addListener((message) => {
    if (message?.source !== 'kotoshu-engine' || !message.event) return false
    dispatchEngineEvent(message.event)
    return false
  })
}

let offscreenPromise = null
async function ensureOffscreen() {
  if (!offscreenPromise) {
    offscreenPromise = (async () => {
      if (api.offscreen.hasDocument) {
        const exists = await api.offscreen.hasDocument()
        if (exists) return
      }
      try {
        await api.offscreen.createDocument({
          url: 'offscreen.html',
          reasons: ['WORKERS'],
          justification: 'Hosts the Kotoshu wasm engine in a module context; dynamic import is disallowed in a service worker.',
        })
      } catch (error) {
        // Another message may have created it concurrently.
        const message = String(error?.message || error)
        if (!/single offscreen|already/i.test(message)) throw error
      }
    })().catch((error) => {
      offscreenPromise = null
      throw error
    })
  }
  return offscreenPromise
}

async function sendToEngine(command) {
  if (localEngine) {
    await localEngine.handle(command)
    return
  }
  await ensureOffscreen()
  await api.runtime.sendMessage({ target: 'kotoshu-engine', command })
}

// Resolves with the first event matching `predicate`. Registered before the
// command is sent: engine-core posts synchronous events (check, load
// switch) inside handle(), so a listener registered afterwards would
// miss them.
function waitForEvent(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listeners.delete(listener)
      reject(new Error(`timed out waiting for ${label}`))
    }, timeoutMs)
    function listener(event) {
      if (!predicate(event)) return
      clearTimeout(timer)
      listeners.delete(listener)
      resolve(event)
    }
    listeners.add(listener)
  })
}

// One engine operation at a time: a fresh suggest-batch drops pending
// non-priority words, and load/semantic transitions must not interleave
// with checks.
let chain = Promise.resolve()
function exclusive(task) {
  const run = chain.then(task, task)
  chain = run.then(
    () => {},
    () => {},
  )
  return run
}

const state = {
  lang: null,
  tier: null, // 'semantic' | 'dictionary' | null (not loaded yet)
  packed: false,
  semantic: null,
  semanticDetail: null,
  semanticLang: null, // language the semantic layer was last attempted for
}

function status() {
  return {
    lang: state.lang,
    tier: state.tier,
    packed: state.packed,
    semantic: state.semantic === true,
    semanticDetail: state.semanticDetail,
  }
}

async function detectText(text) {
  const sample = String(text ?? '').slice(0, 2000)
  const waiter = waitForEvent(
    (event) => event.type === 'detected' || event.type === 'detect-error',
    180000,
    'language detection',
  )
  await sendToEngine({ type: 'detect', text: sample })
  const event = await waiter
  if (event.type === 'detect-error') throw new Error(event.message || 'language detection failed')
  return { language: event.code, score: event.score }
}

async function resolveLanguage(requested, text) {
  const setting = String(requested ?? '').trim().toLowerCase()
  if (setting && setting !== 'auto') return setting
  try {
    const detected = await detectText(text)
    if (detected.language && /^[a-z]{2,3}$/.test(detected.language)) return detected.language
  } catch {
    // Detection needs the lid-176 model; without it fall back to English.
  }
  return 'en'
}

async function ensureLoaded(language, tier) {
  const target = String(language || 'en')
  const wantTier = tier === 'dictionary' ? 'dictionary' : 'semantic'

  if (state.lang !== target) {
    state.lang = null
    state.packed = false
    state.semantic = null
    state.semanticDetail = null
    state.semanticLang = null
    state.tier = null
    const loaded = waitForEvent(
      (event) => (event.type === 'loaded' && event.lang === target) || event.type === 'load-error',
      180000,
      `load ${target}`,
    )
    await sendToEngine({ type: 'load', lang: target })
    const event = await loaded
    if (event.type === 'load-error') {
      throw new Error(event.message || `could not load the ${target} dictionary`)
    }
    state.lang = target
    state.packed = event.packed === true
  }

  if (wantTier === 'semantic') {
    // Attempt once per language: a missing or failed tier degrades to
    // dictionary-only suggestions and is not re-fetched on every keystroke.
    if (state.tier !== 'semantic' && state.semanticLang !== target) {
      const result = waitForEvent(
        (event) => event.type === 'semantic-status' && event.lang === target,
        120000,
        'semantic tier',
      )
      await sendToEngine({ type: 'semantic', enable: true, lang: target })
      const event = await result
      state.semanticLang = target
      state.semantic = event.state === 'ready'
      state.semanticDetail = event.detail ?? null
      state.tier = state.semantic ? 'semantic' : 'dictionary'
    }
  } else if (state.tier === 'semantic') {
    const result = waitForEvent((event) => event.type === 'semantic-status', 30000, 'semantic off')
    await sendToEngine({ type: 'semantic', enable: false })
    await result
    state.semanticLang = null
    state.semantic = false
    state.semanticDetail = null
    state.tier = 'dictionary'
  } else if (state.tier === null) {
    state.tier = 'dictionary'
    state.semantic = false
  }

  return status()
}

async function checkText({ language, tier, text }) {
  const body = String(text ?? '')
  const target = await resolveLanguage(language, body)
  await ensureLoaded(target, tier)
  const waiter = waitForEvent((event) => event.type === 'checked', 60000, 'check')
  await sendToEngine({ type: 'check', text: body })
  const event = await waiter
  return {
    language: target,
    words: event.words ?? [],
    tier: state.tier,
    semantic: state.semantic === true,
  }
}

async function suggestWords({ language, tier, items }) {
  const target = await resolveLanguage(language, '')
  await ensureLoaded(target, tier)

  const wanted = []
  const seen = new Set()
  for (const item of items || []) {
    const word = String(item?.word ?? '')
    const key = word.toLowerCase()
    if (!word || seen.has(key)) continue
    seen.add(key)
    wanted.push({ word, context: String(item?.context ?? '') })
  }
  if (wanted.length === 0) {
    return { language: target, tier: state.tier, semantic: state.semantic === true, results: [] }
  }

  const pending = new Set(wanted.map((item) => item.word))
  const received = new Map()
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      listeners.delete(listener)
      reject(new Error(`timed out waiting for suggestions (${[...pending].join(', ')})`))
    }, 90000)
    function listener(event) {
      if (event.type !== 'suggested' || !pending.has(event.word)) return
      pending.delete(event.word)
      received.set(event.word, {
        suggestions: event.suggestions ?? [],
        semantic: event.semantic === true,
      })
      if (pending.size === 0) {
        clearTimeout(timer)
        listeners.delete(listener)
        resolve()
      }
    }
    listeners.add(listener)
  })
  await sendToEngine({ type: 'suggest-batch', items: wanted })
  await done

  return {
    language: target,
    tier: state.tier,
    semantic: state.semantic === true,
    results: wanted.map((item) => {
      const row = received.get(item.word)
      return { word: item.word, suggestions: row.suggestions, semantic: row.semantic }
    }),
  }
}

const handlers = {
  'kotoshu:status': async () => ({ ...status() }),
  'kotoshu:load': async (message) => {
    const target = await resolveLanguage(message.language, message.text ?? '')
    await ensureLoaded(target, message.tier)
    return { ...status(), requested: message.language ?? null }
  },
  'kotoshu:detect': async (message) => detectText(message.text),
  'kotoshu:check': async (message) => checkText(message),
  'kotoshu:suggest': async (message) => suggestWords(message),
}

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const type = message?.type
  if (typeof type !== 'string' || !type.startsWith('kotoshu:')) return false
  const handler = handlers[type]
  if (!handler) {
    sendResponse({ ok: false, error: `unknown message: ${type}` })
    return false
  }
  exclusive(() => handler(message)).then(
    (result) => sendResponse({ ok: true, ...result }),
    (error) => sendResponse({ ok: false, error: String(error?.message || error) }),
  )
  return true
})
