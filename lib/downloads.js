// Shared validation, Range parsing, and stats classification for the
// R2-backed /download/:file endpoint.

export const UPDATE_MANIFEST_FILES = new Set(['latest.yml', 'latest-mac.yml', 'latest-linux.yml'])

export const ALLOWED_DOWNLOAD_FILE =
  /^(?:latest(?:-(?:mac|linux))?\.yml|IeumOffice-Setup-[0-9A-Za-z._-]+\.exe(?:\.blockmap)?|IeumOffice-[0-9A-Za-z._-]+\.(?:dmg|zip|AppImage)|ieumoffice[_-][0-9A-Za-z._-]+\.(?:deb|rpm))$/

export function isUpdateManifest(name) {
  return typeof name === 'string' && UPDATE_MANIFEST_FILES.has(name)
}

export function isAllowedDownloadFile(name) {
  return typeof name === 'string' && !name.includes('..') && ALLOWED_DOWNLOAD_FILE.test(name)
}

/**
 * Classify a mirrored file into a stats bucket matching tools/growth-log.mjs:
 * installer binaries -> 'windows' | 'macos' | 'linux'
 * auto-update manifests (*.yml) -> 'update_check'
 * blockmaps -> null (not counted)
 */
export function classifyDownloadPlatform(name) {
  if (typeof name !== 'string') return null
  if (isUpdateManifest(name)) return 'update_check'
  if (/\.blockmap$/i.test(name)) return null
  if (/\.exe$/i.test(name)) return 'windows'
  if (/\.(?:dmg|zip)$/i.test(name)) return 'macos'
  if (/\.(?:AppImage|deb|rpm)$/i.test(name)) return 'linux'
  return null
}

/** Minimum byte length for a Range request starting at byte 0 to count as a
 *  real installer download (filters out tiny health probes like `bytes=0-1`). */
const MIN_RANGE0_COUNT_BYTES = 65536

export function shouldCountDownload(name, parsedRange) {
  const platform = classifyDownloadPlatform(name)
  if (!platform) return false
  if (platform === 'update_check') return true
  if (!parsedRange) return true
  return parsedRange.start === 0 && parsedRange.length >= MIN_RANGE0_COUNT_BYTES
}

/**
 * Parse a single HTTP byte Range header into R2's get() range option.
 * Returns null if the header is absent or not a single valid byte range.
 */
export function parseByteRange(header, totalSize) {
  if (!header || !Number.isFinite(totalSize) || totalSize <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return null

  let start
  let end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, totalSize - suffix)
    end = totalSize - 1
  } else {
    start = Number(rawStart)
    if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return { invalid: true }
    if (rawEnd === '') {
      end = totalSize - 1
    } else {
      end = Number(rawEnd)
      if (!Number.isSafeInteger(end) || end < start) return { invalid: true }
      end = Math.min(end, totalSize - 1)
    }
  }

  return {
    start,
    end,
    length: end - start + 1,
    r2Range: { offset: start, length: end - start + 1 },
  }
}
