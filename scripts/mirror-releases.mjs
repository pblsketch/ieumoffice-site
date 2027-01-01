// Syncs the latest stable desktop installers and electron-updater feeds from
// GitHub Releases (pblsketch/ieumoffice) into the Cloudflare R2 bucket
// `ieumoffice-downloads`, updating `releases.json` and `latest*.yml` atomically
// after all referenced binaries are in place. Keeps at most the current and
// previous sets so storage stays well within R2's 10 GB free tier.
//
// Usage:
//   node scripts/mirror-releases.mjs --dry-run
//   CLOUDFLARE_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... node scripts/mirror-releases.mjs
//
// Zero external dependencies: uses Node 24's built-in fetch + node:crypto
// to perform AWS Signature V4 S3 multipart uploads directly against R2.

import { createHash, createHmac } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { isAllowedDownloadFile } from '../lib/downloads.js'

export const REPO = 'pblsketch/ieumoffice'
const DEFAULT_BUCKET = 'ieumoffice-downloads'
const PART_SIZE = 50 * 1024 * 1024 // 50 MiB (R2 allows 5 MiB – 5 GiB)
const MAX_PART_RETRIES = 3

const ASSET_SLOTS = [
  ['win', (name) => /^IeumOffice-Setup-.*\.exe$/i.test(name) && !/-arm64\.exe$/i.test(name)],
  ['macArm', (name) => /^IeumOffice-.*-arm64\.dmg$/i.test(name)],
  ['macIntel', (name) => /^IeumOffice-.*-x64\.dmg$/i.test(name)],
  ['linuxAppImage', (name) => /^IeumOffice-.*\.AppImage$/i.test(name)],
  ['linuxDeb', (name) => /^ieumoffice_.*\.deb$/i.test(name)],
  ['linuxRpm', (name) => /^ieumoffice-.*\.rpm$/i.test(name)],
]

const UPDATE_ASSET_SLOTS = [
  [
    'winBlockmap',
    (name) => /^IeumOffice-Setup-.*\.exe\.blockmap$/i.test(name) && !/-arm64\.exe\.blockmap$/i.test(name),
  ],
  ['macArmZip', (name) => /^IeumOffice-.*-arm64-mac\.zip$/i.test(name)],
  ['macIntelZip', (name) => /^IeumOffice-.*-mac\.zip$/i.test(name) && !/-arm64-mac\.zip$/i.test(name)],
]

const UPDATE_MANIFEST_SLOTS = [
  ['winManifest', (name) => name === 'latest.yml'],
  ['macManifest', (name) => name === 'latest-mac.yml'],
  ['linuxManifest', (name) => name === 'latest-linux.yml'],
]

function pickSlots(stable, slots) {
  const picked = {}
  for (const [slot, match] of slots) {
    for (const rel of stable) {
      const asset = (rel.assets ?? []).find((a) => match(a.name) && isAllowedDownloadFile(a.name))
      if (!asset) continue
      picked[slot] = {
        version: rel.tag_name.replace(/^v/, ''),
        tag: rel.tag_name,
        name: asset.name,
        size: asset.size,
        url: `/download/${asset.name}`,
        githubUrl: asset.browser_download_url,
      }
      break
    }
  }
  return picked
}

export function selectReleaseFiles(releases) {
  const stable = releases.filter((r) => !r.draft && !r.prerelease)
  const latest = stable[0]
  if (!latest) throw new Error('No stable GitHub release found')

  return {
    version: latest.tag_name.replace(/^v/, ''),
    tag: latest.tag_name,
    files: pickSlots(stable, ASSET_SLOTS),
    updateFiles: pickSlots(stable, UPDATE_ASSET_SLOTS),
    manifests: pickSlots(stable, UPDATE_MANIFEST_SLOTS),
  }
}

/* ---------- Minimal AWS Signature V4 S3 client for Cloudflare R2 ---------- */

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest()
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function encodeObjectKey(key) {
  return key.split('/').map(encodeRfc3986).join('/')
}

export function buildCanonicalQuery(params) {
  if (!params || Object.keys(params).length === 0) return ''
  return Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v ?? '')}`)
    .join('&')
}

export function signS3Request({
  method,
  host,
  path,
  query = {},
  headers = {},
  payloadHash,
  accessKeyId,
  secretAccessKey,
  region = 'auto',
  service = 's3',
  now = new Date(),
}) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const canonicalQuery = buildCanonicalQuery(query)

  const lowerHeaders = new Map()
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || v === null) continue
    lowerHeaders.set(k.toLowerCase(), String(v).trim())
  }
  lowerHeaders.set('host', host)
  lowerHeaders.set('x-amz-date', amzDate)
  lowerHeaders.set('x-amz-content-sha256', payloadHash)

  const sortedNames = [...lowerHeaders.keys()].sort()
  const canonicalHeaders = sortedNames.map((k) => `${k}:${lowerHeaders.get(k)}\n`).join('')
  const signedHeaders = sortedNames.join(';')

  const canonicalRequest = [
    method.toUpperCase(),
    path,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const url = `https://${host}${path}${canonicalQuery ? `?${canonicalQuery}` : ''}`

  const finalHeaders = Object.fromEntries(lowerHeaders)
  delete finalHeaders.host
  finalHeaders.authorization = authorization
  return { url, headers: finalHeaders }
}

class R2Client {
  constructor({ accountId, bucket, accessKeyId, secretAccessKey }) {
    this.host = `${accountId}.r2.cloudflarestorage.com`
    this.bucket = bucket
    this.accessKeyId = accessKeyId
    this.secretAccessKey = secretAccessKey
  }

  async request({ method, key = '', query = {}, headers = {}, body = '' }) {
    const path = key ? `/${this.bucket}/${encodeObjectKey(key)}` : `/${this.bucket}`
    const payload = typeof body === 'string' ? Buffer.from(body) : body
    const payloadHash = sha256Hex(payload)
    const signed = signS3Request({
      method,
      host: this.host,
      path,
      query,
      headers,
      payloadHash,
      accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey,
    })
    return fetch(signed.url, {
      method,
      headers: signed.headers,
      body: method === 'GET' || method === 'HEAD' || method === 'DELETE' ? undefined : payload,
    })
  }

  async getJson(key) {
    const res = await this.request({ method: 'GET', key })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`R2 GET ${key} failed: ${res.status} ${await res.text()}`)
    return res.json()
  }

  async headObject(key) {
    const res = await this.request({ method: 'HEAD', key })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`R2 HEAD ${key} failed: ${res.status}`)
    return {
      size: Number(res.headers.get('content-length') ?? 0),
      etag: res.headers.get('etag') ?? '',
    }
  }

  async putBuffer(key, buffer, contentType) {
    const res = await this.request({
      method: 'PUT',
      key,
      headers: {
        'content-type': contentType,
        'content-length': String(buffer.length),
      },
      body: buffer,
    })
    if (!res.ok) throw new Error(`R2 PUT ${key} failed: ${res.status} ${await res.text()}`)
  }

  async uploadFile(key, filePath, contentType) {
    const { size } = await stat(filePath)
    if (size <= PART_SIZE) {
      const fh = await open(filePath, 'r')
      try {
        const buf = Buffer.allocUnsafe(size)
        let readTotal = 0
        while (readTotal < size) {
          const { bytesRead } = await fh.read(buf, readTotal, size - readTotal, readTotal)
          if (bytesRead === 0) throw new Error(`Unexpected EOF reading ${filePath}`)
          readTotal += bytesRead
        }
        await this.putBuffer(key, buf, contentType)
      } finally {
        await fh.close()
      }
      return
    }

    const initRes = await this.request({
      method: 'POST',
      key,
      query: { uploads: '' },
      headers: { 'content-type': contentType },
    })
    if (!initRes.ok) {
      throw new Error(`R2 CreateMultipartUpload ${key} failed: ${initRes.status} ${await initRes.text()}`)
    }
    const initXml = await initRes.text()
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(initXml)?.[1]
    if (!uploadId) throw new Error(`R2 CreateMultipartUpload missing UploadId: ${initXml}`)

    const parts = []
    const fh = await open(filePath, 'r')
    try {
      const totalParts = Math.ceil(size / PART_SIZE)
      for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
        const offset = (partNumber - 1) * PART_SIZE
        const length = Math.min(PART_SIZE, size - offset)
        const chunk = Buffer.allocUnsafe(length)
        let readTotal = 0
        while (readTotal < length) {
          const { bytesRead } = await fh.read(chunk, readTotal, length - readTotal, offset + readTotal)
          if (bytesRead === 0) throw new Error(`Unexpected EOF reading ${filePath}`)
          readTotal += bytesRead
        }

        let etag = null
        for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
          const partRes = await this.request({
            method: 'PUT',
            key,
            query: { partNumber: String(partNumber), uploadId },
            headers: { 'content-length': String(length) },
            body: chunk,
          })
          if (partRes.ok) {
            etag = partRes.headers.get('etag')
            break
          }
          const errText = await partRes.text()
          if (attempt === MAX_PART_RETRIES) {
            throw new Error(`R2 UploadPart ${key}#${partNumber} failed: ${partRes.status} ${errText}`)
          }
          await new Promise((r) => setTimeout(r, 1000 * attempt))
        }
        if (!etag) throw new Error(`R2 UploadPart ${key}#${partNumber} missing ETag`)
        parts.push({ partNumber, etag })
        console.log(
          `  uploaded part ${partNumber}/${totalParts} (${Math.round((offset + length) / 1024 / 1024)}/${Math.round(size / 1024 / 1024)} MB)`,
        )
      }

      const completeXml =
        '<CompleteMultipartUpload>' +
        parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('') +
        '</CompleteMultipartUpload>'
      const completeRes = await this.request({
        method: 'POST',
        key,
        query: { uploadId },
        headers: { 'content-type': 'application/xml' },
        body: completeXml,
      })
      if (!completeRes.ok) {
        throw new Error(`R2 CompleteMultipartUpload ${key} failed: ${completeRes.status} ${await completeRes.text()}`)
      }
    } catch (err) {
      await this.request({ method: 'DELETE', key, query: { uploadId } }).catch(() => {})
      throw err
    } finally {
      await fh.close()
    }
  }

  async listKeys(prefix) {
    const keys = []
    let continuationToken = null
    for (;;) {
      const query = { 'list-type': '2', prefix }
      if (continuationToken) query['continuation-token'] = continuationToken
      const res = await this.request({ method: 'GET', query })
      if (!res.ok) throw new Error(`R2 ListObjectsV2 failed: ${res.status} ${await res.text()}`)
      const xml = await res.text()
      for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
        keys.push(decodeXmlEntities(match[1]))
      }
      const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1]
      if (!next) break
      continuationToken = decodeXmlEntities(next)
    }
    return keys
  }

  async deleteObject(key) {
    const res = await this.request({ method: 'DELETE', key })
    if (!res.ok && res.status !== 404) {
      throw new Error(`R2 DELETE ${key} failed: ${res.status} ${await res.text()}`)
    }
  }
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

async function fetchGithubReleases() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'ieumoffice-site-mirror' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=30`, { headers })
  if (!res.ok) throw new Error(`GitHub releases API failed: ${res.status}`)
  return res.json()
}

function assertGithubAssetUrl(url) {
  if (!url.startsWith(`https://github.com/${REPO}/releases/download/`)) {
    throw new Error(`Unexpected GitHub asset URL: ${url}`)
  }
}

async function downloadAndHash(url, destPath, expectedSize) {
  assertGithubAssetUrl(url)
  const headers = { 'User-Agent': 'ieumoffice-site-mirror' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const res = await fetch(url, { headers, redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`)

  const hash = createHash('sha256')
  let received = 0
  const nodeStream = Readable.fromWeb(res.body)
  nodeStream.on('data', (chunk) => {
    hash.update(chunk)
    received += chunk.length
  })
  await pipeline(nodeStream, createWriteStream(destPath))

  if (received !== expectedSize) {
    throw new Error(`Size mismatch for ${destPath}: expected ${expectedSize}, got ${received}`)
  }
  return hash.digest('hex')
}

async function downloadBuffer(url, expectedSize) {
  assertGithubAssetUrl(url)
  const headers = { 'User-Agent': 'ieumoffice-site-mirror' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const res = await fetch(url, { headers, redirect: 'follow' })
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length !== expectedSize) {
    throw new Error(`Size mismatch for ${url}: expected ${expectedSize}, got ${buf.length}`)
  }
  return buf
}

function collectNames(manifest) {
  const names = []
  for (const group of [manifest?.files, manifest?.updateFiles, manifest?.manifests]) {
    for (const entry of Object.values(group ?? {})) {
      if (entry?.name) names.push(entry.name)
    }
  }
  return [...new Set(names)]
}

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const releases = await fetchGithubReleases()
  const selected = selectReleaseFiles(releases)

  console.log(`Latest stable release: ${selected.tag}`)
  for (const [slot, info] of Object.entries(selected.files)) {
    console.log(`  ${slot.padEnd(14)} ${info.name} (${Math.round(info.size / 1024 / 1024)} MB, ${info.tag})`)
  }
  for (const [slot, info] of Object.entries(selected.updateFiles)) {
    console.log(`  ${slot.padEnd(14)} ${info.name} (${Math.round(info.size / 1024 / 1024)} MB, ${info.tag})`)
  }
  for (const [slot, info] of Object.entries(selected.manifests)) {
    console.log(`  ${slot.padEnd(14)} ${info.name} (${info.size} B, ${info.tag})`)
  }

  if (dryRun) {
    console.log('Dry run complete; no R2 calls made.')
    return
  }

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const accessKeyId = process.env.R2_ACCESS_KEY_ID
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY
  const bucket = process.env.R2_BUCKET || DEFAULT_BUCKET
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error('Missing CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, or R2_SECRET_ACCESS_KEY')
  }

  const r2 = new R2Client({ accountId, bucket, accessKeyId, secretAccessKey })
  const existingManifest = await r2.getJson('releases.json')
  const existingByName = new Map()
  for (const group of [existingManifest?.files, existingManifest?.updateFiles]) {
    for (const entry of Object.values(group ?? {})) {
      if (entry?.name) existingByName.set(entry.name, entry)
    }
  }

  // 1. Upload all versioned binaries and blockmaps BEFORE publishing manifests
  const workDir = await mkdtemp(join(tmpdir(), 'ieum-mirror-'))
  let uploadedCount = 0
  try {
    const versionedEntries = [
      ...Object.values(selected.files),
      ...Object.values(selected.updateFiles),
    ]
    for (const info of versionedEntries) {
      const key = `files/${info.name}`
      const head = await r2.headObject(key)
      const prev = existingByName.get(info.name)
      if (head && head.size === info.size && prev?.sha256) {
        info.sha256 = prev.sha256
        console.log(`Skipping ${info.name} (already in R2)`)
        continue
      }

      console.log(`Downloading ${info.name} (${Math.round(info.size / 1024 / 1024)} MB)...`)
      const localPath = join(workDir, info.name)
      info.sha256 = await downloadAndHash(info.githubUrl, localPath, info.size)
      console.log(`Uploading ${key} to R2 (sha256=${info.sha256.slice(0, 12)}...)...`)
      await r2.uploadFile(key, localPath, 'application/octet-stream')
      await rm(localPath, { force: true })
      uploadedCount++
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }

  // 2. Upload mutable electron-updater manifests (latest*.yml) once every binary is present
  for (const [slot, info] of Object.entries(selected.manifests)) {
    const key = `files/${info.name}`
    const buf = await downloadBuffer(info.githubUrl, info.size)
    info.sha256 = sha256Hex(buf)
    const prev = existingManifest?.manifests?.[slot]
    const head = await r2.headObject(key)
    if (head && prev?.sha256 === info.sha256 && prev?.tag === info.tag) {
      console.log(`Skipping ${info.name} (unchanged)`)
      continue
    }
    console.log(`Uploading ${key} (${info.tag}, sha256=${info.sha256.slice(0, 12)}...)...`)
    await r2.putBuffer(key, buf, 'text/yaml; charset=utf-8')
    uploadedCount++
  }

  const previousNames = collectNames(existingManifest)
  const currentNames = new Set(collectNames(selected))

  const manifestChanged =
    uploadedCount > 0 ||
    existingManifest?.tag !== selected.tag ||
    JSON.stringify(existingManifest?.files ?? {}) !== JSON.stringify(selected.files) ||
    JSON.stringify(existingManifest?.updateFiles ?? {}) !== JSON.stringify(selected.updateFiles) ||
    JSON.stringify(existingManifest?.manifests ?? {}) !== JSON.stringify(selected.manifests)

  if (manifestChanged) {
    const manifest = {
      version: selected.version,
      tag: selected.tag,
      syncedAt: new Date().toISOString(),
      files: selected.files,
      updateFiles: selected.updateFiles,
      manifests: selected.manifests,
    }
    await r2.putBuffer('releases.json', Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json; charset=utf-8')
    console.log(`Updated releases.json (${selected.tag})`)
  } else {
    console.log('releases.json already up to date')
  }

  // Keep current + immediate previous generation so in-flight downloads never 404.
  const keepKeys = new Set([
    ...[...currentNames].map((n) => `files/${n}`),
    ...previousNames.map((n) => `files/${n}`),
  ])
  const allFileKeys = await r2.listKeys('files/')
  for (const key of allFileKeys) {
    if (keepKeys.has(key)) continue
    console.log(`Pruning old object ${key}`)
    await r2.deleteObject(key)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
