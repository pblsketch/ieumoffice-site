// The download section shows every device as a card of the same size: PC
// (Windows, Mac, Linux) and phone & tablet (iPhone·iPad, Android). The
// visitor's own device only gets the filled button and a "this device" mark;
// no system is pushed into a smaller link. The hero keeps one button for the
// visitor's device and "see all devices". Without script every card is plain
// and the hero shows Windows (the markup's defaults).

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

  // hero: one button for this device; Android has no app yet, so the Windows one stays
  const heroPick = device === 'android' ? 'win' : device
  for (const el of document.querySelectorAll('[data-os-hero]')) {
    el.hidden = el.dataset.osHero !== heroPick
  }

  // cards: the same for every device, this one marked and given the filled button
  for (const card of document.querySelectorAll('[data-platform]')) {
    const yours = card.dataset.platform === device
    card.classList.toggle('is-yours', yours)
    const btn = card.querySelector('.platform-btn:not(.is-pending)')
    if (btn) {
      btn.classList.toggle('btn-amber', yours)
      btn.classList.toggle('btn-line', !yours)
    }
  }

  // a phone visitor sees the phone group first
  if (mobile) {
    const pc = document.querySelector('[data-device-group="pc"]')
    const phone = document.querySelector('[data-device-group="mobile"]')
    if (pc && phone) pc.before(phone)
  }
}
