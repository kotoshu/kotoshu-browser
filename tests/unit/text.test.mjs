import { test } from 'node:test'
import assert from 'node:assert/strict'
import '../../src/lib/text.js'

const K = globalThis.KotoshuText

test('tokenize returns word offsets compatible with the engine word pattern', () => {
  const text = "This guide has a recieve misspelling; don't forget teh."
  const tokens = K.tokenize(text)
  assert.deepEqual(
    tokens.map((t) => t.word),
    ['This', 'guide', 'has', 'a', 'recieve', 'misspelling', "don't", 'forget', 'teh'],
  )
  for (const token of tokens) {
    assert.equal(text.slice(token.start, token.end), token.word)
  }
  const recieve = tokens.find((t) => t.word === 'recieve')
  assert.equal(recieve.start, 17)
  assert.equal(recieve.end, 24)
})

test('tokenize handles curly apostrophes and combining marks', () => {
  const text = 'It’s a café and donne\u0301e.'
  const tokens = K.tokenize(text)
  assert.deepEqual(
    tokens.map((t) => t.word),
    ['It’s', 'a', 'café', 'and', 'donne\u0301e'],
  )
  assert.equal(tokens[0].key, 'it’s')
})

test('findFlagged matches checked words case-insensitively and halves the spans', () => {
  const text = 'Recieve this. I also recieved it, but TEH rest is fine.'
  const spans = K.findFlagged(text, ['recieve', 'teh'], [])
  assert.deepEqual(
    spans.map((s) => s.word),
    ['Recieve', 'recieved', 'TEH'].filter((w) => w !== 'recieved'),
  )
  for (const span of spans) {
    assert.equal(text.slice(span.start, span.end), span.word)
  }
})

test('findFlagged respects personal words case-insensitively', () => {
  const text = 'recieve teh seperate'
  const spans = K.findFlagged(text, ['recieve', 'teh', 'seperate'], ['Recieve', 'TEH'])
  assert.deepEqual(spans.map((s) => s.word), ['seperate'])
})

test('findFlagged skips single-character tokens', () => {
  const spans = K.findFlagged('a b cd', ['a', 'b', 'cd'], [])
  assert.deepEqual(spans.map((s) => s.word), ['cd'])
})

test('findFlagged accepts a precomputed key set', () => {
  const keys = K.flaggedKeys(['Teh'])
  assert.deepEqual([...keys], ['teh'])
  const spans = K.findFlagged('teh TEH', keys, [])
  assert.equal(spans.length, 2)
})

test('isSiteDisabled matches exact host and subdomains, ignoring scheme and path', () => {
  assert.equal(K.isSiteDisabled('example.com', ['example.com']), true)
  assert.equal(K.isSiteDisabled('www.example.com', ['example.com']), true)
  assert.equal(K.isSiteDisabled('a.b.example.com', ['*.Example.com']), true)
  assert.equal(K.isSiteDisabled('127.0.0.1', ['http://127.0.0.1:8000/path']), true)
  assert.equal(K.isSiteDisabled('notexample.com', ['example.com']), false)
  assert.equal(K.isSiteDisabled('example.org', ['example.com']), false)
  assert.equal(K.isSiteDisabled('example.com', []), false)
  assert.equal(K.isSiteDisabled('example.com', ['', '  ']), false)
})

test('replaceRange replaces the span and reports the caret', () => {
  const result = K.replaceRange('a recieve b', 2, 9, 'receive')
  assert.equal(result.text, 'a receive b')
  assert.equal(result.caret, 9)
})

test('lineColumn maps 0-based offsets to 1-based line and column', () => {
  const text = 'one\ntwo three\nfour'
  assert.deepEqual(K.lineColumn(text, 0), { line: 1, column: 1 })
  assert.deepEqual(K.lineColumn(text, 4), { line: 2, column: 1 })
  assert.deepEqual(K.lineColumn(text, 8), { line: 2, column: 5 })
  assert.deepEqual(K.lineColumn(text, 14), { line: 3, column: 1 })
  assert.deepEqual(K.lineColumn(text, 999), { line: 3, column: 5 })
})

test('contextAround returns a whitespace-collapsed window', () => {
  const text = 'The quick brown fox jumps over the lazy dog recieve teh end'
  const start = text.indexOf('recieve')
  const context = K.contextAround(text, start, start + 7, 10)
  assert.equal(context.includes('recieve'), true)
  assert.equal(context.includes('\n'), false)
})

test('parseOptions normalises defaults and list inputs', () => {
  assert.deepEqual(K.parseOptions({}), {
    language: 'en',
    tier: 'semantic',
    personalWords: [],
    disabledSites: [],
  })
  assert.deepEqual(
    K.parseOptions({
      language: ' DE ',
      tier: 'dictionary',
      personalWords: ['Kotoshu', ' recieve ', ''],
      disabledSites: 'example.com\n example.org ',
    }),
    {
      language: 'de',
      tier: 'dictionary',
      personalWords: ['Kotoshu', 'recieve'],
      disabledSites: ['example.com', 'example.org'],
    },
  )
  assert.equal(K.parseOptions({ tier: 'other' }).tier, 'semantic')
  assert.equal(K.parseOptions(null).language, 'en')
})

test('overlaySegments splits text into marked and unmarked runs', () => {
  const text = 'This guide has a recieve misspelling.'
  const spans = K.findFlagged(text, ['recieve'], [])
  const segments = K.overlaySegments(text, spans)
  assert.deepEqual(segments, [
    { text: 'This guide has a ', marked: false },
    { text: 'recieve', marked: true, word: 'recieve' },
    { text: ' misspelling.', marked: false },
  ])
  assert.equal(segments.map((s) => s.text).join(''), text)
})

test('overlaySegments with no spans returns the whole text unmarked', () => {
  assert.deepEqual(K.overlaySegments('hello world', []), [{ text: 'hello world', marked: false }])
})

test('joinNodeTexts separates adjacent nodes and maps ranges', () => {
  const { text, ranges } = K.joinNodeTexts(['rec', 'ieve now', '', 'teh'])
  // "rec" + "ieve" would merge into one word, so a separator is inserted.
  assert.equal(text, 'rec ieve now teh')
  assert.deepEqual(ranges, [
    { start: 0, end: 3 },
    { start: 4, end: 12 },
    { start: 12, end: 12 },
    { start: 13, end: 16 },
  ])
  const spans = K.findFlagged(text, ['ieve', 'teh'], [])
  assert.deepEqual(spans.map((s) => s.word), ['ieve', 'teh'])
  assert.equal(text.slice(ranges[3].start, ranges[3].end), 'teh')
})

test('joinNodeTexts keeps inline punctuation joined as separate nodes without a separator', () => {
  const { text, ranges } = K.joinNodeTexts(['recieve', ' teh'])
  assert.equal(text, 'recieve teh')
  assert.deepEqual(ranges, [
    { start: 0, end: 7 },
    { start: 7, end: 11 },
  ])
})
