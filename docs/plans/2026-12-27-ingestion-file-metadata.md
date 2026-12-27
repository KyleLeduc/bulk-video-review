# Ingestion and file metadata implementation plan

> **For Codex:** Use executing-plans to implement this plan task-by-task.

**Goal:** Capture ingestion and file metadata, display it in the existing details tooltip, support sorting by both dates, and deploy the feature to existing preprod.

**Architecture:** File facts and intrinsic video dimensions extend VideoEntity; firstIngestedAt extends MetadataEntity. Optional numeric epoch-millisecond dates preserve legacy unknowns. Reuse the existing atomic createMetadata operation, current filtering service, tooltip, and archive format; introduce no dependency or database migration.

**Tech Stack:** TypeScript, Vue, Pinia, IndexedDB, Vitest, Cypress, existing immutable CI and homelab controller.

## Release base and preservation

- Build on verified deployed c491332ecca902d086c78f1f830575158ba2b3ce, a descendant of master, to retain preview/cache/recovery features.
- Work in .worktrees/feat-ingestion-file-metadata on feat/ingestion-file-metadata. Reuse the deployed branch's existing dependency installation. Preserve primary checkout changes and other worktrees.
- Keep the current origin and IndexedDB versions. Preserve unknown historical dates, votes, preview behavior, and the previous release as rollback. Do not integrate master.

## Task 1: Capture and preserve metadata

Files: src/domain/entities/{VideoEntity,MetadataEntity}.ts, src/domain/mappers/VideoAggregateMapper.ts, src/infrastructure/video/BrowserVideoFileParser.ts and its spec, src/infrastructure/repository/{VideoRepository,VideoAggregateRepository}.ts and specs.

1. Add failing tests for file size/type/lastModified and intrinsic width/height; unknown type/dimensions remain absent.
2. Add failing persistence tests for first successful save, failed video commit, duplicate saves, legacy records, and subsequent content/vote changes.
3. Run targeted Vitest tests and confirm expected failures.
4. Add optional fileSizeBytes, fileType, fileLastModifiedAt, videoWidth, videoHeight and firstIngestedAt. Stamp ingestion after the video transaction commits; existing atomic metadata creation returns stored dates/votes unchanged. Carry all optional fields through aggregate projection.
5. Rerun targeted tests.

## Task 2: Preserve archive compatibility

Files: src/infrastructure/database/libraryArchive.ts and libraryArchive.spec.ts.

1. Test legacy archives, optional metadata round trips, and rejection of invalid optional fields.
2. Extend strict record validation with a fixed optional-field allowlist and type/range validation. Keep archive v1 and legacy records valid; never fabricate dates.
3. Verify archive tests. Older releases cannot read exports containing the new fields; rollback does not rewrite browser data or archives.

## Task 3: Details and date sorting

Files: src/presentation/components/VideoCard.vue and spec; src/domain/valueObjects/VideoFilterOptions.ts; src/domain/services/VideoFilterService.ts and spec; src/presentation/components/layout/FilterPanel.vue and spec; src/presentation/stores/videoFilterStore.spec.ts.

1. Add failing details tests for formatted dates, bytes, type and dimensions, including legacy unknowns.
2. Add failing sort tests for ingestion/file-modified ascending and descending, unknowns last, equal-date title/ID tie-breaks and existing pinned grouping.
3. Extend the existing tooltip and dropdown; keep the existing filter/store flow.
4. Rerun targeted tests.

## Task 4: Review, publish and deploy

Files: cypress/e2e/fileMetadata.cy.ts and docs/testing/file-metadata.md.

1. Add browser coverage using existing silent video fixtures for real parsing, reload/reimport persistence, details, both date sorts, and legacy unknowns. Use isolated browser test storage only.
2. Run lint, type-check, unit suite and production build sequentially; run focused Cypress against the built app and available Chrome/Edge.
3. Request independent review of the bounded diff against c491332; resolve material findings and rerun affected checks.
4. Commit/push the feature; require successful trusted push CI for its exact SHA and scanned immutable image. Validate existing platform and installed controller compatibility.
5. Dispatch platform deploy.yml for bulk-video-review with exact SHA. Verify release status, running image/revision, rollback target, HTTPS/readiness, platform smoke and deployed browser checks.
6. Reconcile Notion progress without changing prior acceptance results; hand off exact URL/build with concise owner test steps. Preserve branch/worktree for acceptance.
