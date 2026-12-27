# BVR-005: File metadata and date sorting

This feature captures the first successful ingestion date, the source file's
last-modified date, byte size and MIME type, and decoded video dimensions.
Open a card's information control to see them. Dates display in the browser's
local time zone. File last-modified is filesystem metadata, not a download or
recording date; embedded container dates are outside this change.

The **Sort** menu offers newest-first and oldest-first ordering for both dates.
Unknown dates come last in either direction, within the existing pinned groups.
Ties retain the existing title/ID ordering.

The ingestion date is stamped after the video transaction commits. Reimporting
an existing video retains its original date and votes. Existing records remain
unknown for ingestion dates that were never stored; no historical ingestion date
is invented. Reselecting an older cached file fills in missing size, MIME type and
file modification date directly from the selected file, without decoding it again.
Known file facts are retained. Dimensions remain unknown until a file is parsed.
Size, type, dimensions and modification date describe the parsed
source and survive preview updates, reload/reselection and full-library backup.

## Owner smoke on existing preprod

Use <https://bvr.preprod.home.arpa>. Record the build revision from Diagnostics
alongside your browser/version and results. Preserve your ordinary library;
use a separate browser profile for a clean-library check if desired.

Allow about 5–10 minutes. Goal: accept the displayed file facts and date sorting
with your own sources. Record **Pass / Fail / Blocked / Not run**, observations,
actual build and any evidence links. Stop at the first failure that blocks a later
step; owner acceptance is Not run until that observation is recorded.

1. Import two new short videos whose file modification dates differ. Check each
   card's information control: ingestion time is current, modified date matches
   the file, size/type/dimensions look correct.
2. Select all four date sort options. Check ordering with both ordinary and
   pinned cards. Existing records with unknown dates remain last in each group.
3. Reload, reselect the same sources and confirm ingestion dates and votes are
   unchanged. For an older cached record, reselect its original file: modification
   date, size and type should appear, while its unrecorded original ingestion date
   remains Unknown. Reload and reselect again to confirm these facts were saved.
4. Confirm ordinary playback, voting and preview completion still work with your
   representative local/NAS files in Chrome or Edge.

Full-library archives retain the optional fields. New code accepts older
archives; older releases with strict archive validation cannot import archives
containing these new fields. Retain a pre-update backup if compatibility with an
older release is needed. Image rollback does not roll back browser IndexedDB.

## Automated coverage

Unit coverage checks capture, transaction completion/failure, first-date
preservation, legacy records, archive validation/roundtrip, tooltip formatting,
all date sort directions, missing dates, tie breaks and pinned grouping.

`cypress/e2e/fileMetadata.cy.ts` imports original synthetic MP4 fixtures through
the real picker/parser, checks persisted fields and visible details, exercises
all date orders, reload/reselection and legacy unknown values. It prefixes its
IndexedDB names and uses a disposable browser profile; operator data is untouched.
It fixes focus state to isolate metadata behavior. Physical window focus,
filesystem timestamps and representative source compatibility remain owner checks.

Run against a built local app or the deployed preprod with Cypress's `baseUrl`
configuration. Run `libraryRecovery.cy.ts` alongside it to verify real backup and
restore remain compatible. Release evidence and the exact deployed build are
recorded in the BVR-005 feature record and deployment handoff.
