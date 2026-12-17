/**
 * Captures IeumOffice screens for the website.
 *
 *   node capture/capture.mjs [--probe]
 *
 * Runs the already-built app from the release checkout (read only: nothing is
 * written there) with a scratch HOME and userData, so no account name, e-mail
 * or recent file of the person running it can appear in a picture.
 *
 * Tabs are separate WebContentsViews inside one window, so a page screenshot
 * shows either the tab strip or the editor, never both. The main process
 * captures the window's own contents and every visible child view, and
 * composite.py lays them back together at their bounds.
 */
import { createRequire } from 'node:module'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = process.env.IEUM_REPO ?? 'E:/github/openoffice-release'
const SHELL_DIR = join(REPO, 'apps/shell')
const SAMPLES = process.env.IEUM_SAMPLES ?? join(HERE, 'samples')
const RAW = join(HERE, 'raw')
const OUT = join(HERE, 'out')
const PROBE = process.argv.includes('--probe')
const ONLY = process.argv.slice(2).filter((a) => !a.startsWith('--'))

const req = createRequire(join(REPO, 'package.json'))
const { _electron: electron } = req('@playwright/test')
const electronPath = createRequire(join(SHELL_DIR, 'package.json'))('electron')

const W = 1440
const H = 860

// Paths show up in some scenes (the `@` document list prints each file's
// folder). IEUM_SCRATCH_ROOT puts the scratch profile at a short neutral path
// instead of the temp folder, which carries the Windows user name. It must
// not exist yet; it is removed at the end.
const SCRATCH_ROOT = process.env.IEUM_SCRATCH_ROOT

function makeScratch() {
  let root
  if (SCRATCH_ROOT) {
    if (existsSync(SCRATCH_ROOT)) throw new Error(`IEUM_SCRATCH_ROOT already exists: ${SCRATCH_ROOT}`)
    root = resolve(SCRATCH_ROOT)
    mkdirSync(root, { recursive: true })
  } else {
    root = mkdtempSync(join(tmpdir(), 'ieum-site-shots-'))
  }
  const home = join(root, 'home')
  const userData = join(root, 'userdata')
  const docs = join(root, '내 문서')
  const saveDir = join(root, 'save')
  for (const d of [home, userData, docs, saveDir, join(home, '.codex'), join(home, '.claude')]) mkdirSync(d, { recursive: true })
  cpSync(SAMPLES, join(docs, '가을 북페어'), { recursive: true })
  writeFileSync(
    join(userData, 'app-settings.json'),
    JSON.stringify({ onboardingSeen: true, folderRoots: [docs], defaultSaveDir: docs }, null, 2),
  )
  writeFileSync(
    join(userData, 'ai-settings.json'),
    JSON.stringify({ providers: {}, subscriptionNoticeSeen: true }, null, 2),
  )
  return { root, home, userData, docs, dispose: () => rmSync(root, { recursive: true, force: true }) }
}

async function launch(scratch) {
  const { ELECTRON_RUN_AS_NODE: _drop, ...hostEnv } = process.env
  return electron.launch({
    executablePath: electronPath,
    args: ['--force-device-scale-factor=2', SHELL_DIR],
    env: {
      ...hostEnv,
      HOME: scratch.home,
      USERPROFILE: scratch.home,
      GENOFFICE_USER_DATA: scratch.userData,
      GENOFFICE_AUTH_DIR: join(scratch.home, '.ieumoffice'),
      // Codex finds its folder from the Windows profile, not USERPROFILE: without
      // these the vendor programs answer with the signed-in state of whoever runs this
      CODEX_HOME: join(scratch.home, '.codex'),
      CLAUDE_CONFIG_DIR: join(scratch.home, '.claude'),
      GENOFFICE_NO_SPARE_VIEW: '1',
      GENOFFICE_LANG: 'ko',
    },
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Window contents plus every visible child view, as PNG layers with DIP bounds. */
async function grabLayers(app) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.getParentWindow())
    const [cw, ch] = win.getContentSize()
    const layers = []
    const base = await win.webContents.capturePage()
    layers.push({ x: 0, y: 0, width: cw, height: ch, png: base.toPNG().toString('base64') })
    const walk = async (view) => {
      for (const child of view.children ?? []) {
        if (child.webContents && child.getVisible?.() !== false && child.webContents !== win.webContents) {
          const b = child.getBounds()
          if (b.width > 0 && b.height > 0) {
            const img = await child.webContents.capturePage()
            layers.push({ ...b, png: img.toPNG().toString('base64') })
          }
        }
        await walk(child)
      }
    }
    await walk(win.contentView)
    return { width: cw, height: ch, layers }
  })
}

/** crop: [x, y, width, height] in window pixels (DIP), for pictures shown at half width */
async function shot(app, name, crop) {
  const grab = await grabLayers(app)
  const dir = join(RAW, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const meta = { width: grab.width, height: grab.height, layers: [] }
  grab.layers.forEach((l, i) => {
    const file = `${i}.png`
    writeFileSync(join(dir, file), Buffer.from(l.png, 'base64'))
    meta.layers.push({ file, x: l.x, y: l.y, width: l.width, height: l.height })
  })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2))
  mkdirSync(OUT, { recursive: true })
  const args = [join(HERE, 'composite.py'), dir, join(OUT, `${name}.png`)]
  if (crop) args.push(crop.join(','))
  execFileSync('python', args, { stdio: 'inherit' })
}

async function shellPage(app) {
  for (const p of app.windows()) {
    if (await p.locator('.tab-bar').count()) return p
  }
  throw new Error('shell page not found')
}

/** The page of the tab that is showing now (the last one opened). */
async function editorPage(app, before) {
  for (let i = 0; i < 60; i++) {
    const fresh = app.windows().filter((p) => !before.includes(p))
    if (fresh.length) return fresh[fresh.length - 1]
    await sleep(500)
  }
  throw new Error('editor page did not appear')
}

async function openFromHome(app, shell, fileName) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(600)
  const home = app.windows().find((p) => p.url().includes('home') || p === shell)
  const row = shell.locator('.recent-row').filter({ hasText: fileName }).first()
  await row.waitFor({ state: 'visible', timeout: 15_000 })
  const before = [...app.windows()]
  await row.dblclick()
  return editorPage(app, before)
}

const tabOf = async (shell, file) =>
  (await shell.evaluate(() => window.aiOfficeTabs.list())).find((t) => t.title?.includes(file))

function hideSheetStreamingNotice(app) {
  const sheet = app.windows().find((p) => p.url().includes('://sheets/'))
  return sheet?.evaluate(() => {
    for (const el of document.querySelectorAll('body *')) {
      if (el.children.length === 0 && el.textContent.includes('스트리밍하는 중')) el.style.visibility = 'hidden'
    }
  })
}

/** PDF reading assist: two highlights and an underline made with the H/U keys, annotation list open. */
async function pdfReadingShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'pdf')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const pdf = app.windows().find((p) => p.url().includes('://pdf/'))
  const spans = await pdf.evaluate(() =>
    [...document.querySelectorAll('.textLayer span')]
      .filter((s) => s.textContent.trim().length > 12)
      .slice(0, 8)
      .map((s) => {
        const r = s.getBoundingClientRect()
        return { x: r.x, y: r.y, w: r.width, h: r.height }
      }),
  )
  const marks = [
    [1, 'h'],
    [3, 'u'],
    [5, 'h'],
  ]
  for (const [i, key] of marks) {
    const s = spans[i]
    if (!s) continue
    await pdf.mouse.move(s.x + 1, s.y + s.h / 2)
    await pdf.mouse.down()
    await pdf.mouse.move(s.x + s.w - 1, s.y + s.h / 2, { steps: 12 })
    await pdf.mouse.up()
    await sleep(500)
    await pdf.keyboard.press(key)
    await sleep(500)
  }
  // drop the last selection with the AI panel's clear button, which also hides the selection bar
  await pdf.locator('.ai-scope-clear').first().click().catch(() => {})
  await pdf.evaluate(() => getSelection().removeAllRanges())
  // a click on the blank page margin beside the info card deselects the last highlight
  await pdf.mouse.click(1362, 520)
  await sleep(400)
  await sleep(400)
  await pdf.getByRole('button', { name: '보기', exact: true }).first().click()
  await sleep(500)
  await pdf.evaluate(() => {
    const b = [...document.querySelectorAll('button')].filter((x) => x.offsetParent && x.innerText.trim() === '주석')
    b[b.length - 1]?.click()
  })
  await sleep(1500)
  await shot(app, 'pdf-reading')
  console.log('wrote pdf-reading')
}

/** Split view: the Word plan on the left, the budget sheet dropped on the right edge. */
async function splitShot(app, shell, opened) {
  const left = opened.find(([name]) => name === 'docs')
  const right = opened.find(([name]) => name === 'sheets')
  if (!left || !right) return
  const a = await tabOf(shell, left[1])
  const b = await tabOf(shell, right[1])
  await shell.evaluate((id) => window.aiOfficeTabs.activate(id), a.id)
  await sleep(1500)
  const bounds = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.isVisible() && !w.getParentWindow())
      .getContentBounds(),
  )
  await shell.evaluate((id) => window.aiOfficeTabs.tearOff(id, 500, 400), b.id)
  await shell.evaluate((p) => window.aiOfficeTabs.dragTornWindow(p.x, p.y), {
    x: bounds.x + bounds.width - 8,
    y: bounds.y + Math.round(bounds.height / 2),
  })
  await sleep(600)
  await shell.evaluate(() => window.aiOfficeTabs.endTornDrag())
  await sleep(4000)
  await hideSheetStreamingNotice(app)
  await sleep(300)
  await shot(app, 'split')
  console.log('wrote split')
}

/** Spacebar Quick Look over Home on the sample Word plan. */
async function quickLookShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1500)
  const row = shell.locator('.recent-row, .recent-item').filter({ hasText: '.docx' }).first()
  await row.locator('.col-check').first().click()
  await shell.evaluate(() => document.activeElement?.blur())
  await shell.keyboard.press(' ')
  await sleep(2500)
  await shot(app, 'quicklook')
  console.log('wrote quicklook')
  await shell.keyboard.press('Escape')
}

/** The AI panel input of an editor tab, emptied. Nothing typed here is ever sent. */
async function aiInputOf(app, shell, opened, name, urlPart) {
  const entry = opened.find(([n]) => n === name)
  if (!entry) return null
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes(urlPart))
  const input = page?.locator('textarea').first()
  if (!input || !(await input.count())) return null
  await input.click()
  await input.press('Control+a')
  await input.press('Backspace')
  return { page, input }
}

async function clearAiInput(target) {
  await target.input.press('Escape').catch(() => {})
  await target.input.press('Control+a').catch(() => {})
  await target.input.press('Backspace').catch(() => {})
}

/** 0.12.3 skills: `/` in the Word editor's AI input opens the skill list. */
async function skillsSlashShot(app, shell, opened) {
  const t = await aiInputOf(app, shell, opened, 'docs', '://docs/')
  if (!t) return
  await t.input.type('/')
  await t.page.locator('.ai-skill-picker').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(800)
  await shot(app, 'skills-slash')
  console.log('wrote skills-slash')
  await clearAiInput(t)
}

/** 0.12.3 `@`: the open and recent documents in the HWP editor's AI input. */
async function docMentionShot(app, shell, opened) {
  const t = await aiInputOf(app, shell, opened, 'hwp', '://hwp/')
  if (!t) return
  await t.input.type('@')
  await t.page.locator('.ai-doc-mention-picker').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(800)
  // the lower left: the list over the AI panel and part of the form beside it
  await shot(app, 'doc-mention', [0, 346, 848, 506])
  console.log('wrote doc-mention')
  await clearAiInput(t)
}

/** 0.12.3 Settings → Skills, reached from "스킬 관리…" at the end of the `/` list. */
async function skillsSettingsShot(app, shell, opened) {
  const t = await aiInputOf(app, shell, opened, 'docs', '://docs/')
  if (!t) return
  await t.input.type('/')
  await t.page.locator('.ai-skill-picker-manage').first().click()
  await sleep(2500)
  // the settings window, without the dimmed home around it
  await shot(app, 'skills-settings', [216, 60, 1008, 602])
  console.log('wrote skills-settings')
  await shell.keyboard.press('Escape').catch(() => {})
  await sleep(600)
  await clearAiInput(t)
}

/** 0.12.5 HWP memos: a reviewed copy of the sample form with the memo panel out. */
async function hwpMemoShot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '참가신청서_검토.hwpx')
  cpSync(join(HERE, 'samples-extra', '참가신청서_검토.hwpx'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(3000)
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await page.locator('.memo-rail').click()
  await page.locator('.memo-card').nth(2).waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(1500)
  await shot(app, 'hwp-memo')
  console.log('wrote hwp-memo')
  if (!ONLY.length || ONLY.includes('hwp-memo-menu')) {
    // 0.12.6: the right-click menu on a selected title offers 메모
    await sleep(800)
    await page.mouse.click(900, 374)
    await page.keyboard.press('Home')
    await page.keyboard.press('Shift+End')
    await sleep(400)
    await page.mouse.click(900, 374, { button: 'right' })
    await page
      .frameLocator('.hwp-editor-host iframe')
      .locator('.context-menu .md-item[data-cmd="insert:comment"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
    await sleep(800)
    await shot(app, 'hwp-memo-menu')
    console.log('wrote hwp-memo-menu')
    await page.keyboard.press('Escape')
    await sleep(400)
  }
  if (!ONLY.length || ONLY.includes('hwp-format-copy')) {
    // 0.12.5 format copy: Alt+C with the caret in the form's title opens the dialog
    await page.locator('.memo-panel .memo-close, .memo-panel [aria-label="닫기"]').first().click().catch(() => {})
    const editor = page.frameLocator('.hwp-editor-host iframe')
    await sleep(800)
    // the caret on the form's title, "참가 신청서"
    await page.mouse.click(900, 374)
    await sleep(500)
    await page.keyboard.press('Alt+c')
    await editor.locator('.dialog-btn-primary').first().waitFor({ state: 'visible', timeout: 10_000 })
    await sleep(1000)
    await shot(app, 'hwp-format-copy')
    console.log('wrote hwp-format-copy')
  }
}

/** 0.12.7: the memo list in its own column beside the document, next to the AI panel. */
async function hwpMemoSideShot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '참가신청서_메모칸.hwpx')
  cpSync(join(HERE, 'samples-extra', '참가신청서_검토.hwpx'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(3000)
  const toggle = page.locator('.memo-toggle')
  if (!(await toggle.evaluate((el) => el.classList.contains('on')))) await toggle.click()
  await page.locator('.memo-side .memo-card').nth(2).waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(1500)
  await shot(app, 'hwp-memo-side')
  console.log('wrote hwp-memo-side')
}

/** 0.12.5 Word mail merge: the 메일 ribbon tab of the sample plan. */
async function docsMailingsShot(app, shell, opened, scratch) {
  const entry = opened.find(([name]) => name === 'docs')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://docs/'))
  await page.locator('.ribbon-tab', { hasText: /^\s*메일\s*$/ }).first().click()
  await sleep(1000)
  // a made-up list of participating shops; the picker is answered without a dialog
  const list = join(scratch.docs, '가을 북페어', '참가서점_명단.csv')
  writeFileSync(
    list,
    '﻿상호,대표자,부스\r\n골목책방 오늘,한서진,A-3\r\n바람서점,오지훈,B-1\r\n작은숲 출판사,이수아,C-2\r\n',
  )
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, list)
  await page.locator('.ribbon-btn, button', { hasText: '메일 병합 시작' }).first().click()
  await page.locator('.modal-mailmerge').waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('.modal-mailmerge button', { hasText: '받는 사람 목록 선택' }).click()
  await page.locator('.mailmerge-field').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(1200)
  await shot(app, 'docs-mailings')
  console.log('wrote docs-mailings')
}

/** 0.12.6 local AI: Settings → AI model, adding a server on this PC (nothing is sent). */
async function localAiShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  const card = shell.locator('.set-local-ai')
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  await card.locator('button', { hasText: '서버 추가' }).first().click()
  await shell.locator('#set-local-name').fill('내 PC의 Ollama')
  await shell.locator('#set-local-address').fill('http://localhost:11434')
  await shell.locator('#set-local-address').blur()
  await card.scrollIntoViewIfNeeded()
  await shell.locator('.set-local-form').first().scrollIntoViewIfNeeded()
  await sleep(1500)
  await shot(app, 'local-ai', [216, 60, 1008, 602])
  console.log('wrote local-ai')
  await shell.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.12.8 HTML math: the equation dialog over the sample page, with a formula typed in. */
async function htmlMathShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'html')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://html/'))
  // a block of the page picked first: the formula goes after it
  const frame = page.frameLocator('iframe').first()
  const target = frame.locator(process.env.IEUM_MATH_TARGET ?? 'main p, section p, p').first()
  await target.scrollIntoViewIfNeeded().catch(() => {})
  await target.click()
  await sleep(800)
  await page.locator('button[aria-label="수식 삽입"]').first().click()
  const dialog = page.locator('.html-math-dialog')
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(800)
  await dialog.locator('textarea').fill(
    process.env.IEUM_MATH_LATEX ?? '\\text{할인가}=\\text{정가}\\times\\left(1-\\frac{r}{100}\\right)',
  )
  await sleep(1500)
  await shot(app, 'html-math')
  console.log('wrote html-math')
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.12.8 direct ChatGPT: the AI panel's connect guide with "ChatGPT를 써요" open (nothing is pressed after). */
async function chatgptDirectShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'docs')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://docs/'))
  const path = page.locator('.ai-sub-guide-path[data-path="chatgpt"]').first()
  await path.waitFor({ state: 'visible', timeout: 30_000 })
  await shot(app, 'chatgpt-ask')
  console.log('wrote chatgpt-ask')
  await path.click()
  await page.locator('.ai-sub-guide-open[data-path="chatgpt"]').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(1200)
  await shot(app, 'chatgpt-direct')
  console.log('wrote chatgpt-direct')
  // the Codex way inside it, then back: only links, nothing that starts a sign-in
  await page.locator('.ai-sub-guide-alternate[data-path="codex"]').first().click()
  await page.locator('.ai-sub-guide-open[data-path="codex"]').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(1200)
  await shot(app, 'chatgpt-codex-way')
  console.log('wrote chatgpt-codex-way')
}

/** 0.12.8 Settings → AI: the three subscription cards (Claude, ChatGPT, Codex). */
async function aiCardsShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  await shell.locator('.ai-sub-card').first().waitFor({ state: 'visible', timeout: 15_000 })
  await shell.locator('.ai-sub-card[data-provider="chatgpt"]').first().scrollIntoViewIfNeeded().catch(() => {})
  await sleep(1500)
  await shot(app, 'ai-cards-0128', [216, 60, 1008, 602])
  console.log('wrote ai-cards-0128')
  await shell.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.12.9 projects: Home → 프로젝트, a new project with its instructions saved. */
async function projectsShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.nav-item', { hasText: '프로젝트' }).first().click()
  await shell.getByRole('button', { name: '새 프로젝트' }).first().click()
  await shell.locator('.projects-create input').fill('가을 북페어 준비')
  await shell.getByRole('button', { name: '만들기', exact: true }).click()
  await shell.locator('.projects-textarea').waitFor({ state: 'visible', timeout: 15_000 })
  await shell
    .locator('.projects-textarea')
    .fill(
      '가을 북페어(11월 15일, 시민회관) 준비 자료를 만든다.\n' +
        '- 안내문은 학부모가 읽기 쉽게 짧은 문장으로\n' +
        '- 보고서는 개조식, 문장 끝은 "~함"\n' +
        '- 예산은 "북페어_예산표.xlsx"의 숫자만 쓴다',
    )
  await shell.getByRole('button', { name: '저장', exact: true }).click()
  await shell.getByText('저장했습니다.').first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
  await sleep(1200)
  await shot(app, 'projects-0129')
  console.log('wrote projects-0129')
}

/** 0.12.9 projects: the HWP editor's AI panel with the 프로젝트 picker open (run after projectsShot). */
async function projectPickerShot(app, shell, opened) {
  const t = await aiInputOf(app, shell, opened, 'hwp', '://hwp/')
  if (!t) return
  await t.page.locator('.ai-project-chip').first().click()
  await t.page.locator('.ai-project-pop').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(900)
  // the lower left: the picker over the AI panel and the form beside it
  await shot(app, 'project-picker-0129', [0, 606, 900, 254])
  console.log('wrote project-picker-0129')
  await t.page.keyboard.press('Escape').catch(() => {})
  await sleep(400)
}

/** 0.12.10: cells copied from a spreadsheet, the caret in a form cell, Ctrl+V: 셀 붙이기. */
async function hwpCellPasteShot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '참가신청서_붙이기.hwpx')
  cpSync(join(SAMPLES, '참가신청서.hwpx'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(3000)
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(1200)
  if (PROBE) {
    await shot(app, 'hwp-cell-paste-probe')
    console.log('wrote hwp-cell-paste-probe')
    return
  }
  const [x, y] = (process.env.CELL_AT ?? '700,520').split(',').map(Number)
  await page.mouse.click(x, y)
  await sleep(500)
  await app.evaluate(({ clipboard }) => {
    clipboard.write({
      text: '김하늘\t3학년 2반\t그림책\r\n이도윤\t3학년 5반\t만화\r\n',
      html:
        '<table><tr><td>김하늘</td><td>3학년 2반</td><td>그림책</td></tr>' +
        '<tr><td>이도윤</td><td>3학년 5반</td><td>만화</td></tr></table>',
    })
  })
  await page.keyboard.press('Control+v')
  await page
    .frameLocator('.hwp-editor-host iframe')
    .locator('[name="ieum-cell-paste"]')
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(1000)
  await shot(app, 'hwp-cell-paste-01210')
  console.log('wrote hwp-cell-paste-01210')
  await page.keyboard.press('Escape').catch(() => {})
}

/** 0.12.10: the slide selection pane (Alt+F10) on the sample deck. */
async function slidesSelectionShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'slides')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://slides/'))
  if (!page) return
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(800)
  await page.mouse.click(Number(process.env.SLIDE_X ?? 760), Number(process.env.SLIDE_Y ?? 420))
  await sleep(500)
  await page.keyboard.press('Alt+F10')
  await sleep(1800)
  await shot(app, 'slides-selection-01210')
  console.log('wrote slides-selection-01210')
  await page.keyboard.press('Alt+F10').catch(() => {})
}

/** 0.12.11: the diagram editor on a sample flowchart (draw.io file), AI panel folded. */
async function diagramShot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '북페어_신청처리.drawio')
  cpSync(join(HERE, 'samples-extra', '북페어_신청처리.drawio'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  // draw.io runs in a frame of the tab; it is ready once its page tabs are drawn
  const editor = page.frameLocator('iframe').first()
  await editor.locator('.geTabContainer, .geDiagramContainer').first().waitFor({ state: 'visible', timeout: 90_000 })
  await sleep(4000)
  const collapse = page.locator('.ai-panel-collapse')
  if (!process.env.DIAGRAM_KEEP_AI && (await collapse.isVisible().catch(() => false))) await collapse.click()
  await sleep(1500)
  if (PROBE) {
    await shot(app, 'diagram-probe')
    console.log('wrote diagram-probe')
    return
  }
  // a click on the empty canvas gives draw.io the keyboard, then the toolbar's
  // right end opens the format pane; the decision is picked last so the pane
  // shows a shape's style (page coordinates: the tab's view starts under the tab strip)
  const clicks = (process.env.DIAGRAM_CLICKS ?? '1100,640;1381,49').split(';').filter(Boolean)
  for (const at of clicks) {
    const [x, y] = at.split(',').map(Number)
    await page.mouse.click(x, y)
    await sleep(1200)
  }
  // draw.io's own shortcut for the shape library (도형)
  await page.keyboard.press(process.env.DIAGRAM_SHAPES_KEY ?? 'Control+Shift+K')
  await sleep(1500)
  // and its 창에 맞추기, so the flowchart sits whole between the two panes
  await page.keyboard.press('Control+Shift+H')
  await sleep(1500)
  const pick = process.env.DIAGRAM_PICK ?? '남은 자리'
  if (pick) {
    await editor.getByText(pick).first().click()
    await sleep(1200)
  }
  await shot(app, 'diagram-01211')
  console.log('wrote diagram-01211')
}

/** 0.12.11: the mind map's 서식 pane on its 선 tab, a main branch picked. */
async function mindmapFormatShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'mindmap')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://mindmap/'))
  if (!page) return
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(800)
  const topicName = process.env.MM_TOPIC ?? '홍보'
  await page.locator('me-tpc').filter({ hasText: new RegExp(String.raw`^\s*${topicName}\s*$`) }).first().click()
  await sleep(600)
  await page.locator('button[data-action="text-format"]').first().click()
  await page.locator('.mm-format-panel').first().waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(600)
  if (process.env.MM_TAB !== 'text') {
    await page.locator('button[data-action="format-tab-line"]').first().click()
    await sleep(800)
    // one change on the branch, so the picture shows what the pane does
    const shape = process.env.MM_SHAPE ?? '둥근 꺾은선'
    if (shape) await page.locator(`.mm-format-shapes button[aria-label="${shape}"]`).first().click()
    await sleep(1000)
  }
  await shot(app, 'mindmap-format-01211')
  console.log('wrote mindmap-format-01211')
  // take the change back: an unsaved map asks before the app may close
  await page.keyboard.press('Escape').catch(() => {})
  await page.keyboard.press('Control+z').catch(() => {})
  await sleep(800)
}

/**
 * Sample files a version's scenes bring in beside capture/samples. 0.12.12 reads
 * its FreeMind map from here; the release run kept it outside the repository.
 */
const EXTRA = process.env.IEUM_EXTRA ?? join(HERE, 'samples-extra')

/**
 * 0.12.12: PDF 변환 › HWP로 변환 on the sample notice. The PDF opens in a new
 * Hangul tab whose own PDF import dialog asks how to lay it out (one picture),
 * then the imported document (another). The PDF file is not written.
 */
async function hwpFromPdfShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'pdf')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const pdf = app.windows().find((p) => p.url().includes('://pdf/'))
  if (!pdf) return
  await pdf.locator('button[data-action="convert-pdf"]').first().click()
  const item = pdf.locator('[role="menuitem"]', { hasText: 'HWP로 변환' }).first()
  await item.waitFor({ state: 'visible', timeout: 10_000 })
  await sleep(800)
  if (want('hwp-from-pdf-menu-01212')) {
    await shot(app, 'hwp-from-pdf-menu-01212')
    console.log('wrote hwp-from-pdf-menu-01212')
  }
  const before = [...app.windows()]
  await item.click()
  const page = await editorPage(app, before)
  const editor = page.frameLocator('.hwp-editor-host iframe')
  await editor.locator('.dialog-pdf-import-body').first().waitFor({ state: 'visible', timeout: 90_000 })
  await sleep(1500)
  await shot(app, 'hwp-from-pdf-01212')
  console.log('wrote hwp-from-pdf-01212')
  if (!want('hwp-from-pdf-done-01212')) return
  await editor.locator('.dialog-btn-primary').first().click()
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 120_000 })
  await sleep(3000)
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(1500)
  await shot(app, 'hwp-from-pdf-done-01212')
  console.log('wrote hwp-from-pdf-done-01212')
}

/** 0.12.12: a FreeMind map (.mm) opened in the mind map editor, imported as a new map. */
async function mindmapMmShot(app, shell, scratch) {
  const name = process.env.MM_FILE ?? '독서동아리_계획.mm'
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(EXTRA, name), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.locator('me-tpc').first().waitFor({ state: 'visible', timeout: 60_000 })
  await sleep(2500)
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(1500)
  await shot(app, 'mindmap-mm-01212')
  console.log('wrote mindmap-mm-01212')
}

/** 0.13.0: the PDF print dialog with 쪽 배치 set to four pages on a sheet. Nothing is printed. */
async function printLayoutShot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'pdf')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://pdf/'))
  if (!page) return
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(1000)
  await page.locator('.pdf-thumb .pdf-thumb-box').first().click()
  await page.keyboard.press('Control+p')
  const dialog = page.locator('.pdf-print-dialog')
  await dialog.waitFor({ state: 'visible', timeout: 30_000 })
  const panel = dialog.locator('.gs-pl')
  await panel.locator('input[data-pl="mode"][value="nup"]').check()
  await panel.locator('select[data-pl="nup-count"]').selectOption(process.env.NUP ?? '4')
  await sleep(2500)
  // the arranged sheet sits under the options: bring it into the dialog's view
  await panel.locator('[data-pl="system-note"]').scrollIntoViewIfNeeded().catch(() => {})
  await dialog.evaluate((el) => { el.scrollTop = el.scrollHeight }).catch(() => {})
  await sleep(1200)
  await shot(app, 'print-layout-0130')
  console.log('wrote print-layout-0130')
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(800)
}

/** 0.13.0: Settings → 편집기와 AI, every editor still on. Nothing is changed. */
async function editorChoiceShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  await shell.locator('.set-nav-item', { hasText: '편집기와 AI' }).first().click()
  await sleep(1500)
  await shot(app, 'editor-choice-0130', [216, 60, 1008, 602])
  console.log('wrote editor-choice-0130')
  await shell.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.13.1: the new warm paper-craft whiteboard editor with a two-page book fair planning board. */
async function whiteboardShot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '북페어_기획보드.whiteboard')
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.locator('.wb-zoom-level').first().waitFor({ state: 'visible', timeout: 60_000 })
  await sleep(2000)
  const closeAi = page.locator('.ai-dock button.wb-btn', { hasText: '×' }).first()
  if (await closeAi.isVisible().catch(() => false)) await closeAi.click()
  await sleep(1000)
  await page.locator('.wb-zoom-level').first().click()
  await sleep(1800)
  await shot(app, 'whiteboard-0131')
  console.log('wrote whiteboard-0131')
}

/** 0.13.1: Settings → 연동 showing the unified Connected Services cards (Notion, Canva, Obsidian, Law, kordoc). */
async function connectorsShot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  await shell.locator('.set-nav-item', { hasText: '연동' }).first().click()
  await sleep(1800)
  // Scroll the right settings pane so the Connected Services heading and all cards fit without clipping
  await shell.evaluate(() => {
    const pane = document.querySelector('.set-content') ?? document.querySelector('.set-body')
    const heading = [...document.querySelectorAll('.set-pane-subtitle')].find((el) =>
      el.textContent?.includes('연결한 서비스'),
    )
    if (pane && heading) {
      const top = heading.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 16
      pane.scrollTop = Math.max(0, top)
    }
  })
  await sleep(800)
  const crop = await shell.evaluate(() => {
    const dlg = document.querySelector('.set-dialog') ?? document.querySelector('.set-modal')
    if (!dlg) return [216, 60, 1008, 668]
    const r = dlg.getBoundingClientRect()
    const pad = 24
    return [
      Math.max(0, Math.round(r.x - pad)),
      Math.max(0, Math.round(r.y - pad)),
      Math.round(r.width + pad * 2),
      Math.round(r.height + pad * 2),
    ]
  })
  await shot(app, 'connectors-0131', crop)
  console.log('wrote connectors-0131', crop)
  await shell.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.13.3: standalone PDF Tools window showing all 24 local tools in a clean wide grid. */
async function pdfTools0133Shot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1000)
  await shell.locator('.quick-card', { hasText: 'PDF 도구' }).first().click()
  let pdfToolsPage = null
  for (let i = 0; i < 40; i++) {
    pdfToolsPage = app.windows().find((p) => p.url().includes('pdf-tools.html'))
    if (pdfToolsPage) break
    await sleep(400)
  }
  if (!pdfToolsPage) throw new Error('pdf-tools window did not open')
  await pdfToolsPage.waitForLoadState('domcontentloaded')
  await sleep(1200)
  await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('pdf-tools.html'))
    if (win) {
      win.setContentSize(1320, 940)
      win.center()
    }
  })
  await sleep(1500)
  const b64 = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('pdf-tools.html'))
    if (!win) throw new Error('pdf-tools BrowserWindow not found')
    const img = await win.webContents.capturePage()
    return img.toPNG().toString('base64')
  })
  mkdirSync(OUT, { recursive: true })
  writeFileSync(join(OUT, 'pdf-tools-0133.png'), Buffer.from(b64, 'base64'))
  console.log('wrote pdf-tools-0133')
  await pdfToolsPage.close().catch(() => {})
  await sleep(600)
}

/** 0.13.3: upgraded split live print preview in Docs with unified destination, 2-up borders, and watermark. */
async function printUpgrade0133Shot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'docs')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2500)
  const page = app.windows().find((p) => p.url().includes('://docs/'))
  if (!page) return
  const collapse = page.locator('.ai-panel-collapse')
  if (await collapse.isVisible().catch(() => false)) await collapse.click()
  await sleep(800)
  await page.locator('button[data-quick-print="main"]').first().click()
  const dialog = page.locator('.modal.print-dialog')
  await dialog.waitFor({ state: 'visible', timeout: 30_000 })
  await sleep(1200)
  // Pick Save as PDF so the unified destination dropdown clearly shows the integrated output options
  const printerSel = dialog.locator('select[data-print="printer"]')
  const pdfOpt = await printerSel.evaluate((sel) => {
    const opts = [...sel.options]
    const hit = opts.find((o) => o.value === '__save_pdf__' || o.value.includes('pdf') || o.text.includes('PDF'))
    return hit ? hit.value : null
  })
  if (pdfOpt) await printerSel.selectOption(pdfOpt)
  // Enable 2-up with thin borders and a clean diagonal watermark so LivePrintPreview renders the arranged result
  await dialog.locator('input[data-pl="mode"][value="nup"]').check().catch(() => {})
  await dialog.locator('select[data-pl="nup-count"]').selectOption('2').catch(() => {})
  const borderSel = dialog.locator('select[data-pl="nup-border"]')
  if (await borderSel.isVisible().catch(() => false)) {
    await borderSel.selectOption('thin').catch(() => {})
  }
  const wmDetails = dialog.locator('details[data-pl="watermark-section"]')
  if (await wmDetails.count()) {
    await wmDetails.locator('summary').click().catch(() => {})
    await sleep(300)
    await dialog.locator('input[data-pl="wm-kind"][value="text"]').check().catch(() => {})
    await dialog.locator('input[data-pl="wm-text"]').fill('검토본').catch(() => {})
  }
  // Wait for PDFium LivePrintPreview image to render
  await dialog.locator('img[data-pl="live-img"]').waitFor({ state: 'visible', timeout: 25_000 }).catch(() => {})
  await sleep(2000)
  await shot(app, 'print-upgrade-0133')
  console.log('wrote print-upgrade-0133')
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.13.3: Whiteboard editor upgrade with the 12 built-in localized board templates gallery open. */
async function whiteboardTemplates0133Shot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '북페어_기획보드.whiteboard')
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.locator('.wb-zoom-level').first().waitFor({ state: 'visible', timeout: 60_000 })
  await sleep(2000)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(800)
  await page.locator('button.wb-tool-btn[aria-label="템플릿"]').first().click()
  await page.locator('.wb-template-modal').waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(1500)
  await shot(app, 'whiteboard-templates-0133')
  console.log('wrote whiteboard-templates-0133')
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.13.4: Hangul editor with the left workpane (개요 · 찾기 · 참고문헌) open beside a structured HWPX report. */
async function hwpWorkpane0134Shot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '가을북페어_기획서.hwpx')
  cpSync(join(HERE, 'samples-extra', '가을북페어_기획서.hwpx'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(2500)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(800)
  const toggle = page.locator('button.workpane-toggle').first()
  await toggle.waitFor({ state: 'visible', timeout: 15_000 })
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
    await toggle.click()
  }
  await page.locator('.workpane-side:not(.collapsed)').first().waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(1800)
  await shot(app, 'hwp-workpane-0134')
  console.log('wrote hwp-workpane-0134')
  if ((await toggle.getAttribute('aria-pressed')) === 'true') {
    await toggle.click().catch(() => {})
  }
  await sleep(600)
  // close the extra sample tab so subsequent shots keep the standard un-overflowed tab strip
  const extraTab = await tabOf(shell, '가을북페어_기획서.hwpx')
  if (extraTab) {
    await shell.evaluate((id) => window.aiOfficeTabs.close(id), extraTab.id).catch(() => {})
    await sleep(600)
  }
}

/** 0.13.4: Editor-side file list panel open beside the Word plan, showing current folder & registered folders. */
async function filePanel0134Shot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'docs')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2000)
  const page = app.windows().find((p) => p.url().includes('://docs/'))
  if (page) {
    const collapseAi = page.locator('.ai-panel-collapse').first()
    if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  }
  await shell.evaluate(() => window.aiOfficeFilePanel.setOpen(true))
  await shell.locator('.file-panel:not([hidden])').first().waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(2000)
  await shot(app, 'file-panel-0134')
  console.log('wrote file-panel-0134')
  await shell.evaluate(() => window.aiOfficeFilePanel.setOpen(false))
  await sleep(600)
}

/** 0.13.4: Settings → AI showing subscription cards including Google Antigravity. */
async function antigravity0134Shot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  await sleep(1000)
  const okBtn = shell.getByRole('button', { name: '확인', exact: true }).first()
  if (await okBtn.isVisible().catch(() => false)) {
    await okBtn.click()
    await sleep(800)
  }
  await shell.locator('.ai-sub-card').first().waitFor({ state: 'visible', timeout: 15_000 })
  await shell.locator('.ai-sub-card[data-provider="antigravity"]').first().scrollIntoViewIfNeeded().catch(() => {})
  // hide any PC-local plan tier suffix (e.g. "연결됨 · ultra") so the screenshot shows neutral product UI
  await shell.evaluate(() => {
    for (const el of document.querySelectorAll('.ai-sub-card .ai-sub-state, .ai-sub-card [class*="state"], .ai-sub-card [class*="status"]')) {
      if (el.children.length === 0 && el.textContent && el.textContent.includes('·')) {
        el.textContent = el.textContent.split('·')[0].trim()
      }
    }
  })
  await sleep(1200)
  const crop = await shell.evaluate(() => {
    const dlg = document.querySelector('.set-dialog') ?? document.querySelector('.set-modal')
    if (!dlg) return [216, 60, 1008, 668]
    const r = dlg.getBoundingClientRect()
    const pad = 24
    return [
      Math.max(0, Math.round(r.x - pad)),
      Math.max(0, Math.round(r.y - pad)),
      Math.round(r.width + pad * 2),
      Math.round(r.height + pad * 2),
    ]
  })
  await shot(app, 'antigravity-0134', crop)
  console.log('wrote antigravity-0134', crop)
  const closeBtn = shell.locator('.set-close').first()
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click()
  } else {
    await shell.keyboard.press('Escape').catch(() => {})
  }
  await sleep(800)
}

/** 0.13.4: Blank HTML editor showing the 5 offline 1-page practical templates. */
async function htmlTemplates0134Shot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1000)
  const before = [...app.windows()]
  await shell.locator('.quick-card', { hasText: 'HTML' }).first().click()
  const page = await editorPage(app, before)
  await page.locator('[data-testid="html-blank-templates"]').first().waitFor({ state: 'visible', timeout: 30_000 })
  await sleep(1200)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(1000)
  await shot(app, 'html-templates-0134')
  console.log('wrote html-templates-0134')
}

/** 0.13.5: Hangul document check panel with the page-fit tidy bar, after one run on the HWPX report. */
async function hwpPagefit0135Shot(app, shell, scratch) {
  const file = join(scratch.docs, '가을 북페어', '가을북페어_기획서.hwpx')
  cpSync(join(HERE, 'samples-extra', '가을북페어_기획서.hwpx'), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(2500)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(800)
  await page.locator('.hwp-topbar-button', { hasText: '문서 점검' }).first().click()
  await page.locator('.doc-check').first().waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(2500)
  await page.locator('select[aria-label="쪽 맞춤 다듬기"]').first().selectOption('gongmun')
  await page.locator('.doc-check-fix', { hasText: '쪽 다듬기' }).first().click()
  await page.locator('.doc-check-note').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {})
  await sleep(2000)
  await shot(app, 'hwp-pagefit-0135')
  console.log('wrote hwp-pagefit-0135')
}

/** 0.13.5: Slides AI helper on a new deck, with the template gallery dialog open. */
async function slidesTemplates0135Shot(app, shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1000)
  const before = [...app.windows()]
  await shell.locator('.quick-card[data-kind="pptx"]').first().click()
  const page = await editorPage(app, before)
  await page.locator('[data-template-browse]').first().waitFor({ state: 'visible', timeout: 30_000 })
  await sleep(1500)
  await page.locator('[data-template-browse]').first().click()
  await page.locator('.ai-tpl-dialog').first().waitFor({ state: 'visible', timeout: 15_000 })
  await sleep(4000)
  await shot(app, 'slides-templates-0135')
  console.log('wrote slides-templates-0135')
  await page.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 0.13.5: Word editor with the horizontal and the new vertical ruler shown. */
async function docsRuler0135Shot(app, shell, opened) {
  const entry = opened.find(([name]) => name === 'docs')
  if (!entry) return
  await shell.locator('.tab-title', { hasText: entry[1] }).first().click()
  await sleep(2000)
  const page = app.windows().find((p) => p.url().includes('://docs/'))
  if (!page) return
  await page.getByText('보기', { exact: true }).first().click()
  await sleep(800)
  const ruler = page.locator('button.rb-big[data-tip="눈금자 표시/숨기기"]').first()
  if (!(await ruler.getAttribute('class')).includes('active')) await ruler.click()
  await sleep(2500)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(1500)
  await shot(app, 'docs-ruler-0135')
  console.log('wrote docs-ruler-0135')
}

const want = (name) => !ONLY.length || ONLY.includes(name)

/** Open a .hwpx from samples-extra in the Hangul editor, AI panel folded. */
async function openHwpExtra(app, shell, scratch, name) {
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(HERE, 'samples-extra', name), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(2500)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(800)
  return page
}

/** 0.13.8: a report the built-in hangeul-gosu skill made, open in the Hangul editor. */
async function hwpGosu0138Shot(app, shell, scratch) {
  await openHwpExtra(app, shell, scratch, '무인반납함_확대계획.hwpx')
  await sleep(1500)
  await shot(app, 'hwp-gosu-0138')
  console.log('wrote hwp-gosu-0138')
}

/** 0.13.8: one Hangul document split side by side (View > 창 나누기: 좌우로). */
async function hwpSplit0138Shot(app, shell, scratch) {
  const page = await openHwpExtra(app, shell, scratch, '가을북페어_기획서.hwpx')
  const frame = await (await page.waitForSelector('.hwp-editor-host iframe')).contentFrame()
  const ok = await frame.evaluate(() => window.__ieumSplitWindow('side'))
  if (!ok) throw new Error('split did not open')
  await frame.waitForSelector('.ieum-split-mirror canvas', { timeout: 20_000 })
  await sleep(3000)
  // the right pane shows page 2, so the picture reads as two places of one document
  await frame.evaluate(() => {
    const m = document.querySelector('.ieum-split-mirror')
    m.scrollTop = m.scrollHeight / 2
  })
  await sleep(2000)
  await shot(app, 'hwp-split-0138')
  console.log('wrote hwp-split-0138')
}

/** 0.13.9: a worksheet with thinking frames, made with the built-in hangeul-gosu skill. */
async function hwpWorksheet0139Shot(app, shell, scratch) {
  await openHwpExtra(app, shell, scratch, '쟁점토론_활동지.hwpx')
  await sleep(1500)
  await shot(app, 'hwp-worksheet-0139')
  console.log('wrote hwp-worksheet-0139')
}

/** 0.13.9: a formative quiz with a passage box, <보기> and answer boxes. */
async function hwpQuiz0139Shot(app, shell, scratch) {
  await openHwpExtra(app, shell, scratch, '국어_형성평가.hwpx')
  await sleep(1500)
  await shot(app, 'hwp-quiz-0139')
  console.log('wrote hwp-quiz-0139')
}

/** Open Settings from the account button; returns the crop box of the dialog. */
async function openSettings(shell) {
  await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
  await sleep(1200)
  await shell.locator('.account-btn').first().click()
  await sleep(1000)
  const okBtn = shell.getByRole('button', { name: '확인', exact: true }).first()
  if (await okBtn.isVisible().catch(() => false)) {
    await okBtn.click()
    await sleep(800)
  }
}

async function settingsCrop(shell) {
  return shell.evaluate(() => {
    const dlg = document.querySelector('.set-dialog') ?? document.querySelector('.set-modal')
    if (!dlg) return [216, 60, 1008, 668]
    const r = dlg.getBoundingClientRect()
    const pad = 24
    return [
      Math.max(0, Math.round(r.x - pad)),
      Math.max(0, Math.round(r.y - pad)),
      Math.round(r.width + pad * 2),
      Math.round(r.height + pad * 2),
    ]
  })
}

async function closeSettings(shell) {
  const closeBtn = shell.locator('.set-close').first()
  if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click()
  else await shell.keyboard.press('Escape').catch(() => {})
  await sleep(800)
}

/** 0.14.0: Settings > AI with the Solar Free card, before it is turned on (notice and the two optional consents). */
async function solarFree0140Shot(app, shell) {
  await openSettings(shell)
  const card = shell.locator('.ai-sub-card[data-free-solar]').first()
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  // start the picture at the section title so the card reads from its heading
  await shell.evaluate(() => {
    const card = document.querySelector('.ai-sub-card[data-free-solar]')
    const head = card?.previousElementSibling?.previousElementSibling ?? card
    head.scrollIntoView({ block: 'start' })
  })
  await sleep(1200)
  await shot(app, 'solar-free-0140', await settingsCrop(shell))
  console.log('wrote solar-free-0140')
  await closeSettings(shell)
}

/** 0.14.0: Settings > General with screen size, default document zoom and the recent-file switches. */
async function settingsGeneral0140Shot(app, shell) {
  await openSettings(shell)
  await shell.locator('.set-nav-item', { hasText: '일반' }).first().click()
  await sleep(1200)
  await shell.evaluate(() => {
    const leaves = [...document.querySelectorAll('.set-dialog *, .set-modal *')].filter((e) => e.children.length === 0)
    const leaf = (text) => leaves.find((e) => e.textContent.trim() === text)
    // the picture shows the zoom and recent-file rows; rows that carry this PC's
    // account name or folders are not the product's to show, so they are hidden
    const rowOf = (el) => {
      let r = el
      while (r && r.parentElement && !r.parentElement.matches('.set-pane, .set-section, section, [class*="set-pane"]')) r = r.parentElement
      return r
    }
    for (const text of ['사용자 이름', '저장 위치']) {
      const el = leaf(text)
      const row = el && rowOf(el)
      if (row) row.style.display = 'none'
    }
    const recent = leaf('홈에 최근 파일 보이기')
    const size = leaf('화면 크기')
    // keep both groups in one picture: hide whatever sits between them
    if (size && recent) {
      const a = rowOf(size), b = rowOf(recent)
      if (a && b && a.parentElement === b.parentElement) {
        let n = a.nextElementSibling
        let afterZoom = 0
        while (n && n !== b) {
          if (afterZoom >= 1) n.style.display = 'none'
          afterZoom++
          n = n.nextElementSibling
        }
      }
    }
    size?.scrollIntoView({ block: 'start' })
  })
  await sleep(1000)
  await shot(app, 'settings-zoom-0140', await settingsCrop(shell))
  console.log('wrote settings-zoom-0140')
  await closeSettings(shell)
}

/** 0.14.0: a booth timetable with diagonal cell borders, open in the Excel editor. */
async function sheetsDiagonal0140Shot(app, shell, scratch) {
  const name = '북페어_부스배치표.xlsx'
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(HERE, 'samples-extra', name), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForLoadState('domcontentloaded')
  await sleep(9000)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(1500)
  await hideSheetStreamingNotice(app)
  await sleep(300)
  await shot(app, 'sheets-diagonal-0140')
  console.log('wrote sheets-diagonal-0140')
}

/** 0.14.2: a half-filled application form in the Hangul editor, with the form check open. */
async function formReview0142Shot(app, shell, scratch) {
  const name = '참가신청서_작성중.hwpx'
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(HERE, 'samples-extra', name), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForSelector('.hwp-app[data-phase="ready"]', { timeout: 90_000 })
  await sleep(4000)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(800)
  await page.getByRole('button', { name: '문서 점검', exact: true }).first().click()
  await sleep(1500)
  await page.locator('.form-review').getByRole('button', { name: '양식 점검' }).first().click()
  await page.locator('.form-review details').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {})
  await page.evaluate(() => document.querySelectorAll('.form-review details').forEach((d) => (d.open = !/검사 범위/.test(d.querySelector('summary')?.textContent ?? ''))))
  await sleep(2500)
  console.log(await page.locator('.form-review').first().innerText().catch(() => 'no form-review'))
  await shot(app, 'form-review-0142')
  console.log('wrote form-review-0142')
}

/** 0.14.2: page break preview of a long sales sheet, page lines and print area ready to drag. */
async function sheetsPagebreak0142Shot(app, shell, scratch) {
  const name = '북페어_판매기록.xlsx'
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(HERE, 'samples-extra', name), file)
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.waitForLoadState('domcontentloaded')
  await sleep(9000)
  const collapseAi = page.locator('.ai-panel-collapse').first()
  if (await collapseAi.isVisible().catch(() => false)) await collapseAi.click()
  await sleep(1000)
  await page.locator('.view-btn[aria-label="페이지 나누기 미리 보기"]').first().click()
  await sleep(4000)
  await hideSheetStreamingNotice(app)
  await sleep(300)
  await shot(app, 'sheets-pagebreak-0142')
  console.log('wrote sheets-pagebreak-0142')
}

/**
 * 0.14.3: the HTML editor's AI panel against a scripted model, as the app's
 * own e2e tests do it (e2e/diagram-ai.spec.ts). No Claude or Codex program
 * runs and no subscription is used: the shared `ai:stream` channel is replaced
 * from the main process. The scripted model reads the outline, reads the list
 * of visitors, and writes one infographic marker whose numbers quote the
 * document word for word. The app checks the quotes and draws the chart
 * itself, as it does for a real model. The panel shows the turn's work as one
 * line, opened here to show its steps.
 */
async function htmlInfographic0143Shot(app, shell, scratch) {
  const name = '북페어_결과보고.html'
  const file = join(scratch.docs, '가을 북페어', name)
  cpSync(join(HERE, 'samples-extra', name), file)
  const viz = {
    kind: 'line',
    title: '날짜별 방문자',
    sample: false,
    rows: [
      ['1일차', 820, '1일차(11월 14일 금) 방문자 820명'],
      ['2일차', 1140, '2일차(11월 15일 토) 방문자 1,140명'],
      ['3일차', 1560, '3일차(11월 16일 일) 방문자 1,560명'],
    ].map(([period, value, evidence]) => ({ label: '방문자', text: '', value, unit: '명', period, evidence })),
  }
  const attr = JSON.stringify(viz)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;')
  const heading = '<h2>3. 다음 해에 고칠 점</h2>'
  const turns = [
    { type: 'tool-call', toolCall: { id: 'call-outline', name: 'get_outline', input: {} } },
    { type: 'tool-call', toolCall: { id: 'call-read', name: 'read_source', input: { start_line: 40, end_line: 52 } } },
    {
      type: 'tool-call',
      toolCall: {
        id: 'call-write',
        name: 'apply_ops',
        input: {
          ops: [{ op: 'str_replace', old: heading, new: `<template data-ieum-viz="${attr}"></template>\n\n  ${heading}` }],
          summary: '날짜별 방문자를 꺾은선 그래프로 넣음',
        },
      },
    },
    {
      type: 'delta',
      text: '2번 "날짜별 방문자" 아래에 사흘 동안의 방문자를 꺾은선 그래프로 넣었습니다. 숫자는 문서의 목록에 있는 값을 그대로 썼습니다.',
    },
  ]
  await app.evaluate(
    ({ ipcMain, webContents }, turns) => {
      const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0])
      const realSend = proto.send
      proto.send = function (channel, ...args) {
        if (channel === 'ai:subscription-changed') return
        return realSend.call(this, channel, ...args)
      }
      const statuses = {
        'claude-code': { provider: 'claude-code', state: 'ready', meteredAccepted: false },
        codex: { provider: 'codex', state: 'not-installed', meteredAccepted: false },
      }
      for (const channel of ['ai:subscription-statuses', 'ai:subscription-recheck']) {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => statuses)
      }
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request) => {
        const send = (chunk) => realSend.call(event.sender, 'ai:stream-chunk', { requestId: request.requestId, ...chunk })
        const tools = request.tools ?? []
        const step = request.messages.filter((m) => m.role === 'assistant').length
        const reply = tools.length === 0 ? { type: 'delta', text: '방문자 그래프' } : turns[Math.min(step, turns.length - 1)]
        setTimeout(() => {
          send(reply)
          send({ type: 'done' })
        }, 900)
      })
      for (const wc of webContents.getAllWebContents()) {
        if (!wc.isDestroyed()) realSend.call(wc, 'ai:subscription-changed', statuses)
      }
    },
    turns,
  )
  const before = [...app.windows()]
  await shell.evaluate((path) => window.aiOffice.openPath(path), file)
  const page = await editorPage(app, before)
  await page.locator('.preview-frame').first().waitFor({ state: 'visible', timeout: 60_000 })
  await sleep(3000)
  if ((await page.locator('.ai-dock.collapsed').count()) > 0) await page.locator('.ai-rail').first().click()
  await sleep(800)
  // the one-time notice about what a subscription request sends
  const notice = page.getByRole('button', { name: '확인', exact: true }).first()
  if (await notice.isVisible().catch(() => false)) await notice.click()
  await sleep(600)
  await page.locator('.ai-composer textarea').first().fill('2번 날짜별 방문자를 한눈에 보이게 그래프로 넣어 줘')
  await page.locator('.ai-send-btn').first().click()
  await page.locator('.ai-msg-streaming').first().waitFor({ state: 'detached', timeout: 90_000 }).catch(() => {})
  await sleep(2500)
  // the yellow change marks would tint the chart: clear them, as a person would after looking
  await page.getByRole('button', { name: '표시 지우기', exact: true }).first().click().catch(() => {})
  await sleep(800)
  await page.locator('.ai-work-group-summary').last().click().catch(() => {})
  await sleep(800)
  const frame = page.frameLocator('.preview-frame')
  await frame.locator('figure').first().scrollIntoViewIfNeeded().catch(() => {})
  await sleep(1500)
  console.log('figures in the page:', await frame.locator('figure').count())
  console.log(await page.locator('.copilot, .ai-dock').first().innerText().catch(() => 'no panel'))
  await shot(app, 'html-infographic-0143')
  console.log('wrote html-infographic-0143')
}

async function main() {
  const scratch = makeScratch()
  let app
  try {
    app = await launch(scratch)
    const first = await app.firstWindow()
    await first.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }, { W, H }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(W, H)
      win.center()
    }, { W, H })
    await sleep(2500)
    const shell = await shellPage(app)
    // the plan name of whatever subscription this PC has is not the product's to show
    await shell.addStyleTag({ content: '.account-sub,.ai-sub-account{display:none!important}' })

    if (PROBE) {
      console.log('windows:', app.windows().map((p) => p.url()))
      const grab = await grabLayers(app)
      console.log('layers:', grab.layers.map(({ png, ...b }) => b))
    }

    // 0.13.0 asks once which editors to keep; the scratch profile may count as an
    // existing user, so close it (keeps every editor on) before anything else
    const pick = shell.locator('.ec-pick-close')
    if (await pick.isVisible().catch(() => false)) {
      await pick.click()
      await sleep(800)
    }

    // Home with the sample folder open
    await shell.locator('.tree-name', { hasText: /^\s*가을 북페어\s*$/ }).first().click()
    await shell.locator('.recent-row').first().waitFor({ state: 'visible', timeout: 15_000 })
    await sleep(1200)

    const files = readdirSync(SAMPLES)
    const plan = [
      ['hwp', /\.hwpx?$/],
      ['docs', /\.docx$/],
      ['sheets', /\.xlsx$/],
      ['slides', /\.pptx$/],
      ['pdf', /\.pdf$/],
      ['markdown', /\.md$/],
      ['html', /\.html$/],
      ['mindmap', /\.xmind$/],
      ['epub', /\.epub$/],
    ]
    // open every sample first, so each picture carries the same tab strip and
    // only the active tab changes between them
    const opened = []
    for (const [name, re] of plan) {
      const file = files.find((f) => re.test(f))
      if (!file) {
        console.log(`skip ${name}: no sample`)
        continue
      }
      await openFromHome(app, shell, file)
      await sleep(4000)
      opened.push([name, file])
    }
    await sleep(8000)
    for (const [name, file] of opened) {
      if (ONLY.length && !ONLY.includes(name)) continue
      await shell.locator('.tab-title', { hasText: file }).first().click()
      await sleep(3500)
      if (name === 'sheets') {
        // The status line keeps the streaming notice, which names the temporary
        // copy by a random id. It says nothing about the product, so the
        // picture leaves it out.
        const sheet = app.windows().find((p) => p.url().includes('://sheets/'))
        await sheet.evaluate(() => {
          for (const el of document.querySelectorAll('body *')) {
            if (el.children.length === 0 && el.textContent.includes('스트리밍하는 중')) el.style.visibility = 'hidden'
          }
        })
        await sleep(300)
      }
      await shot(app, name)
      console.log(`wrote ${name}`)
    }
    if (want('pdf-reading')) await pdfReadingShot(app, shell, opened)
    if (want('split')) await splitShot(app, shell, opened)
    if (want('home')) {
      await shell.evaluate(() => window.aiOfficeTabs.activate('home'))
      await sleep(1500)
      await shot(app, 'home')
    }
    if (want('quicklook')) await quickLookShot(app, shell)
    if (want('skills-slash')) await skillsSlashShot(app, shell, opened)
    if (want('doc-mention')) await docMentionShot(app, shell, opened)
    if (want('skills-settings')) await skillsSettingsShot(app, shell, opened)
    if (want('docs-mailings')) await docsMailingsShot(app, shell, opened, scratch)
    if (want('local-ai')) await localAiShot(app, shell)
    if (want('hwp-memo') || want('hwp-format-copy') || want('hwp-memo-menu')) await hwpMemoShot(app, shell, scratch)
    if (want('hwp-memo-side')) await hwpMemoSideShot(app, shell, scratch)
    if (want('html-math')) await htmlMathShot(app, shell, opened)
    if (want('chatgpt-direct')) await chatgptDirectShot(app, shell, opened)
    if (want('ai-cards-0128')) await aiCardsShot(app, shell)
    if (want('projects-0129') || want('project-picker-0129')) await projectsShot(app, shell)
    if (want('project-picker-0129')) await projectPickerShot(app, shell, opened)
    if (want('hwp-cell-paste-01210')) await hwpCellPasteShot(app, shell, scratch)
    if (want('slides-selection-01210')) await slidesSelectionShot(app, shell, opened)
    if (want('mindmap-format-01211')) await mindmapFormatShot(app, shell, opened)
    if (want('diagram-01211')) await diagramShot(app, shell, scratch)
    if (want('hwp-from-pdf-01212') || want('hwp-from-pdf-menu-01212') || want('hwp-from-pdf-done-01212'))
      await hwpFromPdfShot(app, shell, opened)
    if (want('mindmap-mm-01212')) await mindmapMmShot(app, shell, scratch)
    if (want('print-layout-0130')) await printLayoutShot(app, shell, opened)
    if (want('editor-choice-0130')) await editorChoiceShot(app, shell)
    if (want('whiteboard-0131')) await whiteboardShot(app, shell, scratch)
    if (want('connectors-0131')) await connectorsShot(app, shell)
    if (want('pdf-tools-0133')) await pdfTools0133Shot(app, shell)
    if (want('print-upgrade-0133')) await printUpgrade0133Shot(app, shell, opened)
    if (want('whiteboard-templates-0133')) await whiteboardTemplates0133Shot(app, shell, scratch)
    if (want('hwp-workpane-0134')) await hwpWorkpane0134Shot(app, shell, scratch)
    if (want('file-panel-0134')) await filePanel0134Shot(app, shell, opened)
    if (want('antigravity-0134')) await antigravity0134Shot(app, shell)
    if (want('html-templates-0134')) await htmlTemplates0134Shot(app, shell)
    if (want('docs-ruler-0135')) await docsRuler0135Shot(app, shell, opened)
    if (want('slides-templates-0135')) await slidesTemplates0135Shot(app, shell)
    if (want('hwp-pagefit-0135')) await hwpPagefit0135Shot(app, shell, scratch)
    if (want('hwp-gosu-0138')) await hwpGosu0138Shot(app, shell, scratch)
    if (want('hwp-split-0138')) await hwpSplit0138Shot(app, shell, scratch)
    if (want('hwp-worksheet-0139')) await hwpWorksheet0139Shot(app, shell, scratch)
    if (want('hwp-quiz-0139')) await hwpQuiz0139Shot(app, shell, scratch)
    if (want('solar-free-0140')) await solarFree0140Shot(app, shell)
    if (want('settings-zoom-0140')) await settingsGeneral0140Shot(app, shell)
    if (want('sheets-diagonal-0140')) await sheetsDiagonal0140Shot(app, shell, scratch)
    if (want('form-review-0142')) await formReview0142Shot(app, shell, scratch)
    if (want('sheets-pagebreak-0142')) await sheetsPagebreak0142Shot(app, shell, scratch)
    if (want('html-infographic-0143')) await htmlInfographic0143Shot(app, shell, scratch)
  } finally {
    // an imported document is unsaved and may ask before the app closes: do not wait on it
    if (app) {
      const closing = app.close().catch(() => {})
      const closed = await Promise.race([closing.then(() => true), sleep(20_000).then(() => false)])
      if (!closed) {
        // the whole tree: Electron's helper processes keep the scratch profile open
        const pid = app.process().pid
        if (process.platform === 'win32') {
          try {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
          } catch {}
        } else app.process().kill()
        await sleep(2000)
      }
    }
    scratch.dispose()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
