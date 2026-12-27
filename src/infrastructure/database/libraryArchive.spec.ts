// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { LibraryBackup } from './LibraryBackup'
import {
  encodeLibraryArchive,
  decodeLibraryArchive,
  type LibrarySnapshot,
  validateLibrarySnapshot,
} from './libraryArchive'

const snapshot = (): LibrarySnapshot => ({
  version: 1,
  libraryVersion: 4,
  cacheVersion: 1,
  createdAt: '2026-09-07T00:00:00.000Z',
  build: { revision: null, dirty: null, source: 'unknown' },
  library: {
    videoCacheDto: [
      {
        id: 'a',
        title: '雪.mp4',
        duration: 60,
        tags: ['tag'],
        thumb: 'data:image/jpeg;base64,YQ==',
        thumbUrls: [],
      },
    ],
    VideoMetadata: [{ id: 'a', votes: 5 }],
    VideoIngestionFailures: [
      { id: 'b', failureCount: 2, lastFailureAt: '2026-09-07T00:00:00.000Z' },
    ],
    VideoPreviewFrames: [
      {
        videoId: 'a',
        frames: [
          {
            timestampSeconds: 6,
            width: 160,
            height: 90,
            blob: new Blob(['still'], { type: 'image/jpeg' }),
          },
        ],
      },
    ],
  },
  cache: [
    {
      key: JSON.stringify(['a', 'keyframes', 'v1']),
      duration: 60,
      lastUsed: 1,
      bytes: 4,
      product: {
        kind: 'keyframes',
        version: 'v1',
        items: [
          {
            timestampSeconds: 0,
            width: 160,
            height: 90,
            blob: new Blob(['seek'], { type: 'image/jpeg' }),
          },
        ],
      },
    },
  ],
})

it('round-trips every store and binary payload without original media', async () => {
  const archive = await encodeLibraryArchive(snapshot())
  const restored = await decodeLibraryArchive(archive)
  expect(restored.library.videoCacheDto).toEqual(
    snapshot().library.videoCacheDto,
  )
  expect(restored.library.VideoMetadata).toEqual([{ id: 'a', votes: 5 }])
  expect(restored.library.VideoIngestionFailures).toEqual(
    snapshot().library.VideoIngestionFailures,
  )
  expect(
    await (
      restored.library.VideoPreviewFrames[0] as { frames: { blob: Blob }[] }
    ).frames[0].blob.text(),
  ).toBe('still')
  expect(
    await (
      restored.cache[0] as { product: { items: { blob: Blob }[] } }
    ).product.items[0].blob.text(),
  ).toBe('seek')
})
it('rejects truncated and checksum-damaged archives', async () => {
  const archive = await encodeLibraryArchive(snapshot())
  await expect(
    decodeLibraryArchive(archive.slice(0, archive.size - 1)),
  ).rejects.toThrow()
  const bytes = new Uint8Array(await archive.arrayBuffer())
  bytes[bytes.length - 1] ^= 1
  await expect(decodeLibraryArchive(new Blob([bytes]))).rejects.toThrow(
    /checksum/i,
  )
})
it('rejects aggregate binary counts that the restore format cannot accept', async () => {
  const value = snapshot()
  const frame = {
    timestampSeconds: 0,
    width: 1,
    height: 1,
    blob: new Blob(['x'], { type: 'image/jpeg' }),
  }
  value.library.VideoPreviewFrames = [
    { videoId: 'a', frames: Array(100000).fill(frame) },
  ]
  // The extra cache Blob would exceed the shared decoder list bound.
  await expect(encodeLibraryArchive(value)).rejects.toThrow(/binary records/)
})
it('rejects newer schemas, duplicate keys, executable image URLs and original File payloads', async () => {
  const newer = snapshot()
  newer.libraryVersion = 5
  await expect(encodeLibraryArchive(newer)).rejects.toThrow(/schema/i)
  const duplicate = snapshot()
  duplicate.library.VideoMetadata.push({ id: 'a', votes: 2 })
  await expect(encodeLibraryArchive(duplicate)).rejects.toThrow(/duplicate/i)
  const unsafe = snapshot()
  ;(unsafe.library.videoCacheDto[0] as { thumb: string }).thumb =
    'javascript:alert(1)'
  await expect(encodeLibraryArchive(unsafe)).rejects.toThrow(/record/i)
  const original = snapshot()
  ;(
    original.cache[0] as { product: { items: { blob: Blob }[] } }
  ).product.items[0].blob = new File(['video'], 'original.mp4')
  await expect(encodeLibraryArchive(original)).rejects.toThrow(/record/i)
})

it('inspects every archived vote independently of partial clip coverage without opening a database', async () => {
  const value = snapshot()
  const video = value.library.videoCacheDto[0] as Record<string, unknown>
  value.library.videoCacheDto = Array.from({ length: 500 }, (_, i) => ({
    ...video,
    id: `private-id-${i}`,
    title: `private-video-${i}.mp4`,
  }))
  value.library.VideoMetadata = Array.from({ length: 498 }, (_, i) => ({
    id: `private-id-${i}`,
    votes: [5, -5, 0][i % 3],
  }))
  value.library.VideoMetadata.push(
    { id: 'orphan-positive', votes: 9 },
    { id: 'orphan-negative', votes: -9 },
  )
  value.library.VideoPreviewFrames = []
  value.cache = Array.from({ length: 20 }, (_, i) => ({
    key: JSON.stringify([`private-id-${i}`, 'motionClips', 'v1']),
    duration: 60,
    lastUsed: 1,
    bytes: 4,
    product: {
      kind: 'motionClips',
      version: 'v1',
      items: [
        {
          timestampSeconds: 0,
          durationSeconds: 1.5,
          width: 320,
          height: 180,
          blob: new Blob(['clip'], { type: 'video/mp4' }),
        },
      ],
    },
  }))
  const archive = await encodeLibraryArchive(value)
  const originalBytes = await archive.arrayBuffer()
  const connect = vi.fn(async () => {
    throw new Error(
      'Read-only archive inspection must not connect to a database',
    )
  })
  const summary = await new LibraryBackup(connect, connect).inspectArchive(
    archive,
  )
  expect(summary.votes).toEqual({
    positive: 167,
    negative: 167,
    zero: 166,
    nonzero: 334,
    missingMetadata: 2,
    orphanMetadata: 2,
  })
  expect(summary.counts).toMatchObject({
    videoCacheDto: 500,
    VideoMetadata: 500,
    previewProducts: 20,
  })
  expect(connect).not.toHaveBeenCalled()
  expect(await archive.arrayBuffer()).toEqual(originalBytes)
  expect((await decodeLibraryArchive(archive)).library.VideoMetadata).toEqual(
    value.library.VideoMetadata,
  )
  expect(JSON.stringify(summary)).not.toMatch(/private-|orphan-|base64|雪/)
})

it.each([[], [{ id: 'a', votes: 0 }]])(
  'distinguishes absent metadata from a saved zero without normalizing either',
  async (...metadata) => {
    const value = snapshot()
    value.library.VideoMetadata = metadata
    const archive = await encodeLibraryArchive(value)
    const connect = vi.fn(async () => {
      throw new Error('Unexpected database access')
    })
    const summary = await new LibraryBackup(connect, connect).inspectArchive(
      archive,
    )
    expect(summary.votes).toEqual({
      positive: 0,
      negative: 0,
      zero: metadata.length,
      nonzero: 0,
      missingMetadata: 1 - metadata.length,
      orphanMetadata: 0,
    })
    expect(connect).not.toHaveBeenCalled()
  },
)

it('rejects damaged vote inspection without database access or a partial summary', async () => {
  const archive = await encodeLibraryArchive(snapshot())
  const bytes = new Uint8Array(await archive.arrayBuffer())
  bytes[bytes.length - 1] ^= 1
  const connect = vi.fn(async () => {
    throw new Error('Unexpected database access')
  })
  await expect(
    new LibraryBackup(connect, connect).inspectArchive(new Blob([bytes])),
  ).rejects.toThrow(/checksum/i)
  expect(connect).not.toHaveBeenCalled()
})

it('keeps untrusted free-text identity fields out of copyable inspection evidence', async () => {
  const value = snapshot()
  value.build.source = 'private-folder/video.mp4'
  value.createdAt = '2026-09-07 (private-folder/video.mp4)'
  const archive = await encodeLibraryArchive(value)
  const connect = vi.fn(async () => {
    throw new Error('Unexpected database access')
  })
  const summary = await new LibraryBackup(connect, connect).inspectArchive(
    archive,
  )
  expect(summary.build.source).toBe('unknown')
  expect(summary.createdAt).toBe(new Date(value.createdAt).toISOString())
  expect(JSON.stringify(summary)).not.toContain('private-folder')
  expect(connect).not.toHaveBeenCalled()
})

it.each([257, 1024])(
  'accepts a %i MiB preview cache in a backup snapshot',
  (count) => {
    const value = snapshot()
    // Reuse one real MiB Blob: test aggregate accounting without allocating a GiB.
    const blob = new Blob([new Uint8Array(1024 * 1024)], { type: 'image/jpeg' })
    const base = value.cache[0] as {
      product: { items: Record<string, unknown>[] }
    }
    value.cache = Array.from({ length: count }, (_, i) => ({
      ...base,
      key: JSON.stringify([`cached-${i}`, 'keyframes', 'v1']),
      bytes: blob.size,
      product: { ...base.product, items: [{ ...base.product.items[0], blob }] },
    }))
    expect(() => validateLibrarySnapshot(value)).not.toThrow()
    value.cache.push({
      ...(value.cache[0] as object),
      key: JSON.stringify(['extra', 'keyframes', 'v1']),
    })
    if (count === 1024)
      expect(() => validateLibrarySnapshot(value)).toThrow(/supported capacity/)
  },
)

it.each([1024 * 1024 * 1024 + 1, 2 * 1024 * 1024 * 1024])(
  'allows archive size %i to reach format validation',
  async (size) => {
    const archive = new Blob([new Uint8Array(64)])
    // Only the size gate is under test; do not allocate or decode GiB payloads.
    vi.spyOn(archive, 'size', 'get').mockReturnValue(size)
    await expect(decodeLibraryArchive(archive)).rejects.toThrow(
      'Unsupported backup format',
    )
  },
)

it('rejects archives above two GiB before reading their payload', async () => {
  const archive = new Blob([new Uint8Array(64)])
  vi.spyOn(archive, 'size', 'get').mockReturnValue(2 * 1024 * 1024 * 1024 + 1)
  const read = vi.spyOn(archive, 'slice')
  await expect(decodeLibraryArchive(archive)).rejects.toThrow(
    'Invalid backup size',
  )
  expect(read).not.toHaveBeenCalled()
})

it('round-trips optional file metadata and ingestion dates while accepting legacy records', async () => {
  const data = snapshot()
  Object.assign(data.library.videoCacheDto[0] as object, {
    fileSizeBytes: 2048,
    fileType: 'video/mp4',
    fileLastModifiedAt: 0,
    videoWidth: 1920,
    videoHeight: 1080,
  })
  Object.assign(data.library.VideoMetadata[0] as object, {
    firstIngestedAt: 1700000000000,
  })
  const restored = await decodeLibraryArchive(await encodeLibraryArchive(data))
  expect(restored.library.videoCacheDto).toEqual(data.library.videoCacheDto)
  expect(restored.library.VideoMetadata).toEqual(data.library.VideoMetadata)
  expect(() => validateLibrarySnapshot(snapshot())).not.toThrow()
})

it.each([
  ['fileSizeBytes', -1],
  ['fileSizeBytes', 1.5],
  ['fileType', 42],
  ['fileLastModifiedAt', 'yesterday'],
  ['fileLastModifiedAt', 9e15],
  ['videoWidth', 0],
  ['videoHeight', Infinity],
  ['unexpectedField', 1],
])('rejects invalid optional video field %s = %s', (key, value) => {
  const data = snapshot()
  Object.assign(data.library.videoCacheDto[0] as object, { [key]: value })
  expect(() => validateLibrarySnapshot(data)).toThrow()
})

it.each([null, 'today', Infinity, 9e15])(
  'rejects invalid ingestion date %s',
  (firstIngestedAt) => {
    const data = snapshot()
    Object.assign(data.library.VideoMetadata[0] as object, { firstIngestedAt })
    expect(() => validateLibrarySnapshot(data)).toThrow()
  },
)
