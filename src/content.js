// Kotoshu content script.
//
// Watches the focused editable field (textarea, text-like input,
// contenteditable), asks the background worker to check it, underlines
// misspellings and shows a suggestion panel. This script performs no
// network requests: its only outbound calls are runtime messages to the
// extension's own service worker.
(function () {
  'use strict'

  const K = globalThis.KotoshuText
  if (!K || globalThis.__kotoshuContentLoaded) return
  globalThis.__kotoshuContentLoaded = true

  const api = globalThis.browser ?? globalThis.chrome
  if (!api?.runtime?.sendMessage) return

  const POPUP_ID = 'kotoshu-popup'
  const OVERLAY_ID = 'kotoshu-overlay'
  const STYLE_ID = 'kotoshu-style'
  const HIGHLIGHT_NAME = 'kotoshu-misspelling'
  const INPUT_TYPES = new Set(['text', 'search', 'email', 'url'])
  const DEBOUNCE_MS = 250
  const FOCUS_DELAY_MS = 120
  const MAX_SUGGESTIONS = 5
  const CONTEXT_RADIUS = 40

  let options = K.parseOptions({})
  let siteDisabled = false
  let activeField = null
  let current = null
  let checkSeq = 0
  let debounceTimer = null
  let overlayEl = null
  let styleEl = null
  let popupEl = null
  let dismissedFor = ''

  // ---- options ------------------------------------------------------------

  async function loadOptions() {
    try {
      const raw = await api.storage.sync.get(['language', 'tier', 'personalWords', 'disabledSites'])
      options = K.parseOptions(raw)
    } catch {
      options = K.parseOptions({})
    }
    applySiteState()
  }

  function applySiteState() {
    siteDisabled = K.isSiteDisabled(location.hostname, options.disabledSites)
    if (siteDisabled) teardown()
  }

  if (api.storage?.onChanged?.addListener) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return
      loadOptions().then(() => {
        if (siteDisabled) return
        const field = editableFrom(document.activeElement) || activeField
        if (field && field.isConnected) scheduleCheck(FOCUS_DELAY_MS, field)
      })
    })
  }

  // ---- DOM helpers --------------------------------------------------------

  function isOwnNode(node) {
    const element = node?.nodeType === 1 ? node : node?.parentElement
    return Boolean(element?.closest?.(`#${POPUP_ID}, #${OVERLAY_ID}`))
  }

  function editableFrom(el) {
    if (!el || el.nodeType !== 1) return null
    if (el instanceof HTMLTextAreaElement) {
      return el.disabled || el.readOnly ? null : el
    }
    if (el instanceof HTMLInputElement) {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (INPUT_TYPES.has(type) && !el.disabled && !el.readOnly) return el
      return null
    }
    if (el.isContentEditable && el.matches?.('[contenteditable]:not([contenteditable="false"])')) {
      return el
    }
    return null
  }

  function extractField(field) {
    if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
      return { kind: 'value', text: field.value || '', nodes: null, ranges: null }
    }
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
    const nodes = []
    const parts = []
    let node
    while ((node = walker.nextNode())) {
      nodes.push(node)
      parts.push(node.nodeValue || '')
    }
    const { text, ranges } = K.joinNodeTexts(parts)
    return { kind: 'contenteditable', text, nodes, ranges }
  }

  // ---- highlight rendering ------------------------------------------------

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return
    styleEl = document.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = `::highlight(${HIGHLIGHT_NAME}) { text-decoration: underline wavy #d93025; text-decoration-skip-ink: none; }`
    ;(document.head || document.documentElement).appendChild(styleEl)
  }

  function clearOverlay() {
    if (overlayEl) overlayEl.remove()
    overlayEl = null
  }

  function clearHighlights() {
    const highlights = globalThis.CSS?.highlights
    if (highlights?.has?.(HIGHLIGHT_NAME)) highlights.delete(HIGHLIGHT_NAME)
  }

  function ensureOverlay() {
    if (overlayEl && overlayEl.isConnected) return overlayEl
    overlayEl = document.createElement('div')
    overlayEl.id = OVERLAY_ID
    overlayEl.className = 'kotoshu-overlay'
    overlayEl.setAttribute('aria-hidden', 'true')
    Object.assign(overlayEl.style, {
      position: 'fixed',
      pointerEvents: 'none',
      zIndex: '2147483646',
      overflow: 'hidden',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'break-word',
      wordBreak: 'break-word',
      boxSizing: 'content-box',
      margin: '0',
      color: 'transparent',
      background: 'transparent',
      border: '0',
      textAlign: 'left',
    })
    document.documentElement.appendChild(overlayEl)
    return overlayEl
  }

  function geometryFor(field) {
    const cs = getComputedStyle(field)
    const rect = field.getBoundingClientRect()
    const px = (name) => parseFloat(cs[name]) || 0
    const bl = px('borderLeftWidth')
    const br = px('borderRightWidth')
    const bt = px('borderTopWidth')
    const bb = px('borderBottomWidth')
    const pl = px('paddingLeft')
    const pr = px('paddingRight')
    const pt = px('paddingTop')
    const pb = px('paddingBottom')
    return {
      cs,
      rect,
      left: rect.left + bl + pl - field.scrollLeft,
      top: rect.top + bt + pt - field.scrollTop,
      width: Math.max(0, rect.width - bl - br - pl - pr),
      height: Math.max(0, rect.height - bt - bb - pt - pb),
    }
  }

  function renderOverlay(field, text, spans) {
    const root = ensureOverlay()
    const isTextarea = field instanceof HTMLTextAreaElement
    const g = geometryFor(field)
    const cs = g.cs
    Object.assign(root.style, {
      left: `${g.left}px`,
      top: `${g.top}px`,
      width: `${g.width}px`,
      height: `${g.height}px`,
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      fontStyle: cs.fontStyle,
      fontVariant: cs.fontVariant,
      lineHeight: cs.lineHeight === 'normal' ? 'normal' : cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      textTransform: cs.textTransform,
      textIndent: cs.textIndent,
      tabSize: cs.tabSize,
      whiteSpace: isTextarea ? 'pre-wrap' : 'pre',
      overflowWrap: isTextarea ? (cs.overflowWrap === 'normal' ? 'break-word' : cs.overflowWrap) : 'normal',
      wordBreak: cs.wordBreak,
    })
    root.textContent = ''
    const segments = K.overlaySegments(text, spans)
    // A trailing newline only renders height when followed by a character.
    if (isTextarea && text.endsWith('\n')) segments.push({ text: ' ', marked: false })
    for (const segment of segments) {
      if (segment.marked) {
        const mark = document.createElement('span')
        mark.className = 'kotoshu-mark'
        mark.dataset.word = segment.word || ''
        Object.assign(mark.style, {
          color: 'transparent',
          textDecoration: 'underline wavy #d93025',
          textDecorationSkipInk: 'none',
        })
        mark.textContent = segment.text
        root.appendChild(mark)
      } else {
        root.appendChild(document.createTextNode(segment.text))
      }
    }
  }

  function locate(extracted, offset) {
    const { nodes, ranges } = extracted
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i]
      if (range.end > range.start && offset >= range.start && offset < range.end) {
        return { node: nodes[i], offset: offset - range.start }
      }
    }
    for (let i = ranges.length - 1; i >= 0; i--) {
      const range = ranges[i]
      if (range.end > range.start) {
        return { node: nodes[i], offset: range.end - range.start }
      }
    }
    return null
  }

  function rangeForSpan(extracted, span) {
    const start = locate(extracted, span.start)
    const end = locate(extracted, Math.max(span.start, span.end - 1))
    if (!start || !end) return null
    const range = document.createRange()
    try {
      range.setStart(start.node, Math.min(start.offset, start.node.nodeValue.length))
      range.setEnd(end.node, Math.min(end.offset + 1, end.node.nodeValue.length))
    } catch {
      return null
    }
    return range
  }

  function renderContentEditableHighlights(extracted, spans) {
    const HighlightClass = globalThis.CSS?.Highlight ?? globalThis.Highlight
    if (!HighlightClass || !globalThis.CSS?.highlights) {
      // No CSS Custom Highlight API: contenteditable text is not underlined
      // (mutating the DOM inside an editable would break the user's caret).
      return
    }
    ensureStyle()
    const ranges = []
    for (const span of spans) {
      const range = rangeForSpan(extracted, span)
      if (range) ranges.push(range)
    }
    if (ranges.length === 0) {
      clearHighlights()
      return
    }
    globalThis.CSS.highlights.set(HIGHLIGHT_NAME, new HighlightClass(...ranges))
  }

  function renderHighlights(field, extracted, spans) {
    if (extracted.kind === 'value') {
      clearHighlights()
      renderOverlay(field, current.analysisText, spans)
    } else {
      clearOverlay()
      renderContentEditableHighlights(extracted, spans)
    }
  }

  function syncOverlayPosition() {
    if (!current) return
    const field = current.field
    if (!field.isConnected) {
      teardown()
      return
    }
    if (overlayEl && current.extracted.kind === 'value') {
      const g = geometryFor(field)
      overlayEl.style.left = `${g.left}px`
      overlayEl.style.top = `${g.top}px`
      overlayEl.style.width = `${g.width}px`
      overlayEl.style.height = `${g.height}px`
    }
    positionPopup()
  }

  // ---- suggestion panel ---------------------------------------------------

  function ensurePopup() {
    if (popupEl && popupEl.isConnected) return popupEl
    popupEl = document.createElement('div')
    popupEl.id = POPUP_ID
    popupEl.className = 'kotoshu-popup'
    popupEl.setAttribute('role', 'dialog')
    popupEl.setAttribute('aria-label', 'Kotoshu suggestions')
    Object.assign(popupEl.style, {
      position: 'fixed',
      zIndex: '2147483647',
      background: '#ffffff',
      color: '#1b1f1d',
      border: '1px solid #c9d1cd',
      borderRadius: '10px',
      boxShadow: '0 8px 28px rgba(0, 0, 0, 0.18)',
      fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      fontSize: '13px',
      lineHeight: '1.4',
      padding: '10px 12px',
      maxWidth: '360px',
      maxHeight: '320px',
      overflowY: 'auto',
      boxSizing: 'border-box',
    })
    popupEl.addEventListener('mousedown', (event) => {
      // Keep focus in the field while clicking a panel control.
      if (event.target.closest?.('button')) event.preventDefault()
    })
    popupEl.addEventListener('click', onPopupClick)
    document.documentElement.appendChild(popupEl)
    return popupEl
  }

  function hidePopup() {
    if (popupEl) popupEl.remove()
    popupEl = null
  }

  function button(label, className, extra = {}) {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = className
    el.textContent = label
    for (const [key, value] of Object.entries(extra)) {
      if (key === 'dataset') Object.assign(el.dataset, value)
      else el.setAttribute(key, value)
    }
    return el
  }

  function renderPopup(ctx) {
    const signature = `${ctx.language}|${ctx.analysisText}`
    if (dismissedFor === signature) {
      hidePopup()
      return
    }
    const popup = ensurePopup()
    popup.dataset.semantic = ctx.semantic ? 'true' : 'false'
    popup.dataset.language = ctx.language || ''
    popup.dataset.tier = ctx.tier || ''
    popup.textContent = ''

    const header = document.createElement('div')
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      marginBottom: '4px',
    })
    const title = document.createElement('strong')
    title.textContent = 'Kotoshu'
    header.appendChild(title)
    const meta = document.createElement('span')
    meta.className = 'kotoshu-meta'
    meta.textContent = `${ctx.language || ''}${ctx.semantic ? ' · semantic' : ' · dictionary'}`
    Object.assign(meta.style, { color: '#5b6661', fontSize: '11px', flex: '1' })
    header.appendChild(meta)
    const close = button('×', 'kotoshu-close', { title: 'Dismiss suggestions' })
    close.setAttribute('aria-label', 'Dismiss suggestions')
    Object.assign(close.style, {
      font: 'inherit',
      border: 'none',
      background: 'none',
      cursor: 'pointer',
      color: '#5b6661',
      padding: '0 2px',
    })
    header.appendChild(close)
    popup.appendChild(header)

    const byKey = new Map()
    for (const span of ctx.spans) {
      if (!byKey.has(span.key)) byKey.set(span.key, { word: span.word, occurrences: [] })
      byKey.get(span.key).occurrences.push(span)
    }

    for (const [key, entry] of byKey) {
      const row = document.createElement('div')
      row.className = 'kotoshu-entry'
      row.dataset.word = entry.word
      Object.assign(row.style, { padding: '6px 0', borderTop: '1px solid #e6ebe8' })

      const wordLine = document.createElement('div')
      Object.assign(wordLine.style, {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '8px',
      })
      const wordEl = document.createElement('span')
      wordEl.className = 'kotoshu-word'
      wordEl.textContent = entry.word
      Object.assign(wordEl.style, {
        fontWeight: '600',
        textDecoration: 'underline wavy #d93025',
        textDecorationSkipInk: 'none',
      })
      wordLine.appendChild(wordEl)
      const addButton = button('Add to personal words', 'kotoshu-add', { dataset: { word: entry.word } })
      Object.assign(addButton.style, {
        fontSize: '11px',
        color: '#3b5a4f',
        background: 'none',
        border: 'none',
        cursor: 'pointer',
        padding: '2px 4px',
        textDecoration: 'underline',
      })
      wordLine.appendChild(addButton)
      row.appendChild(wordLine)

      const list = document.createElement('div')
      Object.assign(list.style, { display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px' })
      const suggestions = ctx.suggestions?.get(key) || []
      if (suggestions.length === 0) {
        const none = document.createElement('span')
        none.textContent = 'No suggestions'
        none.style.color = '#5b6661'
        list.appendChild(none)
      }
      for (const suggestion of suggestions.slice(0, MAX_SUGGESTIONS)) {
        const suggestionButton = button(suggestion.word, 'kotoshu-suggestion', {
          dataset: { word: entry.word, key, suggestion: suggestion.word },
        })
        Object.assign(suggestionButton.style, {
          font: 'inherit',
          padding: '2px 8px',
          borderRadius: '6px',
          border: '1px solid #c9d1cd',
          background: '#f4f7f5',
          cursor: 'pointer',
        })
        list.appendChild(suggestionButton)
      }
      row.appendChild(list)
      popup.appendChild(row)
    }
    positionPopup()
  }

  function renderMessagePopup(field, message) {
    const popup = ensurePopup()
    popup.dataset.semantic = 'false'
    popup.dataset.language = ''
    popup.dataset.tier = ''
    popup.textContent = ''
    const header = document.createElement('div')
    const title = document.createElement('strong')
    title.textContent = 'Kotoshu'
    header.appendChild(title)
    popup.appendChild(header)
    const body = document.createElement('div')
    body.className = 'kotoshu-error'
    body.textContent = message
    Object.assign(body.style, { marginTop: '4px', color: '#8a1c13', maxWidth: '320px' })
    popup.appendChild(body)
    positionPopup()
  }

  function positionPopup() {
    if (!popupEl || !current) return
    const field = current.field
    if (!field.isConnected) return
    const rect = field.getBoundingClientRect()
    const popupRect = popupEl.getBoundingClientRect()
    const margin = 8
    let left = rect.left
    if (left + popupRect.width > window.innerWidth - margin) left = window.innerWidth - popupRect.width - margin
    if (left < margin) left = margin
    let top = rect.bottom + 6
    if (top + popupRect.height > window.innerHeight - margin) {
      const above = rect.top - popupRect.height - 6
      top = above >= margin ? above : Math.max(margin, window.innerHeight - popupRect.height - margin)
    }
    popupEl.style.left = `${Math.round(Math.max(margin, left))}px`
    popupEl.style.top = `${Math.round(Math.max(margin, top))}px`
  }

  function onPopupClick(event) {
    const target = event.target.closest?.('button')
    if (!target || !current) return
    if (target.classList.contains('kotoshu-close')) {
      dismissedFor = `${current.language}|${current.analysisText}`
      hidePopup()
      return
    }
    if (target.classList.contains('kotoshu-add')) {
      void addPersonalWord(target.dataset.word)
      return
    }
    if (target.classList.contains('kotoshu-suggestion')) {
      applySuggestion(target.dataset.key, target.dataset.suggestion)
    }
  }

  function applySuggestion(key, suggestion) {
    if (!current || !suggestion) return
    const field = current.field
    const extracted = extractField(field)
    const analysisText = extracted.text.length > K.MAX_TEXT ? extracted.text.slice(0, K.MAX_TEXT) : extracted.text
    const span = K.findFlagged(analysisText, [key], options.personalWords).find((item) => item.key === key)
    if (!span) {
      scheduleCheck(0, field)
      return
    }
    if (extracted.kind === 'value') {
      const next = K.replaceRange(extracted.text, span.start, span.end, suggestion)
      const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
      if (setter) setter.call(field, next.text)
      else field.value = next.text
      try {
        field.setSelectionRange(next.caret, next.caret)
      } catch {
        // some input types have no selectable text (e.g. email in old engines)
      }
      field.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      const range = rangeForSpan(extracted, span)
      if (!range) return
      range.deleteContents()
      const textNode = document.createTextNode(suggestion)
      range.insertNode(textNode)
      const selection = window.getSelection()
      if (selection) {
        const caret = document.createRange()
        caret.setStart(textNode, textNode.nodeValue.length)
        caret.collapse(true)
        selection.removeAllRanges()
        selection.addRange(caret)
      }
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    dismissedFor = ''
    hidePopup()
    scheduleCheck(0, field)
  }

  async function addPersonalWord(word) {
    const value = String(word ?? '').trim()
    if (!value) return
    const personalWords = options.personalWords.slice()
    if (!personalWords.some((item) => item.toLowerCase() === value.toLowerCase())) personalWords.push(value)
    options = { ...options, personalWords }
    try {
      await api.storage.sync.set({ personalWords })
    } catch {
      // If sync storage refuses the write, keep the in-memory list.
    }
    if (activeField) scheduleCheck(0, activeField)
  }

  // ---- checking -----------------------------------------------------------

  function scheduleCheck(delay, field) {
    if (siteDisabled) return
    const target = field || activeField
    if (!target) return
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void runCheck(target)
    }, delay)
  }

  async function runCheck(field) {
    if (siteDisabled || !field || !field.isConnected) return
    activeField = field
    const seq = ++checkSeq
    const extracted = extractField(field)
    const analysisText = extracted.text.length > K.MAX_TEXT ? extracted.text.slice(0, K.MAX_TEXT) : extracted.text
    if (!analysisText.trim()) {
      current = null
      clearOverlay()
      clearHighlights()
      hidePopup()
      return
    }

    let response
    try {
      response = await api.runtime.sendMessage({
        type: 'kotoshu:check',
        language: options.language,
        tier: options.tier,
        text: analysisText,
      })
    } catch (error) {
      response = { ok: false, error: String(error?.message || error) }
    }
    if (seq !== checkSeq || siteDisabled || !field.isConnected) return
    if (!response || !response.ok) {
      current = { field, analysisText, language: '', spans: [], semantic: false, tier: '', suggestions: new Map() }
      clearOverlay()
      clearHighlights()
      renderMessagePopup(field, `Engine error: ${response?.error || 'unavailable'}`)
      return
    }

    const language = response.language || options.language
    const spans = K.findFlagged(analysisText, response.words || [], options.personalWords)
    current = {
      field,
      extracted,
      analysisText,
      spans,
      language,
      semantic: response.semantic === true,
      tier: response.tier || '',
      suggestions: new Map(),
    }
    renderHighlights(field, extracted, spans)
    if (spans.length === 0) {
      hidePopup()
      return
    }

    const items = []
    const seen = new Set()
    for (const span of spans) {
      if (seen.has(span.key)) continue
      seen.add(span.key)
      items.push({ word: span.word, context: K.contextAround(analysisText, span.start, span.end, CONTEXT_RADIUS) })
    }

    let suggestionsResponse
    try {
      suggestionsResponse = await api.runtime.sendMessage({
        type: 'kotoshu:suggest',
        language,
        tier: options.tier,
        items,
      })
    } catch (error) {
      suggestionsResponse = { ok: false, error: String(error?.message || error) }
    }
    if (seq !== checkSeq || siteDisabled || !field.isConnected || !current || current.field !== field) return
    if (!suggestionsResponse || !suggestionsResponse.ok) {
      renderMessagePopup(field, `Suggestion error: ${suggestionsResponse?.error || 'unavailable'}`)
      return
    }
    const suggestions = new Map()
    let semantic = suggestionsResponse.semantic === true
    for (const row of suggestionsResponse.results || []) {
      const key = String(row.word).toLowerCase()
      const rows = row.suggestions || []
      suggestions.set(key, rows)
      if (row.semantic === true) semantic = true
    }
    current.suggestions = suggestions
    current.semantic = semantic
    renderPopup(current)
  }

  function teardown() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    checkSeq++
    current = null
    activeField = null
    clearOverlay()
    clearHighlights()
    hidePopup()
  }

  // ---- events -------------------------------------------------------------

  document.addEventListener(
    'focusin',
    (event) => {
      if (isOwnNode(event.target)) return
      const field = editableFrom(event.target)
      if (field) {
        activeField = field
        scheduleCheck(FOCUS_DELAY_MS, field)
      }
    },
    true,
  )

  document.addEventListener(
    'input',
    (event) => {
      if (isOwnNode(event.target)) return
      const target = event.target
      let field = editableFrom(target)
      if (!field && target?.isContentEditable && target.closest) {
        field = editableFrom(target.closest('[contenteditable]:not([contenteditable="false"])'))
      }
      if (field) {
        activeField = field
        scheduleCheck(DEBOUNCE_MS, field)
      }
    },
    true,
  )

  document.addEventListener(
    'focusout',
    (event) => {
      const field = activeField
      if (!field || event.target !== field) return
      setTimeout(() => {
        if (document.activeElement === field) return
        if (popupEl && popupEl.contains(document.activeElement)) return
        hidePopup()
        clearOverlay()
        clearHighlights()
        if (activeField === field) activeField = null
      }, 0)
    },
    true,
  )

  document.addEventListener(
    'scroll',
    () => {
      if (current) syncOverlayPosition()
    },
    true,
  )

  window.addEventListener('resize', () => {
    if (current) syncOverlayPosition()
  })

  void loadOptions()
})()
