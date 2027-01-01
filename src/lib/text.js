// Pure text helpers shared by the content script and the unit tests.
//
// Loaded as a classic content script (before content.js) and importable in
// Node for tests: it attaches a frozen namespace to globalThis and has no
// imports or exports, so it needs no bundler.
(function (global) {
  'use strict'

  // Same token pattern as @kotoshu/worker's engine-core check() WORD_RE, so
  // highlighted spans are exactly the tokens the engine flags.
  const WORD_SOURCE = "[\\p{L}\\p{M}]+(?:['’][\\p{L}\\p{M}]+)*"
  const WORD_RE = new RegExp(WORD_SOURCE, 'gu')

  // Analysis cap: text beyond this many UTF-16 code units is not checked.
  const MAX_TEXT = 5000

  const DEFAULT_OPTIONS = Object.freeze({
    language: 'en',
    tier: 'semantic',
    personalWords: [],
    disabledSites: [],
  })

  function tokenize(text) {
    const source = String(text ?? '')
    const tokens = []
    for (const match of source.matchAll(WORD_RE)) {
      const word = match[0]
      tokens.push({
        word,
        start: match.index,
        end: match.index + word.length,
        key: word.toLowerCase(),
      })
    }
    return tokens
  }

  function flaggedKeys(words) {
    const keys = new Set()
    for (const word of words || []) {
      const key = String(word).toLowerCase()
      if (key.length >= 2) keys.add(key)
    }
    return keys
  }

  function personalKeys(words) {
    const keys = new Set()
    for (const word of words || []) {
      const key = String(word).trim().toLowerCase()
      if (key) keys.add(key)
    }
    return keys
  }

  // Spans of tokens flagged by the engine, minus personal words. The engine
  // reports each misspelled word once in its first-seen original form
  // (`checked {words}`), so tokens match on their lowercased key.
  function findFlagged(text, flagged, personalWords) {
    const flaggedSet = flagged instanceof Set ? flagged : flaggedKeys(flagged)
    const personalSet = personalKeys(personalWords)
    const spans = []
    for (const token of tokenize(text)) {
      if (token.key.length < 2) continue
      if (!flaggedSet.has(token.key)) continue
      if (personalSet.has(token.key)) continue
      spans.push(token)
    }
    return spans
  }

  function normalizeSite(value) {
    let site = String(value ?? '').trim().toLowerCase()
    if (!site) return ''
    site = site.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    site = site.split('/')[0]
    site = site.replace(/:\d+$/, '').replace(/\.$/, '')
    if (site.startsWith('*.')) site = site.slice(2)
    return site
  }

  // A listed hostname disables itself and its subdomains. A leading "*."
  // is accepted and treated the same way. IP addresses match exactly.
  function isSiteDisabled(hostname, sites) {
    const host = normalizeSite(hostname)
    if (!host) return false
    for (const entry of sites || []) {
      const site = normalizeSite(entry)
      if (!site) continue
      if (host === site || host.endsWith('.' + site)) return true
    }
    return false
  }

  function replaceRange(text, start, end, replacement) {
    const source = String(text ?? '')
    const next = source.slice(0, start) + replacement + source.slice(end)
    return { text: next, caret: start + String(replacement).length }
  }

  function lineColumn(text, offset) {
    const source = String(text ?? '')
    const limit = Math.min(Math.max(0, offset), source.length)
    let line = 1
    let lineStart = 0
    for (let i = 0; i < limit; i++) {
      if (source.charCodeAt(i) === 10) {
        line++
        lineStart = i + 1
      }
    }
    return { line, column: limit - lineStart + 1 }
  }

  function contextAround(text, start, end, radius = 40) {
    const source = String(text ?? '')
    const from = Math.max(0, start - radius)
    const to = Math.min(source.length, end + radius)
    return source.slice(from, to).replace(/\s+/g, ' ').trim()
  }

  function splitLines(value) {
    if (Array.isArray(value)) {
      return value.map((item) => String(item).trim()).filter(Boolean)
    }
    return String(value ?? '')
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
  }

  function parseOptions(raw) {
    const input = raw && typeof raw === 'object' ? raw : {}
    const language =
      typeof input.language === 'string' && input.language.trim()
        ? input.language.trim().toLowerCase()
        : DEFAULT_OPTIONS.language
    const tier = input.tier === 'dictionary' ? 'dictionary' : 'semantic'
    return {
      language,
      tier,
      personalWords: splitLines(input.personalWords),
      disabledSites: splitLines(input.disabledSites),
    }
  }

  // Splits text into alternating unmarked / marked runs for the input
  // mirror overlay. Offsets refer to `text` (the analysed prefix).
  function overlaySegments(text, spans) {
    const source = String(text ?? '')
    const segments = []
    let cursor = 0
    for (const span of spans || []) {
      if (span.start < cursor || span.end > source.length) continue
      if (span.start > cursor) segments.push({ text: source.slice(cursor, span.start), marked: false })
      segments.push({ text: source.slice(span.start, span.end), marked: true, word: span.word })
      cursor = span.end
    }
    if (cursor < source.length) segments.push({ text: source.slice(cursor), marked: false })
    return segments
  }

  // Joins the text of consecutive DOM text nodes into one flat string while
  // returning each node's [start, end) range in it. A single space is
  // inserted between two nodes when the first ends and the second starts
  // with a word character, so words split across elements never merge.
  function joinNodeTexts(parts) {
    let text = ''
    const ranges = []
    const isWordChar = /[\p{L}\p{M}'’]/u
    for (const part of parts || []) {
      const value = String(part ?? '')
      if (!value) {
        ranges.push({ start: text.length, end: text.length })
        continue
      }
      if (text.length > 0 && isWordChar.test(text[text.length - 1]) && isWordChar.test(value[0])) {
        text += ' '
      }
      const start = text.length
      text += value
      ranges.push({ start, end: text.length })
    }
    return { text, ranges }
  }

  global.KotoshuText = Object.freeze({
    WORD_SOURCE,
    MAX_TEXT,
    DEFAULT_OPTIONS,
    tokenize,
    flaggedKeys,
    personalKeys,
    findFlagged,
    normalizeSite,
    isSiteDisabled,
    replaceRange,
    lineColumn,
    contextAround,
    splitLines,
    parseOptions,
    overlaySegments,
    joinNodeTexts,
  })
})(globalThis)
