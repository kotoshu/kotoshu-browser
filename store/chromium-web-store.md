# Chrome Web Store listing — kotoshu-browser

Status: **not submitted** (owner-gated: developer account, publisher
identity, screenshots). Version 0.1.0.

## Store listing

| Field | Value |
|---|---|
| Name | Kotoshu – offline proofreading |
| Short name | Kotoshu |
| Summary (max 132 chars) | Offline spell checking and ranked suggestions in text fields, powered by the Kotoshu wasm engine. |
| Category | Productivity → Tools (or Accessibility) |
| Language | English |
| Homepage URL | https://github.com/kotoshu/kotoshu-browser |
| Support URL | https://github.com/kotoshu/kotoshu-browser/issues |
| Privacy policy URL | https://github.com/kotoshu/kotoshu-browser#privacy-by-construction |
| Version | 0.1.0 |
| Package | `artifacts/kotoshu-browser-0.1.0-chromium.zip` |

### Detailed description

Underlines misspellings and shows ranked suggestions in textarea, input and
contenteditable fields. Checking runs entirely in the extension with the
Kotoshu wasm engine: the text you type is never sent anywhere.

- Works in textareas, text inputs and contenteditable editors.
- Ranked suggestions from the dictionary sweep and the semantic mini tier;
  click a suggestion to replace the word.
- Personal word list and per-site disable.
- Language selection (pinned or automatic detection), English, German and
  Portuguese language packs in one artifact each, with per-resource fallback
  for other languages.
- No account, no telemetry, no analytics.

The only network requests are downloads of the pinned Kotoshu artifacts
(registry JSON v1.8.0, language pack / model tier / dictionary files) from
`raw.githubusercontent.com` and `cdn.jsdelivr.net`. Neural grammar
correction is not included in the wasm engine build.

## Single purpose

Spell checking and ranked suggestions for text fields in web pages, checked
locally by the bundled Kotoshu engine.

## Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Saves the user's options (language, suggestion tier, personal words, disabled sites) in browser sync storage. |
| `activeTab` | Lets the toolbar popup read the current tab's hostname so the "Disable Kotoshu on this site" toggle can add or remove it from the disabled list. |
| `offscreen` | Hosts the bundled Kotoshu wasm engine in a hidden offscreen document; Manifest V3 service workers cannot dynamically import the wasm glue module. |
| Host permission `https://raw.githubusercontent.com/*` | Downloads the pinned Kotoshu models registry and the checksummed language packs and model files it lists. |
| Host permission `https://cdn.jsdelivr.net/*` | Downloads dictionary files (pinned `kotoshu/dictionaries` commit) for languages without a language pack. |

## Remote code

No remote code. The wasm engine (`kotoshu_wasm_bg.js` + `kotoshu_wasm_bg.wasm`)
and the `@kotoshu/worker` engine core are bundled in the package. The
extension CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.

## Data use

- Does not collect or transmit user data. Typed text stays in the page and
  the extension's background host; the only network requests are artifact
  downloads (no user content is sent).
- Does not sell data, does not use data for purposes unrelated to the single
  purpose, does not use data for creditworthiness or lending.
- No authentication, no cookies, no analytics.

## Screenshots (to capture)

1. Textarea with wavy underlines and the suggestion panel (1280×800).
2. Suggested replacement applied in the textarea.
3. Contenteditable field with underlines.
4. Options page (language, tier, personal words, disabled sites).

## Submission checklist (owner)

- [ ] Create/sign in to the Chrome Web Store developer dashboard.
- [ ] Verify the `kotoshu` publisher identity.
- [ ] Capture the screenshots above.
- [ ] Upload `artifacts/kotoshu-browser-0.1.0-chromium.zip`.
- [ ] Fill the listing fields, permission justifications and privacy
      practices from this file.
- [ ] Submit for review.
