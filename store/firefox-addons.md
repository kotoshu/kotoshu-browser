# Firefox Add-ons (AMO) listing — kotoshu-browser

Status: **not submitted** (owner-gated: AMO account/API credentials, signing,
screenshots). Version 0.1.0. The Firefox build was not executed in the
automated test suite — run the manual fixture steps in `README.md` in
Firefox 140+ before submitting.

## Listing

| Field | Value |
|---|---|
| Name | Kotoshu – offline proofreading |
| Summary (max 250 chars) | Offline spell checking and ranked suggestions in text areas, inputs and contenteditable fields, powered by the Kotoshu wasm engine. No text leaves the page. |
| Categories | Privacy & Security, Tools (or Language support) |
| Homepage URL | https://github.com/kotoshu/kotoshu-browser |
| Support URL | https://github.com/kotoshu/kotoshu-browser/issues |
| Privacy policy URL | https://github.com/kotoshu/kotoshu-browser#privacy-by-construction |
| Version | 0.1.0 |
| Add-on id | kotoshu-browser@kotoshu.github.io |
| Minimum Firefox | 140.0 (CSS Custom Highlight API) |
| Package | `artifacts/kotoshu-browser-0.1.0-firefox.zip` |

### Description

Underlines misspellings and shows ranked suggestions in textarea, text input
and contenteditable fields, using the Kotoshu wasm engine bundled inside the
extension. Checking, language detection and suggestions all run locally:
typed text never leaves the page, and there is no telemetry or account.

Features: wavy underlines in textarea/input (mirror overlay) and
contenteditable (CSS Custom Highlight API); ranked suggestions with click to
replace; personal word list; per-site disable; language selection (pinned or
automatic detection); English, German and Portuguese language packs; semantic
mini-tier reranking.

The only network requests are downloads of pinned Kotoshu artifacts from
`raw.githubusercontent.com` (registry v1.8.0, language packs, model files)
and `cdn.jsdelivr.net` (dictionary fallback for languages without a pack).
Neural grammar correction is not included in the wasm engine build.

## Permissions requested

| Permission | Reason |
|---|---|
| `storage` | Save options (language, suggestion tier, personal words, disabled sites) in browser sync storage. |
| `activeTab` | Read the current tab's hostname in the toolbar popup for the per-site disable toggle. |
| Host `raw.githubusercontent.com` | Download the pinned registry and checksummed language packs / model files. |
| Host `cdn.jsdelivr.net` | Download dictionary fallback files from the pinned dictionaries commit. |

(The Firefox build does not request `offscreen`; the engine runs in the
background script module.)

## Data collection

- No data collection or transmission. Typed text stays in the page and the
  extension's background context.
- No analytics, no telemetry, no accounts, no remote code.
- The only outbound requests are artifact downloads; no user content is
  included in them.

## Screenshots (to capture)

1. Textarea with wavy underlines and the suggestion panel.
2. Contenteditable field with underlines (Firefox 140+).
3. Options page.

## Submission checklist (owner)

- [ ] Create/sign in to the AMO developer hub.
- [ ] Run the manual Firefox fixture steps from `README.md` on Firefox 140+.
- [ ] Capture the screenshots above.
- [ ] Sign/upload `artifacts/kotoshu-browser-0.1.0-firefox.zip`
      (`web-ext sign` with AMO API key/secret, or the hub upload).
- [ ] Fill the listing fields, permissions and data declarations from this
      file; attach source if requested (source is this repository).
- [ ] Choose listed or unlisted distribution and submit.
