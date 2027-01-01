// Options page: reads and writes chrome.storage.sync.
(function () {
  'use strict'

  const api = globalThis.browser ?? globalThis.chrome
  const form = document.getElementById('options-form')
  const language = document.getElementById('language')
  const tier = document.getElementById('tier')
  const personalWords = document.getElementById('personal-words')
  const disabledSites = document.getElementById('disabled-sites')
  const status = document.getElementById('status')

  function splitLines(value) {
    return String(value || '')
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
  }

  function setStatus(message) {
    status.textContent = message
  }

  // Keep a stored language that is not one of the preset options selectable.
  function ensureOption(select, value) {
    if (!value) return
    if ([...select.options].some((option) => option.value === value)) return
    const option = document.createElement('option')
    option.value = value
    option.textContent = value
    select.appendChild(option)
  }

  async function load() {
    let raw = {}
    try {
      raw = await api.storage.sync.get(['language', 'tier', 'personalWords', 'disabledSites'])
    } catch {
      raw = {}
    }
    const storedLanguage = typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim().toLowerCase() : 'en'
    ensureOption(language, storedLanguage)
    language.value = storedLanguage
    tier.value = raw.tier === 'dictionary' ? 'dictionary' : 'semantic'
    personalWords.value = Array.isArray(raw.personalWords) ? raw.personalWords.join('\n') : ''
    disabledSites.value = Array.isArray(raw.disabledSites) ? raw.disabledSites.join('\n') : ''
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const payload = {
      language: language.value || 'en',
      tier: tier.value === 'dictionary' ? 'dictionary' : 'semantic',
      personalWords: splitLines(personalWords.value),
      disabledSites: splitLines(disabledSites.value),
    }
    try {
      await api.storage.sync.set(payload)
      setStatus('Saved.')
    } catch (error) {
      setStatus(`Could not save: ${error?.message || error}`)
    }
  })

  for (const field of [language, tier, personalWords, disabledSites]) {
    field.addEventListener('input', () => {
      if (status.textContent) setStatus('')
    })
  }

  void load()
})()
