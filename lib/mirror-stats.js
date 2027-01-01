// Shared D1 queries for R2 mirror download counts (no PII — aggregate counts only).

export async function readMirrorStats(db) {
  if (!db) return null
  const { results } = await db
    .prepare('SELECT platform, SUM(count) AS total FROM download_counts GROUP BY platform')
    .all()
  const stats = { windows: 0, macos: 0, linux: 0, total: 0, updateChecks: 0 }
  for (const row of results ?? []) {
    const n = Number(row.total) || 0
    if (row.platform === 'windows') stats.windows = n
    else if (row.platform === 'macos') stats.macos = n
    else if (row.platform === 'linux') stats.linux = n
    else if (row.platform === 'update_check') stats.updateChecks = n
  }
  stats.total = stats.windows + stats.macos + stats.linux
  return stats
}

export async function incrementMirrorCount(db, platform, asset) {
  if (!db || !platform || !asset) return
  await db
    .prepare(
      `INSERT INTO download_counts (platform, asset, count, updated_at)
       VALUES (?1, ?2, 1, datetime('now'))
       ON CONFLICT(platform, asset)
       DO UPDATE SET count = count + 1, updated_at = datetime('now')`,
    )
    .bind(platform, asset)
    .run()
}
