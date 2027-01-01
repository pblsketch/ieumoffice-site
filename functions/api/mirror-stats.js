// GET /api/mirror-stats — aggregate download counts served directly by the
// ieumoffice.com R2 mirror, read by /api/stats and openoffice's hourly growth tracker.

import { readMirrorStats } from '../../lib/mirror-stats.js'

export async function onRequestGet({ env }) {
  if (!env?.STATS_DB) {
    return Response.json(
      { windows: 0, macos: 0, linux: 0, total: 0, updateChecks: 0 },
      { status: 200, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  try {
    const stats = await readMirrorStats(env.STATS_DB)
    return Response.json(stats, {
      headers: {
        'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=300',
        'CDN-Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return Response.json(
      { error: 'unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
