import './font.css'
import './style.css'
import './ask.js'
import './lang-switch.js'
import { REPO, fetchJson, getReleases, wireDownload } from './release.js'
import { wireDevices } from './devices.js'
import { countDownloads, mergeStoreDownloads } from '../lib/growth-count.js'
import { LANG, path, pick, numberLocale } from './i18n.js'
import { FORMAT_COPY } from './formats-copy.js'

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

document.documentElement.classList.add('js')

// the Mac and Linux guides moved to the install help page; old links still land there
if (location.hash === '#mac' || location.hash === '#linux') location.replace(path(`/install${location.hash}`))

/* ---------- nav turns solid once the hero scrolls away ---------- */

const nav = document.querySelector('[data-nav]')
const heroCopy = document.querySelector('.hero-copy')
let navFrame = 0
function updateNav() {
  navFrame = 0
  nav.classList.toggle('is-scrolled', scrollY > 12)
  // solid once the indigo part of the hero is behind the bar
  nav.classList.toggle('is-solid', heroCopy.getBoundingClientRect().bottom < 120)
}
addEventListener('scroll', () => (navFrame ||= requestAnimationFrame(updateNav)), { passive: true })
updateNav()

/* ---------- showcase: the app window switching tabs ---------- */

const FORMATS_KO = [
  { id: 'home', label: '홈', icon: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M4 11 12 4l8 7v9h-5v-6H9v6H4z"/></svg>', color: '#4338ca', title: '홈', text: '최근 문서와 폴더를 보고, 파일 이름과 내용으로 검색합니다. 새 문서도 여기서 만듭니다.', alt: '이음오피스 홈 화면' },
  { id: 'hwp', label: '한글', file: 'hwp', color: '#2e7faa', title: '한글 .hwp .hwpx', text: 'HWP·HWPX 문서를 열어 고치고, 연 형식 그대로 저장합니다. 다른 이름으로 저장에서 HWP와 HWPX를 바꿔 저장하거나 PDF 사본을 만듭니다.', alt: '한글 편집기에서 참가 신청서를 연 화면' },
  { id: 'docs', label: '워드', file: 'docx', color: '#5160be', title: '워드 .docx .doc .odt', text: '워드와 ODT 문서를 열고 고칩니다. 저장할 때 고친 부분만 원본 파일에 반영하므로, 손대지 않은 서식은 그대로 남습니다. 옛 워드 파일(.doc)은 변환한 사본으로 열고, 한글 문서(.hwp, .hwpx)로 내보낼 수도 있습니다.', alt: '워드 편집기에서 기획서를 연 화면' },
  { id: 'sheets', label: '엑셀', file: 'xlsx', color: '#2a8572', title: '엑셀 .xlsx .ods', text: '수식과 서식, 차트가 든 통합 문서를 열고 그 형식 그대로 저장합니다. ODS 파일은 xlsx 사본으로 열고, ODS로 내보낼 수도 있습니다.', alt: '엑셀 편집기에서 예산표를 연 화면' },
  { id: 'slides', label: '파워포인트', file: 'pptx', color: '#c27630', title: '파워포인트 .pptx .ppt', text: '슬라이드를 고치고, 자료를 주면 발표 자료를 새로 만듭니다. 전환과 애니메이션이 든 MP4 비디오로 내보냅니다. 옛 파워포인트 파일(.ppt)은 변환한 사본으로 엽니다.', alt: '파워포인트 편집기에서 발표 자료를 연 화면' },
  { id: 'pdf', label: 'PDF', file: 'pdf', color: '#b84a5c', title: 'PDF', text: '쪽 위의 글자를 고치고, 읽으면서 형광펜과 메모를 남깁니다. PDF를 워드·엑셀·파워포인트 파일로 내 PC에서 바꾸고, 한글 문서로도 가져옵니다.', alt: 'PDF 편집기에서 안내문을 연 화면' },
  { id: 'markdown', label: '마크다운', file: 'md', color: '#4a5568', title: '마크다운 .md', text: '서식이 보이는 화면에서 쓰고, 필요하면 원문으로 바꿔 고칩니다.', alt: '마크다운 편집기에서 회의 메모를 연 화면' },
  { id: 'html', label: 'HTML', file: 'html', color: '#8257b6', title: 'HTML', text: '웹 페이지를 보이는 화면에서 고치고, 수식도 넣습니다. 고른 자료로 새 페이지를 만들 수도 있습니다.', alt: 'HTML 편집기에서 행사 소개 페이지를 연 화면' },
  { id: 'mindmap', label: '마인드맵', file: 'mindmap', color: '#b04e83', title: '마인드맵 .xmind', text: 'XMind 파일을 열고 고쳐 같은 파일로 저장합니다. 토픽 글자와 가지 선의 모양·색을 바꾸고, 그림(PNG·SVG), PDF, 마크다운 개요로 내보냅니다. FreeMind·Freeplane 파일(.mm)은 새 지도로 가져옵니다.', alt: '마인드맵 편집기에서 아이디어 지도를 연 화면' },
  { id: 'epub', label: 'EPUB', file: 'epub', color: '#2f6f5e', title: 'EPUB 전자책', text: 'EPUB 책을 열어 읽고 본문을 고쳐 저장합니다. 다른 언어로 번역해 번역본 파일로 저장합니다.', alt: 'EPUB 편집기에서 가을 북페어 안내책을 연 화면' },
  { id: 'diagram', shot: 'diagram-01211', label: '다이어그램', file: 'diagram', color: '#7a8b2c', title: '다이어그램 .drawio', text: 'draw.io 파일을 열어 순서도나 구성도를 고치고 연 형식 그대로 저장합니다. Visio 파일(.vsdx)은 새 다이어그램으로 가져옵니다.', alt: '다이어그램 편집기에서 북페어 참가 신청 처리 순서도를 연 화면' },
  { id: 'whiteboard', shot: 'whiteboard-0131', label: '화이트보드', file: 'whiteboard', color: '#2b8a9e', title: '화이트보드 .whiteboard', text: '스티커 메모, 도형, 연결선, 손글씨, 표, 스티커를 종이 질감 보드 위에 놓고 정리합니다. PDF를 페이지 배경으로 깔고 그 위에 표시하거나 Excalidraw 파일을 가져오며, 그림(PNG·SVG)과 PDF로 내보냅니다.', alt: '화이트보드 편집기에서 2026 가을 골목 북페어 운영 기획 보드를 연 화면' },
  { id: 'image', shot: 'image-faces-0144', label: '이미지', file: 'image', color: '#5a9e2c', title: '이미지 .png .jpg .webp', text: '사진과 그림을 열어 자르고, 색을 고치고, 글자와 화살표를 넣습니다. 사진 속 얼굴을 찾아 모자이크나 스티커로 가리고, PNG·JPEG·WebP로 저장합니다. GIF와 BMP도 엽니다.', alt: '이미지 편집기에서 북페어 그림을 열고 얼굴을 스티커로 가린 화면' },
  { id: 'voice', shot: 'voice-note-0144', label: '녹음 노트', file: 'voice', color: '#d4552e', title: '녹음 노트 .voicenote', text: '회의나 대화를 녹음하거나 소리 파일을 열면, 말한 사람을 나눠 글로 옮깁니다. 받아쓰기는 내 PC 안에서 합니다. 한글·워드·엑셀·마크다운·텍스트·자막 파일로 내보냅니다.', alt: '녹음 노트에서 북페어 운영 회의를 연 화면' },
]

// other languages swap in their words (src/formats-copy.js); ids, icons and captures stay
const FORMATS = FORMATS_KO.map((f) => {
  const copy = FORMAT_COPY[LANG]?.[f.id]
  if (!copy) return f
  const [label, title, text, alt] = copy
  return { ...f, label, title, text, alt }
})

const showcase = document.querySelector('[data-showcase]')
const stage = document.querySelector('[data-stage]')
const bar = document.querySelector('[data-format-bar]')
const caption = document.querySelector('[data-format-caption]')
const DWELL = 5200

// The captures are stacked in one spot, so `loading="lazy"` would not hold any
// of them back: each one gets its address only when it is shown or is next.
const shots = FORMATS.map((f) => {
  const img = new Image()
  img.alt = f.alt
  img.decoding = 'async'
  stage.append(img)
  return img
})
function load(i) {
  const img = shots[i]
  if (img.src) return
  // a format added later carries the version-named capture it was shot in
  const name = FORMATS[i].shot ?? FORMATS[i].id
  img.sizes = '(min-width: 1260px) 1240px, 96vw'
  const base = `${__SHOTS__}/shots/${name}`
  img.srcset = `${base}-1600.webp 1600w, ${base}-2880.webp 2880w`
  img.src = `${base}-1600.webp`
}

const chips = FORMATS.map((f, i) => {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'format-chip'
  b.role = 'tab'
  b.style.setProperty('--c', f.color)
  b.style.setProperty('--dwell', `${DWELL}ms`)
  // document tabs show the app's own file-type icon (public/icons, copied from
  // the app's apps/shell/src/renderer/src/assets/file-*.svg); home keeps its glyph
  const icon = f.file
    ? `<img class="format-icon is-file" src="/icons/file-${f.file}.svg" width="26" height="26" alt="" />`
    : `<span class="format-icon" aria-hidden="true">${f.icon}</span>`
  b.innerHTML = `${icon}${f.label}<span class="progress"></span>`
  b.addEventListener('click', () => {
    auto = false
    show(i)
  })
  // a head start on the capture before the click lands
  b.addEventListener('pointerenter', () => load(i))
  b.addEventListener('focus', () => load(i))
  bar.append(b)
  return b
})

let current = -1
let auto = !reduceMotion
let timer = 0
let visible = true

function show(i) {
  if (i === current) return
  load(i)
  load((i + 1) % FORMATS.length)
  const prev = shots[current]
  const next = shots[i]
  shots.forEach((s) => s.classList.remove('is-entering'))
  if (prev && !reduceMotion) {
    next.classList.add('is-entering')
    next.addEventListener(
      'animationend',
      () => {
        prev.classList.remove('is-active')
        next.classList.remove('is-entering')
        next.classList.add('is-active')
      },
      { once: true },
    )
  } else {
    prev?.classList.remove('is-active')
    next.classList.add('is-active')
  }
  current = i
  chips.forEach((c, j) => {
    c.setAttribute('aria-selected', String(j === i))
    c.tabIndex = j === i ? 0 : -1
    const p = c.querySelector('.progress')
    p.classList.remove('is-running')
    if (j === i && auto) {
      void p.offsetWidth // restart the bar
      p.classList.add('is-running')
    }
  })
  const f = FORMATS[i]
  caption.innerHTML = `<b>${f.title}</b>${f.text}`
  schedule()
}

function schedule() {
  clearTimeout(timer)
  if (!auto) return
  timer = setTimeout(tick, DWELL)
}
function tick() {
  if (!auto) return
  if (!visible || showcase.classList.contains('is-paused')) {
    timer = setTimeout(tick, 400)
    return
  }
  show((current + 1) % FORMATS.length)
}

bar.addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  e.preventDefault()
  auto = false
  const n = (current + step + FORMATS.length) % FORMATS.length
  show(n)
  chips[n].focus()
})
showcase.addEventListener('pointerenter', () => showcase.classList.add('is-paused'))
showcase.addEventListener('pointerleave', () => showcase.classList.remove('is-paused'))
new IntersectionObserver(([e]) => {
  visible = e.isIntersecting
  showcase.classList.toggle('is-paused', !visible)
}).observe(showcase)

show(0)

/* ---------- page-load sequence ---------- */

requestAnimationFrame(() => document.documentElement.classList.add('is-ready'))

/* ---------- sections rise once as they enter the viewport ---------- */

{
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        e.target.classList.add('is-in')
        seen.unobserve(e.target)
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
  )
  document.querySelectorAll('main section:not(.hero)').forEach((sec) => {
    ;[...sec.children].slice(0, 6).forEach((el, i) => {
      el.classList.add('reveal')
      el.style.transitionDelay = `${Math.min(i, 3) * 70}ms`
      seen.observe(el)
    })
  })
}

/* ---------- the Mac / Linux guides open when the hero note jumps to them ---------- */

{
  const openHashGuide = () => {
    if (location.hash === '#mac' || location.hash === '#linux') {
      const guide = document.querySelector(`details.mac-guide${location.hash}`)
      if (guide) guide.open = true
    }
  }
  openHashGuide()
  addEventListener('hashchange', openHashGuide)
}

/* ---------- AI demos: each plays once when it scrolls into view ---------- */

const wait = (ms) => new Promise((r) => setTimeout(r, reduceMotion ? 0 : ms))

/**
 * A demo carries its request in data-request and, in data-marks, where the
 * edited cells sit in its capture, as fractions of the image. Retake a capture
 * and those fractions have to be measured again.
 */
function setupDemo(demo) {
  const request = demo.dataset.request
  const typed = demo.querySelector('[data-chat-typed]')
  const userMsg = demo.querySelector('[data-chat-user]')
  const aiMsg = demo.querySelector('[data-chat-ai]')
  const steps = [...demo.querySelectorAll('.chat-steps li')]
  const done = demo.querySelector('.chat-done')
  const shot = demo.querySelector('.ai-shot')
  const marks = JSON.parse(demo.dataset.marks).map((m) => {
    const el = document.createElement('span')
    el.className = 'ai-mark'
    el.setAttribute('aria-hidden', 'true')
    Object.assign(el.style, {
      left: `${m.left * 100}%`,
      top: `${m.top * 100}%`,
      width: `${m.width * 100}%`,
      height: `${m.height * 100}%`,
    })
    shot.append(el)
    return el
  })

  async function play() {
    demo.classList.add('is-playing')
    // on a wide screen the request is typed into the panel's input box and then
    // sent; on a narrow one the conversation sits below the picture and the
    // message types itself
    const inPanel = typed.offsetParent !== null
    const target = inPanel ? typed : userMsg
    if (!inPanel) userMsg.classList.add('is-on')
    await wait(500)
    for (let i = 1; i <= request.length; i++) {
      target.textContent = request.slice(0, i)
      await wait(42)
    }
    await wait(450)
    if (inPanel) {
      typed.textContent = ''
      userMsg.textContent = request
      userMsg.classList.add('is-on')
    }
    await wait(500)
    aiMsg.classList.add('is-on')
    for (const s of steps) {
      await wait(750)
      s.classList.add('is-done')
    }
    await wait(300)
    for (const m of marks) {
      m.classList.add('is-on')
      await wait(220)
    }
    done.classList.add('is-on')
  }

  new IntersectionObserver(
    ([e], obs) => {
      if (!e.isIntersecting) return
      obs.disconnect()
      play()
    },
    { threshold: 0.45 },
  ).observe(demo)
}

document.querySelectorAll('[data-ai-demo]').forEach(setupDemo)

/* ---------- GitHub API: shared across the installer links and the live
 * usage counters so each visit makes at most two unauthenticated requests
 * (GitHub allows 60 calls/hour per visitor; the lookups live in release.js).
 * The daily growth summary in the openoffice repo is the fallback for
 * rate-limited or offline visitors. */

const GROWTH_SUMMARY_URL =
  'https://raw.githubusercontent.com/pblsketch/ieumoffice/main/docs/tracking/growth-latest.json'

wireDevices()
wireDownload()

/* ---------- right after a download starts, point at the screen that may come
 * next. Shown only on a click, so it costs the page no length. */

const STUCK_HINT_COPY = pick({
  ko: {
    edge: 'Edge에서 "일반적으로 다운로드되지 않습니다"가 뜨면',
    windows: '설치 파일을 열 때 경고 창이 뜨면',
    mac: 'Mac에서 처음 열 때 막히면',
    linux: 'Linux에서 설치 방법이 궁금하면',
    started: '받기 시작했어요.',
    tail: '어디를 누르면 되는지 화면으로 보여 드려요.',
    show: '화면으로 보기',
    close: '닫기',
  },
  en: {
    edge: 'If Edge says the file "isn’t commonly downloaded",',
    windows: 'If a warning appears when you open the installer,',
    mac: 'If your Mac blocks the app the first time you open it,',
    linux: 'If you are wondering how to install on Linux,',
    started: 'Your download has started.',
    tail: 'we will show you on screen where to click.',
    show: 'Show me',
    close: 'Close',
  },
  ja: {
    edge: 'Edge で「一般的にダウンロードされていません」と表示されたら、',
    windows: 'インストーラーを開いたときに警告が出たら、',
    mac: 'Mac で初めて開くときにブロックされたら、',
    linux: 'Linux でのインストール方法が知りたければ、',
    started: 'ダウンロードが始まりました。',
    tail: 'どこを押せばよいかを画面でお見せします。',
    show: '画面で見る',
    close: '閉じる',
  },
  'zh-TW': {
    edge: '如果 Edge 顯示「通常不會下載」，',
    windows: '如果開啟安裝程式時跳出警告視窗，',
    mac: '如果在 Mac 第一次開啟時被擋下，',
    linux: '如果想知道在 Linux 上怎麼安裝，',
    started: '已開始下載。',
    tail: '我們會用畫面告訴你該按哪裡。',
    show: '看畫面說明',
    close: '關閉',
  },
  es: {
    edge: 'Si Edge dice que el archivo «no se descarga normalmente»,',
    windows: 'Si aparece una advertencia al abrir el instalador,',
    mac: 'Si el Mac bloquea la app la primera vez que la abres,',
    linux: 'Si quieres saber cómo instalar en Linux,',
    started: 'La descarga ha empezado.',
    tail: 'te mostramos en pantalla dónde hacer clic.',
    show: 'Ver cómo',
    close: 'Cerrar',
  },
})

const STUCK_HINTS = {
  edge: [STUCK_HINT_COPY.edge, path('/install#edge')],
  windows: [STUCK_HINT_COPY.windows, path('/install#pc-protect')],
  mac: [STUCK_HINT_COPY.mac, path('/install#mac')],
  linux: [STUCK_HINT_COPY.linux, path('/install#linux')],
}

function showStuckHint(kind) {
  const [text, href] = STUCK_HINTS[kind]
  let hint = document.querySelector('[data-stuck-hint]')
  if (!hint) {
    hint = document.createElement('aside')
    hint.className = 'stuck-hint'
    hint.dataset.stuckHint = ''
    hint.setAttribute('role', 'status')
    hint.innerHTML =
      `<p><b>${STUCK_HINT_COPY.started}</b> <span data-hint-text></span> ${STUCK_HINT_COPY.tail}</p>` +
      `<a class="btn btn-amber" data-hint-link>${STUCK_HINT_COPY.show}</a>` +
      `<button type="button" class="stuck-hint-close" aria-label="${STUCK_HINT_COPY.close}" data-hint-close>×</button>`
    hint.querySelector('[data-hint-close]').addEventListener('click', () => hint.classList.remove('is-on'))
    document.body.append(hint)
  }
  hint.querySelector('[data-hint-text]').textContent = text
  hint.querySelector('[data-hint-link]').href = href
  requestAnimationFrame(() => hint.classList.add('is-on'))
}

function wireStuckHints() {
  const isEdge = /\bEdg\//.test(navigator.userAgent)
  const watch = (selector, kind, file) => {
    document.querySelectorAll(selector).forEach((a) =>
      a.addEventListener('click', () => {
        // only once the link is the file itself, not the releases page it falls back to
        if (file.test(a.href)) showStuckHint(kind)
      }),
    )
  }
  watch('[data-download]', isEdge ? 'edge' : 'windows', /\.exe$/i)
  watch('[data-download-mac], [data-download-mac-intel]', 'mac', /\.dmg$/i)
  watch('[data-download-linux]', 'linux', /\.(AppImage|deb|rpm)$/i)
}
wireStuckHints()

/** Live numbers straight from the GitHub API plus store totals, or null when unreachable. */
async function liveGrowthNumbers() {
  try {
    const [releases, repo, snapshot] = await Promise.all([
      getReleases(),
      fetchJson(`https://api.github.com/repos/${REPO}`),
      fetchJson(GROWTH_SUMMARY_URL).catch(() => null),
    ])
    if (!Array.isArray(releases)) return null
    return { ...mergeStoreDownloads(countDownloads(releases), snapshot), stars: repo.stargazers_count }
  } catch {
    return null
  }
}

/** The site's own cached copy (api/stats.js); visitors share one answer. */
async function siteGrowthNumbers() {
  try {
    const res = await fetch('/api/stats')
    if (!res.ok) return null
    const data = await res.json()
    return typeof data.totalDownloads === 'number' ? data : null
  } catch {
    return null
  }
}

let growthCache
function growthNumbers() {
  return (growthCache ??= (async () => {
    const site = await siteGrowthNumbers()
    if (site && site.source === 'live') return site
    const live = await liveGrowthNumbers()
    if (live && (!site || live.totalDownloads >= site.totalDownloads)) return live
    return site ?? (await fetchJson(GROWTH_SUMMARY_URL).catch(() => null))
  })())
}

function fillStats(strip, data) {
  const pick = {
    '[data-stat-downloads]': 'totalDownloads',
    '[data-stat-windows]': 'windowsInstalls',
    '[data-stat-mac]': 'macosInstalls',
    '[data-stat-linux]': 'linuxInstalls',
    '[data-stat-ios]': 'iosInstalls',
    '[data-stat-android]': 'androidInstalls',
    '[data-stat-stars]': 'stars',
  }
  // Mobile store items stay hidden until post-launch store reports arrive
  // (Android holds at 23 closed-test installs until Google Play's delayed CSV includes the launch).
  const minVisible = { iosInstalls: 1, androidInstalls: 100 }
  let filled = 0
  for (const [sel, key] of Object.entries(pick)) {
    const el = document.querySelector(sel)
    if (!el) continue
    const value = data[key]
    const hasValue = typeof value === 'number' && value >= 0
    if (key in minVisible) {
      const visible = hasValue && value >= minVisible[key]
      if (el.parentElement) el.parentElement.hidden = !visible
      if (!visible) continue
    }
    if (hasValue) {
      el.textContent = value.toLocaleString(numberLocale)
      if (value > 0) filled++
    }
  }
  if (filled > 0) strip.hidden = false
}

async function wireGrowthStats() {
  const strip = document.querySelector('[data-hero-stats]')
  if (!strip) return
  const data = await growthNumbers()
  if (data) fillStats(strip, data)
}
wireGrowthStats()

async function wireStarCount() {
  const badge = document.querySelector('[data-star-count]')
  if (!badge) return
  const data = await growthNumbers()
  const stars = data?.stars ?? data?.stargazers_count
  if (typeof stars === 'number' && stars > 0) {
    badge.textContent = String(stars)
    badge.hidden = false
  }
}
wireStarCount()
