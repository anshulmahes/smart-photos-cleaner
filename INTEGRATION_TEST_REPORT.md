# Milestone 8F.1 — Integration Test Report

## Summary

Added synthetic module tests and an HTTP integration test using a temporary data directory and ephemeral localhost port. Fixed two confirmed defects: malformed thumbnail uploads were not consistently counted as rejected, and review decisions accepted IDs that did not exist in the current recommendation set.

## Files modified or created

- `src/server.js` — injectable data directory and port, import-safe `startServer()` export, invalid upload rejection accounting, and current recommendation ID validation for review decisions.
- `test/integration-hardening.test.js` — isolated HTTP and synthetic behavior coverage.
- `PROJECT_STATUS.md` — milestone 8F.1 progress and validation record.
- `INTEGRATION_TEST_REPORT.md` — this report.

## Bugs fixed

- Invalid thumbnail item shapes, malformed URLs, unsupported hosts, malformed data URLs, and invalid buffer sizes now increment the upload `rejected` count.
- Review decision writes now return an error when there are no built recommendations and reject IDs absent from current recommendation results.
- The server can be imported by tests without binding the production port; tests supply a temporary storage directory and call `startServer(0)`.

## Test cases added

- HTTP health response shape, inventory batch and pagination, thumbnail statistics, recovery targets, valid thumbnail upload, duplicate URL handling, and malformed upload rejection.
- Isolated recommendation rebuild, rejection of arbitrary review IDs, persistence of a valid current decision, and export verification.
- Threshold input rejection, semantic status response, and absent classification/recommendation result behavior.
- Synthetic underexposure, overexposure, near-blank, extreme aspect ratio, blur-threshold override, unreadable and missing thumbnail exclusion.
- Heuristic classification examples and unknown fallback; incremental classification reuse.
- Exact, perceptual, semantic, low-quality, and category recommendation aggregation; ranking factors and stable IDs.
- Existing suite continues to cover synthetic embedding reuse/change, stale embedding exclusion, advisory scoring, and recovery mode settings.

## Exact validation and results

- `node --check` for every JavaScript file returned by `rg --files -g '*.js' src chrome-extension public test` — passed.
- `npm.cmd test` — **8 passed, 0 failed**.
- An earlier intermediate `npm.cmd test` run had 2 failed assertions (an invalid-ID endpoint expectation before the fix, and a classifier fixture that hit the earlier text-heavy rule). Both were corrected; the final run passed.

## Remaining risks and coverage gaps

- The HTTP suite does not execute asynchronous image analysis or semantic analysis jobs through the server, because doing so would need additional injection seams and must not load a real model. Existing module tests use mock semantic inference.
- Missing-thumbnail, invalid-thumbnail replacement, and existing-valid-thumbnail protection are covered only partially at HTTP level. There is not yet an automated extension-to-server fixture for capture geometry, clipped crop detection, retry timing, stop behavior, resume behavior, or accurate accepted/rejected/failed/repaired/remaining reconciliation.
- The “duplicate upload” case verifies repeated URL handling in one request, not concurrent requests.
- Exact/perceptual grouping and recommendation aggregation use focused synthetic logic tests, but full server response compatibility for every old endpoint is not exhaustively snapshotted. This report does not claim complete backward-compatibility proof.
- Interrupted semantic job recovery and concurrent job conflict behavior are not directly exercised by this suite.
- Classification confidence is a fixed heuristic score, not a calibrated probability.
- No DINOv3 model inference was run; the configured model must already be cached locally for real semantic inference. No model was downloaded.
- Recommendation decision records from older recommendation builds remain in the local export store; new writes reject stale IDs, but there is no automatic deletion or migration of prior decisions.
- HTTP tests use synthetic images and temporary inventory only. Results do not establish performance or precision on the real library.

## Features awaiting manual validation

- Start the app manually and verify it binds only to `127.0.0.1:4317`.
- In the existing Chrome tab, validate test mode only: actual viewport capture, clipping rejection, valid-thumbnail protection, server-reconciled remaining targets, retries, stop, then resume.
- After confirming the local DINOv3 cache, run a small user-selected sample and verify analysis progress and reuse. Do not start a full-library analysis as part of this milestone.
- Review quality thresholds and heuristic category results on a small user-controlled sample.
- Exercise dashboard filters, pagination, comparison, keep decisions, save/reload, and export in a browser.

## Readiness for full-library recovery

**Not ready for production full-library recovery.** The test suite passed, but it does not prove the extension capture loop, server-confirmed remaining reconciliation, stop/resume behavior, or live Google Photos layout assumptions. Only deliberate manual test-mode validation in the existing tab should follow. This work did not start recovery, launch Chrome/Playwright, inspect production data, or add deletion functionality.
