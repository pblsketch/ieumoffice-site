// Shared validation and Range parsing for the R2-backed /download/:file endpoint.

export const ALLOWED_DOWNLOAD_FILE =
  /^(?:IeumOffice-Setup-[0-9A-Za-z._-]+\.exe|IeumOffice-[0-9A-Za-z._-]+\.(?:dmg|AppImage)|ieumoffice[_-][0-9A-Za-z._-]+\.(?:deb|rpm))$/

export function isAllowedDownloadFile(name) {
  return typeof name === 'string' && !name.includes('..') && ALLOWED_DOWNLOAD_FILE.test(name)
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
