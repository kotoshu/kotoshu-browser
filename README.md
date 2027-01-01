# kotoshu-browser

A Manifest V3 browser extension that underlines misspellings and offers
ranked suggestions in `textarea`, text-like `input` and `contenteditable`
fields, using the Kotoshu wasm engine ([`@kotoshu/wasm`](https://www.npmjs.com/package/@kotoshu/wasm)
1.1.0 and [`@kotoshu/worker`](https://www.npmjs.com/package/@kotoshu/worker)
0.1.1) bundled into the extension.

- **Local by construction.** Every check, detection and suggestion runs
  inside the extension; the text you type never leaves the browser and the
  content script performs no network requests. The only network calls
  anywhere in the extension are the engine's artifact downloads from the
  pinned Kotoshu registry mirrors (registry JSON v1.8.0, language packs,
  model tiers, dictionaries) — see [Privacy](#privacy-by-construction).
- **Chromium first, Firefox build from the same code.** One `src/` tree
  builds `dist/chromium` (MV3 service worker + offscreen engine host) and
  `dist/firefox` (MV3 event-page background), each with its own manifest.
- **Language packs for en, de and pt**, with per-resource dictionary
  fallback for other languages, and a semantic (mini-tier) rerank when the
  tier is available.

## Install (load unpacked)

Requirements: Node 22 or newer (built and tested on Node 26, CI on Node 22; the smoke test uses the global `WebSocket` to talk to the DevTools protocol).

```bash
npm ci
npm run build          # builds dist/chromium and dist/firefox
```

### Chromium

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and choose `dist/chromium/` in this repository.
3. Open the extension's **Options** (extension details → Extension options
   or right-click the toolbar icon) to choose the language and tier.

### Firefox (build path verified manually; manual fixture steps)

The Firefox target is built from the same source; the automated smoke test in
CI runs Chromium only. The Firefox build was verified manually on Firefox
162.0.2 with `tests/firefox-check.mjs` (see [Status](#status)): 6/6 checks
passed against the unpacked `dist/firefox` loaded as a temporary add-on. To
run that check yourself:

```bash
npm run build
npm install --no-save selenium-webdriver geckodriver
FIREFOX_BIN=/path/to/firefox npm run test:firefox
```

To try the extension by hand:

1. `npm run build` produces `dist/firefox/`.
2. Open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…**
   and select `dist/firefox/manifest.json`.
3. Serve the fixture page over http and open it (content scripts do not run
   on `file://` pages unless you enable that in the extension settings):

   ```bash
   python3 -m http.server 8000 --directory tests/fixtures
   # open http://localhost:8000/
   ```

4. In the textarea type `I recieved teh seperate leters`. Expect wavy
   underlines (the overlay layer), a Kotoshu panel listing each word with
   ranked suggestions, and clicking a suggestion replaces the word. In the
   contenteditable box, misspellings are underlined through the CSS Custom
   Highlight API.

Requirements: Firefox 140 or newer (`browser_specific_settings.gecko.strict_min_version`
is `140.0`; the CSS Custom Highlight API used for contenteditable underlines
shipped in Firefox 140).

## What it does

- Checks the focused editable field 250 ms after typing stops (and 120 ms
  after focus).
- Underlines misspellings:
  - `textarea` and text-like `input` (`text`, `search`, `email`, `url`; never
    `password`, `number`, etc.): a positioned mirror overlay with wavy
    decoration, synced on scroll and resize. The field's own value and
    styling are not modified.
  - `contenteditable`: `CSS.highlights` ranges over the text nodes with an
    injected `::highlight(kotoshu-misspelling)` style. The DOM inside the
    editable is never mutated for highlighting.
- Shows a panel listing each flagged word with up to five ranked suggestions
  (the engine returns eight; the panel shows the top five). Clicking a
  suggestion replaces that word in the field and re-checks.
- **Add to personal words** from the panel adds the word to the options list;
  the word is not flagged again on any site.
- Options: language (pinned or `auto`), suggestion tier (`semantic` or
  dictionary only), personal words, disabled sites.
- The toolbar popup shows the engine status and a per-site disable toggle.

## Options

Stored in `chrome.storage.sync` and read by the options page, the popup and
the content script. Changes apply to open tabs immediately.

| Option | Default | Values |
|---|---|---|
| Language | `en` | `en`, `de`, `pt`, `fr`, `es`, `it`, `nl`, `sv`, `ru`, or `auto` (lid-176 detection; falls back to `en` if detection is unavailable) |
| Suggestion tier | `semantic` | `semantic` (mini tier rerank) or `dictionary` (no model download) |
| Personal words | empty | one word per line; matched case-insensitively, never flagged |
| Disabled sites | empty | one hostname per line; a hostname also matches its subdomains; Kotoshu does nothing on a disabled site |

## Privacy by construction

- Checking, language detection and suggestions run in the extension's
  background context — on Chromium the engine lives in a hidden offscreen
  document (`offscreen.html`), on Firefox in the background scripts module.
  The content script only exchanges runtime messages with the extension's
  own worker; it never calls `fetch`, `XMLHttpRequest` or any network API.
- No text you type is sent anywhere. There is no telemetry, no analytics and
  no account.
- The only network requests are artifact downloads made by the bundled
  `@kotoshu/worker` engine core:
  - `https://raw.githubusercontent.com/kotoshu/models-fasttext-onnx/v1.8.0/registry.json`
    (the pinned registry), then the checksummed artifacts it points at —
    language packs under `.../main/packs/`, model tiers under
    `.../main/models/` (mirror URLs from the registry), and the lid-176
    model for `auto` detection;
  - `https://cdn.jsdelivr.net/gh/kotoshu/dictionaries@<pin>/...` when a
    language has no pack and falls back to per-resource dictionary files.
- Both hosts are the only entries in `host_permissions`, `scripts/build.mjs`
  fails the build if any shipped file references another remote origin, and
  the Playwright smoke test asserts through the DevTools protocol that no
  request from any extension context leaves the artifact-host allowlist.
- Downloaded artifacts are persisted in the extension's Cache Storage; the
  language pack is one file whose sections are sha256-verified inside
  `loadPack`, so a corrupt or truncated download rejects instead of
  half-loading.
- No remote code: the wasm glue module (`kotoshu_wasm_bg.js`) and binary
  (`kotoshu_wasm_bg.wasm`) are bundled in the extension; the service
  worker's CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.

## Architecture

| File | Role |
|---|---|
| `manifest/chromium.json`, `manifest/firefox.json` | Source manifests; the build injects the version from `package.json` |
| `src/background.js` | Message protocol (`kotoshu:check`, `kotoshu:suggest`, `kotoshu:detect`, `kotoshu:load`, `kotoshu:status`), serialised engine queue, language resolution, request/event pairing. On Chromium it relays to the offscreen engine host; on Firefox it creates the engine directly |
| `src/offscreen.html`, `src/offscreen.js` | Chromium only: hidden offscreen document (`chrome.offscreen`, reason `WORKERS`) hosting `createEngine`. MV3 service workers disallow dynamic `import()`, which `@kotoshu/worker` uses to load the wasm glue module |
| `src/content.js` | Focus tracking, field extraction, overlay / CSS Custom Highlight rendering, suggestion panel, replacement, personal-word and site-disable handling |
| `src/lib/text.js` | Pure helpers shared with the unit tests: tokenizer matching the engine's word regex, flagged/personal matching, site matching, range replacement, option parsing, node-to-flat-text mapping |
| `src/options.html`, `src/options.js` | Options page |
| `src/popup.html`, `src/popup.js` | Toolbar popup: engine status and per-site disable toggle |
| `scripts/build.mjs` | Copies `src/`, vendors `@kotoshu/wasm` and `@kotoshu/worker` from `node_modules`, adds icons and the manifest, verifies bundle origins |
| `scripts/make-icons.mjs` | Generates `assets/icons/icon{16,32,48,128}.png` with a zero-dependency PNG encoder |
| `scripts/package.mjs` | Zips `dist/<target>` into `artifacts/` and prints SHA-256 |
| `tests/unit/*.test.mjs` | `node --test` unit tests (text helpers, manifests, static bundle invariants) |
| `tests/smoke.test.mjs` | Playwright smoke test against the unpacked `dist/chromium` build |

Engine facts the extension relies on (from `@kotoshu/worker` 0.1.1):

- `createEngine` is configured with `pack: true`, `cacheName: 'kotoshu-browser-v1'`
  and an `engineSource` pointing at the bundled wasm glue/binary via
  `runtime.getURL` (the package's default CDN loader is never used).
- After `load`, the content script's check request asks for the semantic
  tier (`semantic {enable: true}`); after a pack load the mini model is
  already resident, so the rerank adds no fetch. If a language has no mini
  tier the engine reports `semantic-status unavailable` and suggestions
  fall back to dictionary-only.
- Misspelled words are tokenised in the content script with the same pattern
  the engine uses (`/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu`) and matched
  against the engine's `checked.words` result case-insensitively.

## Build, test, package

```bash
npm run build          # dist/chromium + dist/firefox (also checks bundle origins)
npm run test:unit      # 19 unit tests, no browser or network needed
npx playwright install chromium   # once per machine (matches Playwright 1.66.1)
npm run test:smoke     # loads dist/chromium in headless Chromium against the fixture
npm test               # unit + smoke
npm run package        # build + zip dist/* into artifacts/ and print SHA-256
```

The first smoke run downloads the registry JSON, the English language pack
(~15 MB) and the lid-176 model from `raw.githubusercontent.com`; later runs
reuse the extension Cache Storage inside the test profile. The test profile
is created under `~/.cache/kotoshu-browser-tests/` (override with
`KOTOSHU_TEST_TMP`) and removed on exit.

CI (`.github/workflows/ci.yml`) runs `npm ci`, the build, the unit tests,
installs Chromium for Playwright, runs the smoke test, packages both zips and
uploads them as a workflow artifact.

## Status

Executed locally on 2027-01-02 (macOS, Node 26.15.1, headless):

- Unit tests: 19 passing.
- Playwright smoke test (headless Chromium 161 via Playwright 1.66.1,
  unpacked `dist/chromium`):
  8 passing — textarea check + underline + ranked suggestion click;
  multiple misspellings + second replacement; text `input` underline;
  `contenteditable` CSS Custom Highlight + replacement; personal words;
  `auto` language detection (lid-176 → `en`); site disable; and the network
  assertion via the DevTools protocol (offscreen engine host fetched only
  `registry.json`, the en pack, and the lid-176 model files, all from
  `raw.githubusercontent.com`).
- Semantic tier: the smoke test asserts the popup reports `semantic` tier
  and that `receive` is ranked first for `recieve` through the pack's mini
  model.
- **Firefox** (manual check, not in CI — the CI image has no Firefox):
  `tests/firefox-check.mjs` (`npm run test:firefox` after `npm install
  --no-save selenium-webdriver geckodriver`) installs the unpacked
  `dist/firefox` as a temporary add-on in a headless Firefox session and
  asserts the textarea overlay marks and ranked suggestion (`receive` first
  for `recieve`), the semantic tier active, click-to-replace, the
  contenteditable CSS Custom Highlight underline, and click-to-replace in
  contenteditable. Executed on 2027-01-02 with Firefox 162.0.2 (macOS
  arm64): 6/6 checks passed. The network allowlist assertion runs in the
  Chromium smoke test only (through the DevTools protocol); Firefox runs
  the same bundle and code. The unit tests also validate the Firefox
  manifest (gecko id, minimum version, event-page module background, no
  `offscreen` permission).

Not executed here (owner-gated):

- **Store listings**: no submission to the Chrome Web Store or AMO; see
  `store/README.md`.

## Limits

- **Dictionary + semantic mini tier only.** The wasm build of the engine
  ships the spelling dictionary, ranked suggestion sweep, the mini-tier
  semantic rerank, language packs and lid-176 detection. **Neural grammar
  correction is not shipped in the wasm build** and is not offered by this
  extension.
- **Language packs exist for en, de and pt** in registry v1.8.0. Other
  languages fall back to per-resource dictionary files from the pinned
  `kotoshu/dictionaries` commit, and the semantic tier works only where the
  registry carries a `mini` tier for the language. The options page lists
  ten common language codes; other codes are accepted through the stored
  setting if their dictionaries exist at the pin.
- **Analysis cap**: only the first 5000 UTF-16 code units of the focused
  field are sent for checking; text after that is not underlined.
- **Per text node**: for `contenteditable`, text nodes are joined into one
  flat string with a space inserted between two nodes that would otherwise
  merge a word; words split across inline elements are checked as parts.
- **Highlight API**: contenteditable underlining uses the CSS Custom
  Highlight API (Chromium 105+, Firefox 140+). Without it, contenteditable
  fields are still checked and the suggestion panel still works, but no
  underline is drawn there.
- **Personal words** are exact case-insensitive whole-word matches; they are
  not fed to the engine's affix rules.
- **Suggestions** are the engine's top five rows; a replacement substitutes
  the suggested word itself (no sentence-level rewriting).
- **Auto detection** downloads the lid-176 model and vocabulary (~2.8 MB)
  on first use from the registry mirror and falls back to `en` when the
  model is unavailable.
- **Mirror availability**: first use of a language requires network access
  to `raw.githubusercontent.com` (and `cdn.jsdelivr.net` for non-pack
  dictionary fallback); after the artifacts are cached in Cache Storage,
  checks work offline.
- The extension checks one focused field at a time and does not run on
  browser-internal pages (`chrome://`, `about:`), extension pages, or
  `file://` pages unless the browser grants file access.

## Store artefacts and listings

- `npm run package` writes `artifacts/kotoshu-browser-0.1.0-chromium.zip`
  and `artifacts/kotoshu-browser-0.1.0-firefox.zip` (both committed).
- Listing metadata, permission justifications and the owner-gated
  submission checklist are in `store/` — see [`store/README.md`](store/README.md).
  No store account was created and nothing was submitted.

## Licence

BSD-2-Clause, same as Kotoshu (see `LICENSE`).
