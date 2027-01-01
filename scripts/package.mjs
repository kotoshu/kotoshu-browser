#!/usr/bin/env node
// Zips dist/chromium and dist/firefox into artifacts/kotoshu-browser-<version>-<target>.zip
// and prints each SHA-256. Run after `node scripts/build.mjs` (or use
// `npm run package`, which builds first).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const artifacts = path.join(root, 'artifacts')
mkdirSync(artifacts, { recursive: true })
const sums = []

for (const target of ['chromium', 'firefox']) {
  const dist = path.join(root, 'dist', target)
  if (!existsSync(path.join(dist, 'manifest.json'))) {
    console.error(`dist/${target} is not built; run npm run build first`)
    process.exitCode = 1
    continue
  }
  const name = `kotoshu-browser-${pkg.version}-${target}.zip`
  const zipPath = path.join(artifacts, name)
  rmSync(zipPath, { force: true })
  execFileSync('zip', ['-qr', '-X', zipPath, '.'], { cwd: dist })
  const sha256 = createHash('sha256').update(readFileSync(zipPath)).digest('hex')
  sums.push(`${sha256}  ${name}`)
  console.log(`${path.relative(root, zipPath)}  sha256:${sha256}`)
}

if (sums.length === 2) {
  writeFileSync(path.join(artifacts, 'SHA256SUMS'), sums.join('\n') + '\n')
}
