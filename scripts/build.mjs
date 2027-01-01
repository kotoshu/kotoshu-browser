#!/usr/bin/env node
// Builds dist/chromium/ and dist/firefox/ from src/, the bundled
// @kotoshu/wasm + @kotoshu/worker packages, the generated icons and the
// per-browser manifest. Zero dependencies beyond the npm packages
// installed in node_modules.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const TARGETS = ['chromium', 'firefox']
const SRC_FILES = ['background.js', 'offscreen.html', 'offscreen.js', 'content.js', 'options.html', 'options.js', 'popup.html', 'popup.js']
const WASM_FILES = ['kotoshu_wasm_bg.js', 'kotoshu_wasm_bg.wasm']
const WORKER_FILES = ['index.js', 'engine-core.js', 'semantic-merge.js']
const ICON_SIZES = [16, 32, 48, 128]

// Every remote origin referenced anywhere in the shipped bundle must be one
// of the pinned artifact hosts. The engine's own string constants keep the
// CDN fallback URL alongside the paths it actually resolves, so this is the
// build-time guard on "no network calls other than artifact downloads".
const ALLOWED_ORIGINS = new Set(['https://raw.githubusercontent.com', 'https://cdn.jsdelivr.net'])

function listFiles(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(full))
    else files.push(full)
  }
  return files
}

function checkBundle(out, target) {
  const disallowed = new Set()
  for (const file of listFiles(out)) {
    if (!/\.(js|html|json)$/.test(file)) continue
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/https?:\/\/[^\s'"`<>)\\}]+/g)) {
      const url = match[0]
      let origin
      try {
        origin = new URL(url).origin
      } catch {
        continue
      }
      if (!ALLOWED_ORIGINS.has(origin)) disallowed.add(`${path.relative(out, file)}: ${url}`)
    }
  }
  if (disallowed.size > 0) {
    throw new Error(`dist/${target} references origins outside the artifact allowlist:\n  ${[...disallowed].join('\n  ')}`)
  }
}

function copyFile(from, to) {
  mkdirSync(path.dirname(to), { recursive: true })
  cpSync(from, to)
}

function buildTarget(target) {
  const out = path.join(root, 'dist', target)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })

  for (const file of SRC_FILES) {
    copyFile(path.join(root, 'src', file), path.join(out, file))
  }
  copyFile(path.join(root, 'src', 'lib', 'text.js'), path.join(out, 'lib', 'text.js'))

  // The engine modules are bundled with the extension: MV3 CSP forbids
  // importing remote code, and the issue requires the only network calls
  // to be artifact downloads.
  for (const file of WASM_FILES) {
    copyFile(path.join(root, 'node_modules', '@kotoshu', 'wasm', file), path.join(out, 'vendor', file))
  }
  for (const file of WORKER_FILES) {
    copyFile(path.join(root, 'node_modules', '@kotoshu', 'worker', file), path.join(out, 'vendor', 'worker', file))
  }

  for (const size of ICON_SIZES) {
    copyFile(path.join(root, 'assets', 'icons', `icon${size}.png`), path.join(out, 'icons', `icon${size}.png`))
  }

  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest', `${target}.json`), 'utf8'))
  manifest.version = pkg.version
  writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

  checkBundle(out, target)
  console.log(`built dist/${target} (kotoshu-browser ${pkg.version})`)
}

for (const target of TARGETS) buildTarget(target)
