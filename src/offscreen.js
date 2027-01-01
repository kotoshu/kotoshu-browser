// Hidden offscreen document (Chromium): hosts the Kotoshu wasm engine.
//
// A module service worker cannot call dynamic import(), which
// @kotoshu/worker uses to load the wasm glue; an offscreen extension page
// can. The background worker sends engine commands here with
// runtime.sendMessage and receives engine events relayed back the same
// way. Nothing is rendered and no user text is read from this page.
import { createEngine } from './vendor/worker/index.js'

const api = globalThis.browser ?? globalThis.chrome

const engine = createEngine(
  (event) => {
    api.runtime.sendMessage({ source: 'kotoshu-engine', event }).catch(() => {})
  },
  {
    pack: true,
    cacheName: 'kotoshu-browser-v1',
    engineSource: {
      glue: api.runtime.getURL('vendor/kotoshu_wasm_bg.js'),
      wasm: api.runtime.getURL('vendor/kotoshu_wasm_bg.wasm'),
    },
  },
)

api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== 'kotoshu-engine' || !message.command) return false
  sendResponse({ accepted: true })
  void engine.handle(message.command).catch((error) => {
    console.error('[kotoshu] engine command failed', error)
  })
  return false
})
