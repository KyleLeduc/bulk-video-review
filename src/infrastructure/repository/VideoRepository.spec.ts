import { describe, expect, test, vi } from 'vitest'
import type { DatabaseConnection } from '@infra/database/DatabaseConnection'
import { buildVideoEntity } from '@test-utils/index'
import { VideoRepository } from './VideoRepository'

describe('VideoRepository.postVideo', () => {
  test.each(['complete', 'abort'] as const)(
    'waits for transaction %s before reporting a saved video',
    async (outcome) => {
      const transaction = {} as IDBTransaction
      const request = {} as IDBRequest
      const store = { transaction, put: () => request }
      const repository = new VideoRepository({
        getStore: async () => store,
      } as unknown as DatabaseConnection)
      const settled = vi.fn()
      const pending = repository
        .postVideo(buildVideoEntity())
        .then(settled, settled)
      await Promise.resolve()
      request.onsuccess?.(new Event('success'))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(settled).not.toHaveBeenCalled()
      if (outcome === 'complete')
        transaction.oncomplete?.(new Event('complete'))
      else {
        Object.defineProperty(transaction, 'error', {
          value: new DOMException('Late abort', 'AbortError'),
        })
        transaction.onabort?.(new Event('abort'))
      }
      await pending
      if (outcome === 'complete')
        expect(settled).toHaveBeenCalledWith(buildVideoEntity())
      else
        expect(settled).toHaveBeenCalledWith(
          expect.objectContaining({ name: 'AbortError' }),
        )
    },
  )

  test('waits for abort to preserve a failed request error', async () => {
    const transaction = { error: null } as unknown as IDBTransaction
    const repository = new VideoRepository({
      getStore: async () => ({ transaction, put: vi.fn() }),
    } as unknown as DatabaseConnection)
    const settled = vi.fn()
    const pending = repository
      .postVideo(buildVideoEntity())
      .then(settled, settled)
    await Promise.resolve()
    transaction.onerror?.(new Event('error'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).not.toHaveBeenCalled()
    const error = new DOMException('Storage full', 'QuotaExceededError')
    Object.defineProperty(transaction, 'error', { value: error })
    transaction.onabort?.(new Event('abort'))
    await pending
    expect(settled).toHaveBeenCalledWith(error)
  })
})
