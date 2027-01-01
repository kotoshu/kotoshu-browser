# Store artefacts and listings

Everything in this directory and in `artifacts/` is prepared for submission.
**Nothing has been submitted**: store accounts, credentials and signing keys
are owner-gated and none were created or used.

## Ready artefacts

| Artefact | SHA-256 |
|---|---|
| `artifacts/kotoshu-browser-0.1.0-chromium.zip` | see `artifacts/SHA256SUMS` |
| `artifacts/kotoshu-browser-0.1.0-firefox.zip` | see `artifacts/SHA256SUMS` |

`npm run package` rebuilds `dist/chromium` and `dist/firefox` from source
and re-zips them; zip metadata (timestamps) can change the hash even when
the file contents are identical.

## Listing metadata

- `chromium-web-store.md` — Chrome Web Store listing fields and permission
  justifications.
- `firefox-addons.md` — Firefox Add-ons (AMO) listing fields and data
  declarations.

Both list screenshots as *to be captured by the owner* from the fixture
page (`tests/fixtures/index.html`) or real pages.

## Owner-gated blockers

### Chrome Web Store

- Chrome Web Store developer account (one-time registration fee) and the
  account that owns the `kotoshu` publisher identity.
- Chrome Web Store API credentials (OAuth client id/secret or refresh token)
  if publishing is automated; uploading the zip through the developer
  dashboard works without API credentials.
- Listing review. The declared permissions (`storage`, `activeTab`,
  `offscreen`; host permissions for `raw.githubusercontent.com` and
  `cdn.jsdelivr.net`) and the single purpose statement must match the
  justification text in `chromium-web-store.md`.
- At least one screenshot (1280×800) and the privacy policy URL (the
  repository README section [Privacy by construction](../README.md#privacy-by-construction)).

### Firefox Add-ons (AMO)

- AMO account and API credentials (`web-ext sign --api-key --api-secret`) or
  an upload through the AMO developer hub, including the listed/unlisted
  choice.
- Signing of the add-on package (the gecko id is
  `kotoshu-browser@kotoshu.github.io`).
- AMO source-code upload if requested for review (source is this repository,
  built by `npm ci && npm run build`).

### Before either submission

- Capture screenshots (textarea suggestions, contenteditable underlines,
  options page) and record them in the listing files.
- Run the Firefox manual fixture steps in `README.md` in a real Firefox
  140+; only the Chromium build was exercised by the automated smoke test.
- Bump `version` in `package.json`, rebuild, repackage, update the hashes,
  and update the version rows in the listing files.
