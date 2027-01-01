import test from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedDownloadFile, parseByteRange } from '../lib/downloads.js'
import { buildCanonicalQuery, selectReleaseFiles, signS3Request } from './mirror-releases.mjs'

test('isAllowedDownloadFile accepts expected installer names and rejects traversal', () => {
  assert.equal(isAllowedDownloadFile('IeumOffice-Setup-0.14.5.exe'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-arm64.dmg'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-x64.dmg'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5.AppImage'), true)
  assert.equal(isAllowedDownloadFile('ieumoffice_0.14.5_amd64.deb'), true)
  assert.equal(isAllowedDownloadFile('ieumoffice-0.14.5.x86_64.rpm'), true)

  assert.equal(isAllowedDownloadFile('../releases.json'), false)
  assert.equal(isAllowedDownloadFile('files/IeumOffice-Setup-0.14.5.exe'), false)
  assert.equal(isAllowedDownloadFile('IeumOffice-Setup-0.14.5.exe.blockmap'), false)
  assert.equal(isAllowedDownloadFile('latest.yml'), false)
  assert.equal(isAllowedDownloadFile(''), false)
})

test('parseByteRange handles standard, open-ended, suffix, and invalid ranges', () => {
  assert.deepEqual(parseByteRange('bytes=0-99', 1000), {
    start: 0,
    end: 99,
    length: 100,
    r2Range: { offset: 0, length: 100 },
  })
  assert.deepEqual(parseByteRange('bytes=500-', 1000), {
    start: 500,
    end: 999,
    length: 500,
    r2Range: { offset: 500, length: 500 },
  })
  assert.deepEqual(parseByteRange('bytes=-100', 1000), {
    start: 900,
    end: 999,
    length: 100,
    r2Range: { offset: 900, length: 100 },
  })
  assert.deepEqual(parseByteRange('bytes=900-5000', 1000), {
    start: 900,
    end: 999,
    length: 100,
    r2Range: { offset: 900, length: 100 },
  })
  assert.deepEqual(parseByteRange('bytes=1000-1001', 1000), { invalid: true })
  assert.deepEqual(parseByteRange('bytes=500-400', 1000), { invalid: true })
  assert.equal(parseByteRange('bytes=0-10, 20-30', 1000), null)
  assert.equal(parseByteRange(null, 1000), null)
})

test('selectReleaseFiles picks newest stable release per platform and skips drafts/prereleases', () => {
  const base = 'https://github.com/pblsketch/ieumoffice/releases/download'
  const releases = [
    {
      tag_name: 'v0.15.0-beta.1',
      draft: false,
      prerelease: true,
      assets: [{ name: 'IeumOffice-Setup-0.15.0-beta.1.exe', size: 100, browser_download_url: `${base}/v0.15.0-beta.1/IeumOffice-Setup-0.15.0-beta.1.exe` }],
    },
    {
      tag_name: 'v0.14.5',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'IeumOffice-Setup-0.14.5-arm64.exe', size: 200, browser_download_url: `${base}/v0.14.5/IeumOffice-Setup-0.14.5-arm64.exe` },
        { name: 'IeumOffice-Setup-0.14.5.exe', size: 328000000, browser_download_url: `${base}/v0.14.5/IeumOffice-Setup-0.14.5.exe` },
        { name: 'IeumOffice-0.14.5.AppImage', size: 394000000, browser_download_url: `${base}/v0.14.5/IeumOffice-0.14.5.AppImage` },
      ],
    },
    {
      tag_name: 'v0.14.4',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'IeumOffice-0.14.4-arm64.dmg', size: 421000000, browser_download_url: `${base}/v0.14.4/IeumOffice-0.14.4-arm64.dmg` },
      ],
    },
  ]

  const picked = selectReleaseFiles(releases)
  assert.equal(picked.tag, 'v0.14.5')
  assert.equal(picked.files.win.name, 'IeumOffice-Setup-0.14.5.exe')
  assert.equal(picked.files.win.url, '/download/IeumOffice-Setup-0.14.5.exe')
  assert.equal(picked.files.macArm.name, 'IeumOffice-0.14.4-arm64.dmg')
  assert.equal(picked.files.macArm.version, '0.14.4')
  assert.equal(picked.files.linuxAppImage.name, 'IeumOffice-0.14.5.AppImage')
  assert.equal(picked.files.macIntel, undefined)
})

test('signS3Request produces well-formed SigV4 authorization and sorted query', () => {
  assert.equal(buildCanonicalQuery({ uploadId: 'abc', partNumber: '2' }), 'partNumber=2&uploadId=abc')
  const signed = signS3Request({
    method: 'PUT',
    host: 'acct.r2.cloudflarestorage.com',
    path: '/ieumoffice-downloads/files/IeumOffice-Setup-0.14.5.exe',
    query: { uploadId: 'id-1', partNumber: '1' },
    headers: { 'content-type': 'application/octet-stream' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    accessKeyId: 'AKID',
    secretAccessKey: 'SECRET',
    now: new Date('2027-01-01T00:00:00.000Z'),
  })
  assert.equal(
    signed.url,
    'https://acct.r2.cloudflarestorage.com/ieumoffice-downloads/files/IeumOffice-Setup-0.14.5.exe?partNumber=1&uploadId=id-1',
  )
  assert.match(
    signed.headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKID\/20270101\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
  )
})
