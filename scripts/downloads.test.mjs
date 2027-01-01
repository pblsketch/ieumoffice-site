import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyDownloadPlatform,
  isAllowedDownloadFile,
  isUpdateManifest,
  parseByteRange,
  shouldCountDownload,
} from '../lib/downloads.js'
import { mergeMirrorIntoSnapshot, mergeStoreDownloads } from '../lib/growth-count.js'
import { buildCanonicalQuery, selectReleaseFiles, signS3Request } from './mirror-releases.mjs'

test('isAllowedDownloadFile accepts installers, blockmaps, Mac zips, and update manifests only', () => {
  assert.equal(isAllowedDownloadFile('IeumOffice-Setup-0.14.5.exe'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-Setup-0.14.5.exe.blockmap'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-arm64.dmg'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-x64.dmg'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-arm64-mac.zip'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5-mac.zip'), true)
  assert.equal(isAllowedDownloadFile('IeumOffice-0.14.5.AppImage'), true)
  assert.equal(isAllowedDownloadFile('ieumoffice_0.14.5_amd64.deb'), true)
  assert.equal(isAllowedDownloadFile('ieumoffice-0.14.5.x86_64.rpm'), true)
  assert.equal(isAllowedDownloadFile('latest.yml'), true)
  assert.equal(isAllowedDownloadFile('latest-mac.yml'), true)
  assert.equal(isAllowedDownloadFile('latest-linux.yml'), true)

  assert.equal(isAllowedDownloadFile('../releases.json'), false)
  assert.equal(isAllowedDownloadFile('files/IeumOffice-Setup-0.14.5.exe'), false)
  assert.equal(isAllowedDownloadFile('beta.yml'), false)
  assert.equal(isAllowedDownloadFile(''), false)
})

test('classifyDownloadPlatform and shouldCountDownload ignore blockmaps, probes, and mid-file resumes', () => {
  assert.equal(isUpdateManifest('latest.yml'), true)
  assert.equal(isUpdateManifest('IeumOffice-Setup-0.14.5.exe'), false)

  assert.equal(classifyDownloadPlatform('IeumOffice-Setup-0.14.5.exe'), 'windows')
  assert.equal(classifyDownloadPlatform('IeumOffice-0.14.5-arm64-mac.zip'), 'macos')
  assert.equal(classifyDownloadPlatform('IeumOffice-0.14.5.AppImage'), 'linux')
  assert.equal(classifyDownloadPlatform('latest.yml'), 'update_check')
  assert.equal(classifyDownloadPlatform('IeumOffice-Setup-0.14.5.exe.blockmap'), null)

  assert.equal(shouldCountDownload('IeumOffice-Setup-0.14.5.exe', null), true)
  assert.equal(shouldCountDownload('IeumOffice-Setup-0.14.5.exe', { start: 0, length: 1024 * 1024 }), true)
  assert.equal(shouldCountDownload('IeumOffice-Setup-0.14.5.exe', { start: 0, length: 2 }), false)
  assert.equal(shouldCountDownload('IeumOffice-Setup-0.14.5.exe', { start: 1048576, length: 1048576 }), false)
  assert.equal(shouldCountDownload('IeumOffice-Setup-0.14.5.exe.blockmap', null), false)
  assert.equal(shouldCountDownload('latest.yml', null), true)
})

test('mergeStoreDownloads and mergeMirrorIntoSnapshot fold mirror counts without double counting', () => {
  const merged = mergeStoreDownloads(
    { totalDownloads: 100, windowsInstalls: 60, macosInstalls: 30, linuxInstalls: 10 },
    { msStoreInstalls: 20, iosInstalls: 5, androidInstalls: 3 },
    { windows: 15, macos: 4, linux: 1, total: 20, updateChecks: 50 },
  )
  assert.equal(merged.windowsInstalls, 95)
  assert.equal(merged.macosInstalls, 34)
  assert.equal(merged.linuxInstalls, 11)
  assert.equal(merged.mirrorInstalls, 20)
  assert.equal(merged.totalDownloads, 148)

  const snapMerged = mergeMirrorIntoSnapshot(
    {
      totalDownloads: 148,
      windowsInstalls: 95,
      macosInstalls: 34,
      linuxInstalls: 11,
      mirrorWindowsInstalls: 15,
      mirrorMacosInstalls: 4,
      mirrorLinuxInstalls: 1,
      mirrorInstalls: 20,
    },
    { windows: 18, macos: 4, linux: 2, total: 24 },
  )
  assert.equal(snapMerged.windowsInstalls, 98)
  assert.equal(snapMerged.linuxInstalls, 12)
  assert.equal(snapMerged.mirrorInstalls, 24)
  assert.equal(snapMerged.totalDownloads, 152)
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

test('selectReleaseFiles picks newest stable release per platform including update assets and manifests', () => {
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
        { name: 'IeumOffice-Setup-0.14.5.exe.blockmap', size: 320000, browser_download_url: `${base}/v0.14.5/IeumOffice-Setup-0.14.5.exe.blockmap` },
        { name: 'IeumOffice-0.14.5.AppImage', size: 394000000, browser_download_url: `${base}/v0.14.5/IeumOffice-0.14.5.AppImage` },
        { name: 'latest.yml', size: 352, browser_download_url: `${base}/v0.14.5/latest.yml` },
        { name: 'latest-linux.yml', size: 533, browser_download_url: `${base}/v0.14.5/latest-linux.yml` },
      ],
    },
    {
      tag_name: 'v0.14.4',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'IeumOffice-0.14.4-arm64.dmg', size: 421000000, browser_download_url: `${base}/v0.14.4/IeumOffice-0.14.4-arm64.dmg` },
        { name: 'IeumOffice-0.14.4-arm64-mac.zip', size: 419000000, browser_download_url: `${base}/v0.14.4/IeumOffice-0.14.4-arm64-mac.zip` },
        { name: 'latest-mac.yml', size: 824, browser_download_url: `${base}/v0.14.4/latest-mac.yml` },
      ],
    },
  ]

  const picked = selectReleaseFiles(releases)
  assert.equal(picked.tag, 'v0.14.5')
  assert.equal(picked.files.win.name, 'IeumOffice-Setup-0.14.5.exe')
  assert.equal(picked.files.macArm.name, 'IeumOffice-0.14.4-arm64.dmg')
  assert.equal(picked.updateFiles.winBlockmap.name, 'IeumOffice-Setup-0.14.5.exe.blockmap')
  assert.equal(picked.updateFiles.macArmZip.name, 'IeumOffice-0.14.4-arm64-mac.zip')
  assert.equal(picked.manifests.winManifest.name, 'latest.yml')
  assert.equal(picked.manifests.macManifest.name, 'latest-mac.yml')
  assert.equal(picked.manifests.linuxManifest.name, 'latest-linux.yml')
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
