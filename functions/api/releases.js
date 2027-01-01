// GET /api/releases — serves the mirrored release manifest stored in R2
// (releases.json) so visitors on networks that block GitHub can resolve and
// download installers directly from ieumoffice.com.

export async function onRequestGet({ request, env, waitUntil }) {
  const bucket = env?.DOWNLOADS
  if (!bucket) {
    return Response.json(
      { error: 'mirror_unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const cache = caches?.default
  const cacheKey = new Request(new URL('/api/releases', request.url).toString(), { method: 'GET' })
  if (cache) {
    const cached = await cache.match(cacheKey)
    if (cached) return cached
  }

  const object = await bucket.get('releases.json')
  if (!object) {
    return Response.json(
      { error: 'not_found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const body = await object.text()
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=86400, stale-if-error=86400',
    'CDN-Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400, stale-if-error=86400',
    'X-Content-Type-Options': 'nosniff',
  })
  if (object.httpEtag) headers.set('ETag', object.httpEtag)

  const response = new Response(body, { status: 200, headers })
  if (cache) waitUntil(cache.put(cacheKey, response.clone()))
  return response
}
