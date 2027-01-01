#!/usr/bin/env node
// Firefox fixture check for the unpacked Firefox build (dist/firefox).
//
// Not part of `npm test` or CI (CI has no Firefox): this is the repeatable
// script behind the manual Firefox verification in README.md and the docs
// page. It serves tests/fixtures/index.html on 127.0.0.1, installs
// dist/firefox as a temporary WebExtension in a headless Firefox session
// (selenium-webdriver + geckodriver) and asserts the same core behaviour as
// the Chromium smoke test: overlay underlines and ranked suggestions in a
// textarea, the semantic tier, click-to-replace, and the contenteditable
// CSS Custom Highlight underline and replacement.
//
// Prerequisites (not added to package.json to keep `npm ci` in CI small):
//   npm install --no-save selenium-webdriver geckodriver
//   npm run build
//   FIREFOX_BIN=/path/to/firefox npm run test:firefox
//
// FIREFOX_BIN may be omitted when Firefox is at a standard location.
// GECKODRIVER_CACHE_DIR defaults to ~/.cache/kotoshu-browser-firefox.
//
// The check uses a temporary HOME (CFFIXED_USER_HOME on macOS) under the
// system temp directory so it never touches a real browser profile; the
// directory is removed at exit.

import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const extDir = path.join(repo, 'dist/firefox');
const fixturePath = path.join(here, 'fixtures/index.html');

function findFirefox() {
  if (process.env.FIREFOX_BIN) return process.env.FIREFOX_BIN;
  const candidates = [
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    '/usr/bin/firefox',
    '/usr/lib/firefox/firefox',
    '/snap/bin/firefox',
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitPort(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => {
          s.end();
          resolve();
        });
        s.on('error', reject);
      });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw new Error(`port ${port} not listening: ${error.message}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function main() {
  if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
    throw new Error(`missing ${extDir}/manifest.json — run "npm run build" first`);
  }
  const firefoxBin = findFirefox();
  if (!firefoxBin || !fs.existsSync(firefoxBin)) {
    throw new Error('Firefox not found: set FIREFOX_BIN to the firefox executable');
  }
  const gdCli = path.join(repo, 'node_modules/geckodriver/bin/geckodriver.js');
  if (!fs.existsSync(gdCli)) {
    throw new Error('geckodriver not installed: run "npm install --no-save selenium-webdriver geckodriver"');
  }

  const fixture = fs.readFileSync(fixturePath);
  const webPort = await freePort();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixture);
  });
  await new Promise((r) => server.listen(webPort, '127.0.0.1', r));
  const url = `http://127.0.0.1:${webPort}/`;

  // Ephemeral home + browser profile: never touches the user's Firefox.
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kotoshu-browser-firefox-'));
  const fakeHome = path.join(tempRoot, 'home');
  fs.mkdirSync(path.join(fakeHome, 'Library/Application Support/Firefox'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, 'Library/Caches'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, 'Library/Preferences'), { recursive: true });
  const driverCache =
    process.env.GECKODRIVER_CACHE_DIR ||
    path.join(os.homedir(), '.cache', 'kotoshu-browser-firefox');
  fs.mkdirSync(driverCache, { recursive: true });

  const gdPort = await freePort();
  const gdProc = spawn(process.execPath, [gdCli, '--port', String(gdPort)], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, GECKODRIVER_CACHE_DIR: driverCache, HOME: fakeHome, CFFIXED_USER_HOME: fakeHome },
  });
  let gdErr = '';
  gdProc.stderr.on('data', (d) => {
    gdErr += d;
  });
  await waitPort(gdPort);

  const options = new firefox.Options()
    .setBinary(firefoxBin)
    .addArguments('-headless')
    .setPreference('xpinstall.signatures.required', false)
    .setPreference('extensions.autoDisableScopes', 0);

  let driver;
  const results = [];
  const check = (label, ok, detail = '') => {
    results.push({ label, ok });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ' -- ' + detail : ''}`);
  };
  try {
    driver = await new Builder()
      .usingServer(`http://127.0.0.1:${gdPort}`)
      .forBrowser('firefox')
      .setFirefoxOptions(options)
      .build();
    const ext = await driver.installWebExtension(extDir, { permanent: false });
    console.log('installed extension', ext?.id ?? '(id n/a)');

    await driver.get(url);
    await driver.sleep(500);

    // textarea
    await driver.executeScript(`
      const ta = document.getElementById('ta');
      ta.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, 'This guide has a recieve misspelling.');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await driver.wait(async () => driver.executeScript(`
      const marks = document.querySelectorAll('#kotoshu-overlay .kotoshu-mark');
      const sugg = document.querySelector('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion[data-suggestion="receive"]');
      return marks.length > 0 && !!sugg;
    `), 180000, 'waiting for textarea underlines + receive suggestion');

    const taInfo = await driver.executeScript(`
      const marks = [...document.querySelectorAll('#kotoshu-overlay .kotoshu-mark')].map((m) => m.textContent);
      const popup = document.getElementById('kotoshu-popup');
      const sugg = [...document.querySelectorAll('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion')].map((s) => ({ word: s.dataset.suggestion }));
      return { marks, sugg, semantic: popup ? popup.dataset.semantic : null, tier: popup ? popup.dataset.tier : null };
    `);
    check('textarea overlay marks underline recieve', taInfo.marks.includes('recieve'), JSON.stringify(taInfo.marks));
    check('textarea popup top suggestion is receive', taInfo.sugg[0]?.word === 'receive', JSON.stringify(taInfo.sugg.slice(0, 3)));
    check('textarea semantic tier active', taInfo.semantic === 'true', JSON.stringify({ semantic: taInfo.semantic, tier: taInfo.tier }));

    await driver.executeScript(`
      document.querySelector('#kotoshu-popup .kotoshu-suggestion[data-suggestion="receive"]').click();
    `);
    await driver.wait(async () => driver.executeScript(
      `return document.getElementById('ta').value === 'This guide has a receive misspelling.';`,
    ), 15000, 'waiting for suggestion replacement');
    check('textarea suggestion click replaces word', true);

    // contenteditable
    await driver.executeScript(`
      const ce = document.getElementById('ce');
      ce.focus();
      ce.textContent = 'This has a recieve typo';
      ce.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await driver.wait(async () => driver.executeScript(`
      const h = window.CSS && CSS.highlights && CSS.highlights.get('kotoshu-misspelling');
      const sugg = document.querySelector('#kotoshu-popup .kotoshu-entry[data-word="recieve"] .kotoshu-suggestion[data-suggestion="receive"]');
      return !!h && h.size > 0 && !!sugg;
    `), 60000, 'waiting for contenteditable highlight + suggestion');

    const ceInfo = await driver.executeScript(`
      const h = CSS.highlights.get('kotoshu-misspelling');
      const text = h ? [...h].map((r) => r.toString()).join('|') : '';
      return { size: h ? h.size : 0, text };
    `);
    check('contenteditable CSS highlight covers recieve', ceInfo.text.includes('recieve'), JSON.stringify(ceInfo));

    await driver.executeScript(`
      document.querySelector('#kotoshu-popup .kotoshu-suggestion[data-suggestion="receive"]').click();
    `);
    await driver.wait(async () => driver.executeScript(
      `return document.getElementById('ce').textContent === 'This has a receive typo';`,
    ), 15000, 'waiting for contenteditable replacement');
    check('contenteditable suggestion click replaces word', true);
  } finally {
    if (driver) {
      try {
        await driver.quit();
      } catch {
        /* session already closed */
      }
    }
    gdProc.kill();
    server.close();
    // Firefox may still be flushing its profile files for a moment after quit.
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      await new Promise((r) => setTimeout(r, 500));
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup of the temp profile */
      }
    }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} Firefox checks passed`);
  if (failed.length && gdErr) {
    console.log('geckodriver stderr (tail):\n' + gdErr.split('\n').slice(-12).join('\n'));
  }
  process.exit(failed.length || results.length === 0 ? 1 : 0);
}

main().catch((error) => {
  console.error('ERROR', error);
  process.exit(1);
});
