// One download area for every device: [PC | Phone & tablet], and inside PC the
// visitor's own system first. The hero shows that system's button only; the
// steps and the "stuck?" cards follow the system picked. Without script the
// page reads as Windows, PC (the markup's defaults).

/** 'win' | 'mac' | 'linux' | 'ios' | 'android', from what the browser says about itself */
export function detectDevice(nav = navigator) {
  const ua = nav.userAgent || ''
  const platform = nav.userAgentData?.platform || nav.platform || ''
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios'
  // an iPad asks for desktop pages and calls itself a Mac; a Mac has no touch screen
  if (/Mac/i.test(platform) && nav.maxTouchPoints > 1) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Mac/i.test(platform) || /Mac OS X/.test(ua)) return 'mac'
  if (/Linux|X11|CrOS/i.test(platform) || /Linux|X11|CrOS/.test(ua)) return 'linux'
  return 'win'
}

export function wireDevices() {
  const device = detectDevice()
  const mobile = device === 'ios' || device === 'android'
  const desktopOs = device === 'mac' || device === 'linux' ? device : 'win'

  // hero: the one button for this device (Android has no app yet: the PC button and "other devices" stay)
  const heroPick = device === 'ios' ? 'ios' : desktopOs
  for (const el of document.querySelectorAll('[data-os-hero]')) {
    el.hidden = el.dataset.osHero !== heroPick
  }

  const tabs = [...document.querySelectorAll('[data-device-tab]')]
  const panels = [...document.querySelectorAll('[data-device-panel]')]
  const showDevice = (which, focus = false) => {
    for (const t of tabs) {
      const on = t.dataset.deviceTab === which
      t.setAttribute('aria-selected', String(on))
      t.tabIndex = on ? 0 : -1
      if (on && focus) t.focus()
    }
    for (const p of panels) p.hidden = p.dataset.devicePanel !== which
  }
  for (const t of tabs) {
    t.addEventListener('click', () => showDevice(t.dataset.deviceTab))
    t.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const i = tabs.indexOf(t)
      const next = tabs[(i + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
      showDevice(next.dataset.deviceTab, true)
    })
  }

  const showOs = (os) => {
    for (const el of document.querySelectorAll('[data-os-option]')) el.hidden = el.dataset.osOption !== os
    for (const el of document.querySelectorAll('[data-os-steps]')) el.hidden = el.dataset.osSteps !== os
    for (const el of document.querySelectorAll('[data-os-stuck]')) el.hidden = el.dataset.osStuck !== os
    for (const b of document.querySelectorAll('[data-os-pick]')) b.hidden = b.dataset.osPick === os
  }
  for (const b of document.querySelectorAll('[data-os-pick]')) {
    b.addEventListener('click', () => showOs(b.dataset.osPick))
  }

  // "other devices" from the hero: a phone visitor most likely wants the PC tab; on a PC the
  // tabs and the other systems are right there under the button
  for (const a of document.querySelectorAll('[data-other-devices]')) {
    a.addEventListener('click', () => {
      if (mobile) showDevice('pc')
    })
  }

  showDevice(mobile ? 'mobile' : 'pc')
  showOs(desktopOs)
}
