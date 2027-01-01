// GET & HEAD /download/:file — streams mirrored installers directly from R2
// on the same origin (ieumoffice.com), with byte-range resume and ETag support.

import { isAllowedDownloadFile, parseByteRange } from '../../lib/downloads.js'

function fileFromParams(params) {
  const raw = params?.file
  if (typeof raw !== 'string') return null
  try {
    const decoded = decodeURIComponent(raw)
    return isAllowedDownloadFile(decoded) ? decoded : null
  } catch {
    return null
  }
}

function commonHeaders(file, head) {
  const headers = new Headers({
    'Content-Type': head.httpMetadata?.contentType || 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${file}"`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'CDN-Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  })
  if (head.httpEtag) headers.set('ETag', head.httpEtag)
  if (head.uploaded) headers.set('Last-Modified', head.uploaded.toUTCString())
  return headers
}

export async function onRequestHead({ params, env }) {
  const bucket = env?.DOWNLOADS
  if (!bucket) return new Response('Mirror unavailable', { status: 503 })

  const file = fileFromParams(params)
  if (!file) return new Response('Not found', { status: 404 })

  const head = await bucket.head(`files/${file}`)
  if (!head) return new Response('Not found', { status: 404 })

  const headers = commonHeaders(file, head)
  headers.set('Content-Length', String(head.size))
  return new Response(null, { status: 200, headers })
}

export async function onRequestGet({ request, params, env }) {
  const bucket = env?.DOWNLOADS
  if (!bucket) return new Response('Mirror unavailable', { status: 503 })

  const file = fileFromParams(params)
  if (!file) return new Response('Not found', { status: 404 })

  const key = `files/${file}`
  const rangeHeader = request.headers.get('range')

  if (rangeHeader) {
    const head = await bucket.head(key)
    if (!head) return new Response('Not found', { status: 404 })

    const parsed = parseByteRange(rangeHeader, head.size)
    if (parsed?.invalid) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: {
          'Content-Range': `bytes */${head.size}`,
          'Accept-Ranges': 'bytes',
        },
      })
    }

    if (parsed) {
      const object = await bucket.get(key, { range: parsed.r2Range })
      if (!object || !object.body) return new Response('Not found', { status: 404 })
      const headers = commonHeaders(file, object)
      headers.set('Content-Length', String(parsed.length))
      headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${head.size}`)
      return new Response(object.body, { status: 206, headers })
    }
  }

  const object = await bucket.get(key, { onlyIf: request.headers })
  if (!object) return new Response('Not found', { status: 404 })

  const headers = commonHeaders(file, object)
  if (!object.body) {
    return new Response(null, { status: 304, headers })
  }

  headers.set('Content-Length', String(object.size))
  return new Response(object.body, { status: 200, headers })
}
