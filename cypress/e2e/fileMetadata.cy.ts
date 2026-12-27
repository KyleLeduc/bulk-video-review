// Real parsing/persistence in a disposable namespace, never operator library data.
const metadataNamespace = `BVRFileMetadataSmoke-${Date.now()}`
const metadataPicker = 'input[data-picker-mode=files]'
const modifiedBlue = Date.UTC(2020, 0, 2)
const modifiedRed = Date.UTC(2024, 5, 8)
const metadataSources = [
  {
    contents: 'cypress/fixtures/videos/short-blue.mp4',
    fileName: 'short-blue.mp4',
    mimeType: 'video/mp4',
    lastModified: modifiedBlue,
  },
  {
    contents: 'cypress/fixtures/videos/long-red.mp4',
    fileName: 'long-red.mp4',
    mimeType: 'video/mp4',
    lastModified: modifiedRed,
  },
]
type MetadataRows = {
  videos: Array<{
    id: string
    title: string
    fileSizeBytes?: number
    fileType?: string
    fileLastModifiedAt?: number
    videoWidth?: number
    videoHeight?: number
  }>
  metadata: Array<{ id: string; votes: number; firstIngestedAt?: number }>
}
function prepareMetadata(win: Cypress.AUTWindow) {
  const open = win.IDBFactory.prototype.open
  win.IDBFactory.prototype.open = function (name, ...args) {
    return open.call(this, `${metadataNamespace}-${name}`, ...args)
  }
  // Focus lifecycle is covered separately; keep these checks about file metadata.
  Object.defineProperty(win.document, 'hasFocus', { value: () => true })
  Object.defineProperty(win.document, 'hidden', { get: () => false })
}
async function metadataRecords(
  win: Cypress.AUTWindow,
  legacyId?: string,
): Promise<MetadataRows> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = win.indexedDB.open('VideoMetaDataDB', 4)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const rows: MetadataRows = { videos: [], metadata: [] }
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(
        ['videoCacheDto', 'VideoMetadata'],
        legacyId ? 'readwrite' : 'readonly',
      )
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      const videos = tx.objectStore('videoCacheDto').getAll()
      videos.onsuccess = () => {
        rows.videos = videos.result
        if (legacyId) {
          const row = rows.videos.find((video) => video.id === legacyId)!
          for (const field of [
            'fileSizeBytes',
            'fileType',
            'fileLastModifiedAt',
            'videoWidth',
            'videoHeight',
          ] as const)
            delete row[field]
          tx.objectStore('videoCacheDto').put(row)
        }
      }
      const metadata = tx.objectStore('VideoMetadata').getAll()
      metadata.onsuccess = () => {
        rows.metadata = metadata.result
        if (legacyId) {
          const row = rows.metadata.find((item) => item.id === legacyId)!
          delete row.firstIngestedAt
          tx.objectStore('VideoMetadata').put(row)
        }
      }
    })
    return rows
  } finally {
    db.close()
  }
}
function expectMetadataOrder(sort: string, first: string, second: string) {
  cy.get('#video-sort').select(sort)
  cy.get('.card').should('have.length', 2)
  cy.get('.card').first().should('contain', first)
  cy.get('.card').last().should('contain', second)
}
function expectDetail(title: string, label: string, value: string) {
  cy.contains('.card', title).within(() => {
    cy.get('[aria-label="Show video file details"]').focus()
    cy.get('[role=tooltip]').should('be.visible')
    cy.contains('.info-row dt', label).siblings('dd').should('have.text', value)
  })
}

describe('file metadata and date sorting', () => {
  it('captures dates, backfills cached file facts and preserves unknown historical ingestion dates', () => {
    const startedAt = Date.now()
    let original: MetadataRows
    cy.viewport(1440, 1000)
    cy.visit('/', { onBeforeLoad: prepareMetadata })
    cy.get(metadataPicker).selectFile(metadataSources[0], { force: true })
    cy.contains('.product-progress', 'Seek thumbnails ready 1 / 1', {
      timeout: 90000,
    })
    cy.get(metadataPicker).selectFile(metadataSources[1], { force: true })
    cy.get('.card').should('have.length', 2)
    cy.contains('.product-progress', 'Seek thumbnails ready 1 / 1', {
      timeout: 90000,
    })
    cy.window().then(async (win) => {
      original = await metadataRecords(win)
      expect(original.videos).to.have.length(2)
      expect(original.metadata).to.have.length(2)
      for (const video of original.videos) {
        expect(video).to.include({
          fileType: 'video/mp4',
          videoWidth: 160,
          videoHeight: 90,
        })
        expect(video.fileSizeBytes).to.be.greaterThan(0)
        expect(video.fileLastModifiedAt).to.equal(
          video.title === 'short-blue.mp4' ? modifiedBlue : modifiedRed,
        )
        expect(
          original.metadata.find((item) => item.id === video.id)!
            .firstIngestedAt,
        ).to.be.within(startedAt, Date.now())
      }
      const blue = original.videos.find(
        (video) => video.title === 'short-blue.mp4',
      )!
      const red = original.videos.find(
        (video) => video.title === 'long-red.mp4',
      )!
      expect(
        original.metadata.find((item) => item.id === blue.id)!.firstIngestedAt,
      ).to.be.lessThan(
        original.metadata.find((item) => item.id === red.id)!.firstIngestedAt!,
      )
    })
    expectDetail(
      'short-blue.mp4',
      'file last modified',
      new Date(modifiedBlue).toLocaleString(),
    )
    expectDetail('short-blue.mp4', 'dimensions', '160 × 90')
    expectDetail('short-blue.mp4', 'file type', 'video/mp4')
    cy.then(() => {
      const blue = original.videos.find(
        (video) => video.title === 'short-blue.mp4',
      )!
      expectDetail(
        'short-blue.mp4',
        'date ingested',
        new Date(
          original.metadata.find(
            (item) => item.id === blue.id,
          )!.firstIngestedAt!,
        ).toLocaleString(),
      )
    })
    for (const sort of ['ingested-asc', 'modified-asc'])
      expectMetadataOrder(sort, 'short-blue.mp4', 'long-red.mp4')
    for (const sort of ['ingested-desc', 'modified-desc'])
      expectMetadataOrder(sort, 'long-red.mp4', 'short-blue.mp4')

    cy.visit('/', { onBeforeLoad: prepareMetadata })
    cy.get(metadataPicker).selectFile(
      metadataSources.map((source) => ({
        ...source,
        lastModified: Date.UTC(2025, 0, 1),
      })),
      { force: true },
    )
    cy.get('.card').should('have.length', 2)
    cy.window().then(async (win) => {
      const reimported = await metadataRecords(win)
      expect(reimported.metadata).to.deep.equal(original.metadata)
      expect(reimported.videos).to.deep.equal(original.videos)
    })

    // Reload ends source work before altering only this test namespace to legacy rows.
    cy.visit('/', { onBeforeLoad: prepareMetadata })
    cy.window().then((win) =>
      metadataRecords(
        win,
        original.videos.find((video) => video.title === 'short-blue.mp4')!.id,
      ),
    )
    cy.get(metadataPicker).selectFile(metadataSources, { force: true })
    cy.get('.card').should('have.length', 2)
    for (const field of ['date ingested', 'dimensions'])
      expectDetail('short-blue.mp4', field, 'Unknown')
    expectDetail('short-blue.mp4', 'file type', 'video/mp4')
    expectDetail(
      'short-blue.mp4',
      'file last modified',
      new Date(modifiedBlue).toLocaleString(),
    )
    for (const sort of ['ingested-asc', 'ingested-desc'])
      expectMetadataOrder(sort, 'long-red.mp4', 'short-blue.mp4')
    expectMetadataOrder('modified-asc', 'short-blue.mp4', 'long-red.mp4')
    expectMetadataOrder('modified-desc', 'long-red.mp4', 'short-blue.mp4')
    cy.window().then(async (win) => {
      const legacy = await metadataRecords(win)
      const blue = legacy.videos.find(
        (video) => video.title === 'short-blue.mp4',
      )!
      expect(blue.fileLastModifiedAt).to.equal(modifiedBlue)
      expect(blue.fileType).to.equal('video/mp4')
      expect(blue.fileSizeBytes).to.be.greaterThan(0)
      expect(
        legacy.metadata.find(
          (item) =>
            item.id ===
            original.videos.find((video) => video.title === 'short-blue.mp4')!
              .id,
        ),
      ).not.to.have.property('firstIngestedAt')
    })
    cy.visit('/', { onBeforeLoad: prepareMetadata })
    cy.get(metadataPicker).selectFile(metadataSources, { force: true })
    cy.get('.card').should('have.length', 2)
    expectDetail('short-blue.mp4', 'date ingested', 'Unknown')
    expectDetail(
      'short-blue.mp4',
      'file last modified',
      new Date(modifiedBlue).toLocaleString(),
    )
  })
})
