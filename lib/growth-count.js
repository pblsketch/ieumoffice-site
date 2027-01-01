// Download counts from a GitHub releases list. Shared by the page (src/main.js)
// and the site's own numbers endpoint (api/stats.js, functions/api/stats.js) so
// both count the same way.

export function countDownloads(releases) {
  const numbers = { totalDownloads: 0, windowsInstalls: 0, macosInstalls: 0, linuxInstalls: 0 }
  for (const release of releases) {
    for (const asset of release.assets ?? []) {
      if (!/\.(exe|dmg|zip|AppImage|deb|rpm)$/i.test(asset.name)) continue
      numbers.totalDownloads += asset.download_count
      if (asset.name.endsWith('.exe')) numbers.windowsInstalls += asset.download_count
      else if (/\.(AppImage|deb|rpm)$/i.test(asset.name)) numbers.linuxInstalls += asset.download_count
      else numbers.macosInstalls += asset.download_count
    }
  }
  return numbers
}

function nonNegativeInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

/** Combine live GitHub PC counts with store-reported totals from growth-latest.json
 *  and live R2 mirror counts (when supplied by D1, else snapshot mirror totals). */
export function mergeStoreDownloads(pcNumbers, snapshot, mirrorNumbers = null) {
  const msStoreInstalls = nonNegativeInt(snapshot?.msStoreInstalls)
  const iosInstalls = nonNegativeInt(snapshot?.iosInstalls)
  const androidInstalls = nonNegativeInt(snapshot?.androidInstalls)
  const mirrorWindowsInstalls = nonNegativeInt(
    mirrorNumbers ? mirrorNumbers.windows : snapshot?.mirrorWindowsInstalls,
  )
  const mirrorMacosInstalls = nonNegativeInt(
    mirrorNumbers ? mirrorNumbers.macos : snapshot?.mirrorMacosInstalls,
  )
  const mirrorLinuxInstalls = nonNegativeInt(
    mirrorNumbers ? mirrorNumbers.linux : snapshot?.mirrorLinuxInstalls,
  )
  const mirrorInstalls = mirrorWindowsInstalls + mirrorMacosInstalls + mirrorLinuxInstalls
  return {
    ...pcNumbers,
    windowsInstalls: nonNegativeInt(pcNumbers?.windowsInstalls) + msStoreInstalls + mirrorWindowsInstalls,
    macosInstalls: nonNegativeInt(pcNumbers?.macosInstalls) + mirrorMacosInstalls,
    linuxInstalls: nonNegativeInt(pcNumbers?.linuxInstalls) + mirrorLinuxInstalls,
    msStoreInstalls,
    mirrorWindowsInstalls,
    mirrorMacosInstalls,
    mirrorLinuxInstalls,
    mirrorInstalls,
    iosInstalls,
    androidInstalls,
    totalDownloads:
      nonNegativeInt(pcNumbers?.totalDownloads) +
      msStoreInstalls +
      mirrorInstalls +
      iosInstalls +
      androidInstalls,
  }
}

/** Fold any newer live D1 mirror counts into a snapshot fallback without double-counting
 *  counts that the hourly growth snapshot already included. */
export function mergeMirrorIntoSnapshot(snapshot, mirrorNumbers) {
  if (!snapshot || !mirrorNumbers) return snapshot
  const addWin = Math.max(
    0,
    nonNegativeInt(mirrorNumbers.windows) - nonNegativeInt(snapshot.mirrorWindowsInstalls),
  )
  const addMac = Math.max(
    0,
    nonNegativeInt(mirrorNumbers.macos) - nonNegativeInt(snapshot.mirrorMacosInstalls),
  )
  const addLinux = Math.max(
    0,
    nonNegativeInt(mirrorNumbers.linux) - nonNegativeInt(snapshot.mirrorLinuxInstalls),
  )
  const addTotal = addWin + addMac + addLinux
  if (addTotal === 0) return snapshot
  return {
    ...snapshot,
    windowsInstalls: nonNegativeInt(snapshot.windowsInstalls) + addWin,
    macosInstalls: nonNegativeInt(snapshot.macosInstalls) + addMac,
    linuxInstalls: nonNegativeInt(snapshot.linuxInstalls) + addLinux,
    mirrorWindowsInstalls: nonNegativeInt(snapshot.mirrorWindowsInstalls) + addWin,
    mirrorMacosInstalls: nonNegativeInt(snapshot.mirrorMacosInstalls) + addMac,
    mirrorLinuxInstalls: nonNegativeInt(snapshot.mirrorLinuxInstalls) + addLinux,
    mirrorInstalls: nonNegativeInt(snapshot.mirrorInstalls) + addTotal,
    totalDownloads: nonNegativeInt(snapshot.totalDownloads) + addTotal,
  }
}

export const mergeMobileDownloads = mergeStoreDownloads
