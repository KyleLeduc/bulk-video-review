import { describe, expect, test, vi } from 'vitest'
import type { ParsedVideo } from '@domain/entities'
import type { IVideoAggregateRepository } from '@domain/repositories'
import type {
  IVideoIngestionFailureTracker,
  ILogger,
  IVideoMetadataExtractor,
  IVideoSessionRegistry,
} from '@app/ports'
import type { VideoImportItem } from '@domain/valueObjects'
import {
  buildLogger,
  buildSessionRegistry,
  buildVideoAggregate,
  buildVideoEntity,
} from '@test-utils/index'
import { LinearVideoIngestionUseCase } from './LinearVideoIngestionUseCase'

type UseCaseDeps = {
  metadataExtractor: IVideoMetadataExtractor
  aggregateRepository: IVideoAggregateRepository
  sessionRegistry: IVideoSessionRegistry
  logger: ILogger
}

const makeDeps = (overrides: Partial<UseCaseDeps> = {}): UseCaseDeps => {
  const metadataExtractor: IVideoMetadataExtractor = {
    generateId: vi.fn(async () => 'id-default'),
    extract: vi.fn(async () => null),
  }

  const aggregateRepository: IVideoAggregateRepository = {
    getVideo: vi.fn(async () => undefined),
    getAllVideos: vi.fn(async () => []),
    postVideo: vi.fn(async (video) => ({ ...video, votes: 0 })),
    updateVideo: vi.fn(async (video) => video),
    updateVotes: vi.fn(async () => null),
    wipeData: vi.fn(async () => {}),
  }

  const sessionRegistry: IVideoSessionRegistry = buildSessionRegistry()
  const logger: ILogger = buildLogger()

  return {
    metadataExtractor,
    aggregateRepository,
    sessionRegistry,
    logger,
    ...overrides,
  }
}

const buildFailureTracker = (
  overrides: Partial<IVideoIngestionFailureTracker> = {},
): IVideoIngestionFailureTracker => ({
  hasFailure: vi.fn(async () => false),
  recordFailure: vi.fn(async () => {}),
  clearFailure: vi.fn(async () => {}),
  ...overrides,
})

const collect = async <T>(iterable: AsyncIterable<T>): Promise<T[]> => {
  const results: T[] = []
  for await (const item of iterable) {
    results.push(item)
  }
  return results
}

const collectVideos = (items: Array<any>): ParsedVideo[] =>
  items
    .filter((item) => item?.type === 'video')
    .map((item) => item.video as ParsedVideo)

describe('LinearVideoIngestionUseCase', () => {
  test('retains skipped originals for the optional failure audit without changing ingestion counts', async () => {
    const deps = makeDeps()
    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      buildFailureTracker(),
    )
    const file = new File(['damaged'], 'broken.mp4')
    const onUnavailable = vi.fn()
    await collect(useCase.execute([{ file }], { onUnavailable }))
    expect(onUnavailable).toHaveBeenCalledWith({
      videoId: 'id-default',
      title: 'broken.mp4',
      reason: 'unplayable-or-invalid',
    })
    expect(deps.sessionRegistry.registerFile).toHaveBeenCalledWith(
      'id-default',
      file,
    )
  })
  test.each([false, true])(
    'attributes actual awaited persistence and extractor timings (write fails=%s)',
    async (fails) => {
      let clockMs = 0
      const clock = vi
        .spyOn(performance, 'now')
        .mockImplementation(() => clockMs)
      const deps = makeDeps()
      deps.aggregateRepository.getVideo = async () => {
        clockMs += 5
        return undefined
      }
      deps.aggregateRepository.postVideo = async (video) => {
        clockMs += 11
        if (fails) throw new Error('disk full')
        return { ...video, votes: 0 }
      }
      deps.metadataExtractor.extract = async (_file, options) => {
        options?.onTiming?.({
          phase: 'metadata',
          durationMs: 7,
          outcome: 'completed',
        })
        return { videoEntity: buildVideoEntity({ id: 'id-default' }), url: '' }
      }
      const tracker = buildFailureTracker({
        hasFailure: async () => {
          clockMs += 2
          return false
        },
        clearFailure: async () => {
          clockMs += 3
        },
        recordFailure: async () => {
          clockMs += 4
        },
      })
      const onTiming = vi.fn()
      try {
        const events = await collect(
          new LinearVideoIngestionUseCase(
            deps.metadataExtractor,
            deps.aggregateRepository,
            deps.sessionRegistry,
            deps.logger,
            tracker,
          ).execute(
            [
              {
                file: new File(['video'], 'private-name.mp4', {
                  type: 'video/mp4',
                }),
              },
            ],
            { onTiming },
          ),
        )
        expect(collectVideos(events)).toHaveLength(fails ? 0 : 1)
        expect(onTiming.mock.calls).toEqual([
          [
            {
              videoId: 'id-default',
              phase: 'persistence',
              durationMs: 5,
              outcome: 'completed',
            },
          ],
          [
            {
              videoId: 'id-default',
              phase: 'persistence',
              durationMs: 2,
              outcome: 'completed',
            },
          ],
          [
            {
              videoId: 'id-default',
              phase: 'metadata',
              durationMs: 7,
              outcome: 'completed',
            },
          ],
          [
            {
              videoId: 'id-default',
              phase: 'persistence',
              durationMs: 11,
              outcome: fails ? 'failed' : 'completed',
            },
          ],
          [
            {
              videoId: 'id-default',
              phase: 'persistence',
              durationMs: fails ? 4 : 3,
              outcome: 'completed',
            },
          ],
        ])
      } finally {
        clock.mockRestore()
      }
    },
  )

  test('yields previously scanned videos before parsing unseen items', async () => {
    const newFile = new File(['video-bytes'], 'new.mp4', { type: 'video/mp4' })
    const cachedFile = new File(['video-bytes'], 'cached.mp4', {
      type: 'video/mp4',
    })
    const items: VideoImportItem[] = [{ file: newFile }, { file: cachedFile }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockResolvedValueOnce('id-new')
          .mockResolvedValueOnce('id-cached'),
        extract: vi.fn(async () => ({
          videoEntity: buildVideoEntity({
            id: 'id-new',
            title: 'new.mp4',
            thumb: 'thumb-new',
            duration: 12,
          }),
          url: '',
        })),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi
          .fn()
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(buildVideoAggregate({ id: 'id-cached' })),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(results).toHaveLength(2)
    expect(results.map((video) => video.id)).toEqual(['id-cached', 'id-new'])
    expect(deps.metadataExtractor.extract).toHaveBeenCalledTimes(1)
    expect(failureTracker.hasFailure).toHaveBeenCalledWith('id-new')
    expect(deps.sessionRegistry.registerFile).toHaveBeenCalledWith(
      'id-cached',
      cachedFile,
    )
  })

  test('defers previously failed items until after unseen items', async () => {
    const retryFile = new File(['video-bytes'], 'retry.mp4', {
      type: 'video/mp4',
    })
    const freshFile = new File(['video-bytes'], 'fresh.mp4', {
      type: 'video/mp4',
    })
    const items: VideoImportItem[] = [{ file: retryFile }, { file: freshFile }]
    const failureTracker = buildFailureTracker({
      hasFailure: vi
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false),
    })

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockResolvedValueOnce('id-retry')
          .mockResolvedValueOnce('id-fresh'),
        extract: vi
          .fn()
          .mockResolvedValueOnce({
            videoEntity: buildVideoEntity({
              id: 'id-fresh',
              title: 'fresh.mp4',
              thumb: 'thumb-fresh',
              duration: 10,
            }),
            url: '',
          })
          .mockResolvedValueOnce({
            videoEntity: buildVideoEntity({
              id: 'id-retry',
              title: 'retry.mp4',
              thumb: 'thumb-retry',
              duration: 11,
            }),
            url: '',
          }),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => undefined),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(results.map((video) => video.id)).toEqual(['id-fresh', 'id-retry'])
    expect(failureTracker.clearFailure).toHaveBeenCalledWith('id-retry')
  })

  test('yields cached videos and registers their files in session storage', async () => {
    const file = new File(['video-bytes'], 'cached.mp4', { type: 'video/mp4' })
    const items: VideoImportItem[] = [{ file }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi.fn(async () => 'id-cached'),
        extract: vi.fn(async () => null),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => buildVideoAggregate({ id: 'id-cached' })),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(deps.metadataExtractor.generateId).toHaveBeenCalledWith(file)
    expect(deps.metadataExtractor.extract).not.toHaveBeenCalled()
    expect(deps.aggregateRepository.postVideo).not.toHaveBeenCalled()
    expect(deps.sessionRegistry.registerFile).toHaveBeenCalledWith(
      'id-cached',
      file,
    )
    expect(results).toHaveLength(1)
    expect(results[0]).toEqual(
      expect.objectContaining({ id: 'id-cached', url: '', pinned: false }),
    )
  })

  test.each([undefined, 42])(
    'backfills missing cached file facts without changing ingestion date %s',
    async (firstIngestedAt) => {
      const file = new File(['video-bytes'], 'cached.mp4', {
        type: 'video/mp4',
        lastModified: 1234,
      })
      const existing = buildVideoAggregate({
        id: 'id-default',
        votes: 8,
        firstIngestedAt,
        thumbUrls: ['existing-preview'],
        tags: ['keep'],
      })
      const deps = makeDeps()
      vi.mocked(deps.aggregateRepository.getVideo).mockResolvedValue(existing)
      const useCase = new LinearVideoIngestionUseCase(
        deps.metadataExtractor,
        deps.aggregateRepository,
        deps.sessionRegistry,
        deps.logger,
        buildFailureTracker(),
      )
      const videos = collectVideos(await collect(useCase.execute([{ file }])))
      const expected = {
        ...existing,
        fileSizeBytes: file.size,
        fileType: file.type,
        fileLastModifiedAt: 1234,
      }
      expect(
        deps.aggregateRepository.updateVideo,
      ).toHaveBeenCalledExactlyOnceWith(expected)
      expect(videos[0]).toMatchObject(expected)
      expect(videos[0]?.videoWidth).toBeUndefined()
      expect(deps.metadataExtractor.extract).not.toHaveBeenCalled()
      expect(deps.aggregateRepository.postVideo).not.toHaveBeenCalled()
    },
  )

  test('keeps known cached file facts including zero values without another write', async () => {
    const file = new File(['new-copy'], 'cached.mp4', {
      type: 'video/mp4',
      lastModified: 999,
    })
    const existing = buildVideoAggregate({
      id: 'id-default',
      fileSizeBytes: 0,
      fileType: 'video/webm',
      fileLastModifiedAt: 0,
    })
    const deps = makeDeps()
    vi.mocked(deps.aggregateRepository.getVideo).mockResolvedValue(existing)
    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      buildFailureTracker(),
    )
    const videos = collectVideos(await collect(useCase.execute([{ file }])))
    expect(videos[0]).toMatchObject(existing)
    expect(deps.aggregateRepository.updateVideo).not.toHaveBeenCalled()
  })

  test('does not save unavailable file type or modification time', async () => {
    const file = new File(['video'], 'cached.mp4')
    Object.defineProperty(file, 'lastModified', { value: Number.NaN })
    const existing = buildVideoAggregate({
      id: 'id-default',
      fileSizeBytes: file.size,
    })
    const deps = makeDeps()
    vi.mocked(deps.aggregateRepository.getVideo).mockResolvedValue(existing)
    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      buildFailureTracker(),
    )
    const videos = collectVideos(await collect(useCase.execute([{ file }])))
    expect(videos[0]?.fileLastModifiedAt).toBeUndefined()
    expect(videos[0]?.fileType).toBeUndefined()
    expect(deps.aggregateRepository.updateVideo).not.toHaveBeenCalled()
  })

  test('keeps a cached video usable and logs a failed file-fact backfill', async () => {
    const file = new File(['video'], 'cached.mp4', { type: 'video/mp4' })
    const existing = buildVideoAggregate({ id: 'id-default', votes: 9 })
    const failure = new Error('Storage full')
    const deps = makeDeps()
    vi.mocked(deps.aggregateRepository.getVideo).mockResolvedValue(existing)
    vi.mocked(deps.aggregateRepository.updateVideo).mockRejectedValue(failure)
    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      buildFailureTracker(),
    )
    const videos = collectVideos(await collect(useCase.execute([{ file }])))
    expect(videos).toHaveLength(1)
    expect(videos[0]).toMatchObject(existing)
    expect(videos[0]?.fileLastModifiedAt).toBeUndefined()
    expect(deps.sessionRegistry.registerFile).toHaveBeenCalledWith(
      existing.id,
      file,
    )
    expect(deps.logger.warn).toHaveBeenCalledWith(
      '[linear-ingestion] file-metadata:backfill:failed',
      expect.objectContaining({ id: existing.id, error: failure }),
    )
  })

  test('extracts, persists, and yields new videos with mapped metadata fields', async () => {
    const file = new File(['video-bytes'], 'new.mp4', { type: 'video/mp4' })
    const items: VideoImportItem[] = [{ file }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi.fn(async () => 'id-new'),
        extract: vi.fn(async () => ({
          videoEntity: buildVideoEntity({
            id: 'id-new',
            title: 'new.mp4',
            thumb: 'thumb-data-url',
            duration: 37,
            thumbUrls: [],
            tags: [],
          }),
          url: 'blob:temp-url-not-used',
        })),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => undefined),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(deps.metadataExtractor.generateId).toHaveBeenCalledWith(file)
    expect(deps.metadataExtractor.extract).toHaveBeenCalledWith(file, {
      idHint: 'id-new',
    })
    expect(deps.aggregateRepository.postVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'id-new',
        title: 'new.mp4',
        thumb: 'thumb-data-url',
        duration: 37,
      }),
    )
    expect(deps.sessionRegistry.registerFile).toHaveBeenCalledWith(
      'id-new',
      file,
    )
    expect(failureTracker.clearFailure).toHaveBeenCalledWith('id-new')

    expect(results).toHaveLength(1)
    expect(results[0]).toEqual(
      expect.objectContaining({ id: 'id-new', url: '', pinned: false }),
    )
  })

  test('skips invalid/unplayable files when extractor returns null', async () => {
    const file = new File(['bad-bytes'], 'bad.mov', { type: 'video/quicktime' })
    const items: VideoImportItem[] = [{ file }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi.fn(async () => 'id-invalid'),
        extract: vi.fn(async () => null),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => undefined),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(results).toHaveLength(0)
    expect(deps.aggregateRepository.postVideo).not.toHaveBeenCalled()
    expect(deps.sessionRegistry.registerFile).not.toHaveBeenCalled()
    expect(failureTracker.recordFailure).toHaveBeenCalledWith('id-invalid')
    expect(deps.logger.warn).toHaveBeenCalled()
  })

  test('continues ingesting later files when one file fails unexpectedly', async () => {
    const first = new File(['broken-bytes'], 'broken.mp4', {
      type: 'video/mp4',
    })
    const second = new File(['video-bytes'], 'ok.mp4', { type: 'video/mp4' })
    const items: VideoImportItem[] = [{ file: first }, { file: second }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockResolvedValueOnce('id-broken')
          .mockResolvedValueOnce('id-ok'),
        extract: vi
          .fn()
          .mockRejectedValueOnce(new Error('decoder error'))
          .mockResolvedValueOnce({
            videoEntity: buildVideoEntity({
              id: 'id-ok',
              title: 'ok.mp4',
              thumb: 'thumb-ok',
              duration: 10,
            }),
            url: '',
          }),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => undefined),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const results = collectVideos(events)

    expect(results).toHaveLength(1)
    expect(results[0]).toEqual(expect.objectContaining({ id: 'id-ok' }))
    expect(failureTracker.recordFailure).toHaveBeenCalledWith('id-broken')
    expect(failureTracker.clearFailure).toHaveBeenCalledWith('id-ok')
    expect(deps.logger.error).toHaveBeenCalled()
  })

  test('emits progress snapshots while classifying and processing ingestion items', async () => {
    const cached = new File(['cached'], 'cached.mp4', { type: 'video/mp4' })
    const fresh = new File(['fresh'], 'fresh.mp4', { type: 'video/mp4' })
    const retry = new File(['retry'], 'retry.mp4', { type: 'video/mp4' })
    const items: VideoImportItem[] = [
      { file: cached },
      { file: fresh },
      { file: retry },
    ]
    const failureTracker = buildFailureTracker({
      hasFailure: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true),
    })

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockResolvedValueOnce('id-cached')
          .mockResolvedValueOnce('id-fresh')
          .mockResolvedValueOnce('id-retry'),
        extract: vi
          .fn()
          .mockResolvedValueOnce({
            videoEntity: buildVideoEntity({
              id: 'id-fresh',
              title: 'fresh.mp4',
              thumb: 'thumb-fresh',
              duration: 12,
            }),
            url: '',
          })
          .mockResolvedValueOnce(null),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi
          .fn()
          .mockResolvedValueOnce(buildVideoAggregate({ id: 'id-cached' }))
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce(undefined),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items) as AsyncIterable<any>)
    const progressEvents = events.filter((event) => event?.type === 'progress')

    const classifiedProgress = progressEvents.find(
      (event) =>
        event.progress.scanned === 3 && event.progress.existingCount === 1,
    )
    expect(classifiedProgress).toEqual(
      expect.objectContaining({
        type: 'progress',
        progress: expect.objectContaining({
          total: 3,
          existingCount: 1,
          newCount: 1,
          knownErrorCount: 1,
        }),
      }),
    )
    expect(progressEvents.at(-1)).toEqual(
      expect.objectContaining({
        progress: expect.objectContaining({
          completedCount: 3,
          createdCount: 1,
          failedCount: 0,
          skippedCount: 1,
        }),
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'video',
        video: expect.objectContaining({ id: 'id-cached' }),
      }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'video',
        video: expect.objectContaining({ id: 'id-fresh' }),
      }),
    )
  })

  test('counts partition failures as completed work even when no processing loop runs', async () => {
    const brokenA = new File(['broken-a'], 'broken-a.mp4', {
      type: 'video/mp4',
    })
    const brokenB = new File(['broken-b'], 'broken-b.mp4', {
      type: 'video/mp4',
    })
    const items: VideoImportItem[] = [{ file: brokenA }, { file: brokenB }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockRejectedValueOnce(new Error('bad-a'))
          .mockRejectedValueOnce(new Error('bad-b')),
        extract: vi.fn(async () => null),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const progressEvents = events.filter((event) => event?.type === 'progress')

    expect(progressEvents.at(-1)).toEqual(
      expect.objectContaining({
        type: 'progress',
        progress: expect.objectContaining({
          total: 2,
          failedCount: 2,
          completedCount: 2,
        }),
      }),
    )
  })

  test('includes partition failures in the initial completed count when only cached items remain', async () => {
    const cached = new File(['cached'], 'cached.mp4', { type: 'video/mp4' })
    const broken = new File(['broken'], 'broken.mp4', { type: 'video/mp4' })
    const items: VideoImportItem[] = [{ file: cached }, { file: broken }]
    const failureTracker = buildFailureTracker()

    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi
          .fn()
          .mockResolvedValueOnce('id-cached')
          .mockRejectedValueOnce(new Error('bad-b')),
        extract: vi.fn(async () => null),
      },
      aggregateRepository: {
        ...makeDeps().aggregateRepository,
        getVideo: vi.fn(async () => buildVideoAggregate({ id: 'id-cached' })),
      },
    })

    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      failureTracker,
    )

    const events = await collect(useCase.execute(items))
    const progressEvents = events.filter((event) => event?.type === 'progress')

    expect(progressEvents.at(-1)).toEqual(
      expect.objectContaining({
        type: 'progress',
        progress: expect.objectContaining({
          total: 2,
          existingCount: 1,
          failedCount: 1,
          completedCount: 2,
        }),
      }),
    )
  })
  test('reports the bounded intake budget before awaiting item work', async () => {
    const files = [
      new File(['one'], 'one.mp4', { type: 'video/mp4' }),
      new File(['two-two'], 'two.mp4', { type: 'video/mp4' }),
      new File(['three'], 'three.mp4', { type: 'video/mp4' }),
    ]
    const deps = makeDeps({
      metadataExtractor: {
        generateId: vi.fn(async (file) => `id-${file.name}`),
        extract: vi.fn(async () => null),
      },
    })
    const useCase = new LinearVideoIngestionUseCase(
      deps.metadataExtractor,
      deps.aggregateRepository,
      deps.sessionRegistry,
      deps.logger,
      buildFailureTracker(),
    )

    const iterator = useCase.execute(
      files.map((file) => ({ file })),
      { concurrency: 99 },
    )
    const firstEvent = await iterator.next()

    expect(firstEvent.value).toEqual({
      type: 'progress',
      progress: expect.objectContaining({
        phase: 'identifying',
        effectiveConcurrency: 4,
        activeItemCount: 3,
        pendingItemCount: 0,
        phaseCompletedCount: 0,
        phaseTotal: 3,
        peakActiveItemCount: 3,
        peakPendingItemCount: 0,
        inputBytes: files.reduce((total, file) => total + file.size, 0),
        skippedCount: 0,
        duplicateCount: 0,
        elapsedMs: expect.any(Number),
      }),
    })

    await iterator.return(undefined)
  })
})
