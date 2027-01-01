// Action popup: shows engine status and toggles Kotoshu for the current site.
(function () {
  'use strict'

  const api = globalThis.browser ?? globalThis.chrome
  const status = document.getElementById('status')
  const siteToggle = document.getElementById('site-toggle')
  const siteName = document.getElementById('site-name')
  const openOptions = document.getElementById('open-options')

  let hostname = ''

  function normalizeSite(value) {
    let site = String(value || '').trim().toLowerCase()
    if (!site) return ''
    site = site.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    site = site.split('/')[0]
    site = site.replace(/:\d+$/, '').replace(/\.$/, '')
    if (site.startsWith('*.')) site = site.slice(2)
    return site
  }

  async function currentHostname() {
    try {
      const tabs = await api.tabs.query({ active: true, currentWindow: true })
      const url = tabs?.[0]?.url
      if (!url || !/^https?:/i.test(url)) return ''
      return normalizeSite(new URL(url).hostname)
    } catch {
      return ''
    }
  }

  async function refreshSiteToggle() {
    hostname = await currentHostname()
    if (!hostname) {
      siteName.textContent = 'No site to manage on this tab.'
      siteToggle.disabled = true
      siteToggle.checked = false
      return
    }
    siteName.textContent = hostname
    siteToggle.disabled = false
    const raw = await api.storage.sync.get(['disabledSites'])
    const sites = Array.isArray(raw.disabledSites) ? raw.disabledSites.map(normalizeSite) : []
    siteToggle.checked = sites.includes(hostname)
  }

  siteToggle.addEventListener('change', async () => {
    if (!hostname) return
    const raw = await api.storage.sync.get(['disabledSites'])
    const sites = Array.isArray(raw.disabledSites) ? raw.disabledSites.slice() : []
    const without = sites.filter((site) => normalizeSite(site) !== hostname)
    if (siteToggle.checked) without.push(hostname)
    try {
      await api.storage.sync.set({ disabledSites: without })
    } catch (error) {
      siteName.textContent = `Could not save: ${error?.message || error}`
    }
  })

  openOptions.addEventListener('click', () => {
    if (api.runtime.openOptionsPage) api.runtime.openOptionsPage()
  })

  async function refreshStatus() {
    try {
      const response = await api.runtime.sendMessage({ type: 'kotoshu:status' })
      if (response?.ok && response.lang) {
        status.textContent = `Loaded: ${response.lang} · ${response.tier || 'dictionary'}${response.packed ? ' · pack' : ''}`
      } else {
        status.textContent = 'Engine idle — it loads on the first text field you edit.'
      }
    } catch {
      status.textContent = 'Engine idle — it loads on the first text field you edit.'
    }
  }

  void refreshSiteToggle()
  void refreshStatus()
})()
