# Smart Google Photos Cleaner — Codex Project Guidance

## Project objective

Build a local-first assistant for reviewing a Google Photos library. The project inventories photo URLs, recovers local thumbnails from the user's existing Google Photos tab, and performs local visual and semantic analysis to support later review and cleanup recommendations. The app is a review assistant; Google Photos items must never be deleted by the project.

## Architecture and technology

- **Local dashboard and API:** Node.js with Express, served from `127.0.0.1:4317`.
- **Browser integration:** Chrome Extension Manifest V3. The extension scans the active Google Photos tab and runs the thumbnail capture controller against that same tab. The Playwright helper in `src/googlePhotosBrowser.js` can launch a separate persistent Chromium profile; do not use that path for recovery under the current project rules.
- **Image processing:** Sharp validates thumbnail crops and computes image metadata/statistics. Local analysis uses SHA-256 and a 64-bit perceptual DCT hash.
- **Semantic processing:** Transformers.js with the DINOv3 ONNX model. Model loading is configured for local cache only.
- **UI:** Static HTML, CSS, and JavaScript in `public/` and the extension's own HTML and JavaScript files.
- **Persistence:** The server stores the URL inventory, thumbnails, audit output, and image analysis in `data/`. Semantic embeddings, model cache, and similarity results are also stored under `data/`. Treat all existing data, thumbnails, embeddings, model files, backups, and browser session files as user data.

## Existing source files

### Server and image analysis

- `src/server.js` — Express app, local JSON persistence, inventory and thumbnail APIs, recovery selection, image analysis job/status/results, and semantic results endpoint.
- `src/googlePhotosBrowser.js` — Playwright helper for opening Google Photos in a persistent browser profile. Avoid this helper for 8F because recovery must use the existing Chrome tab.
- `src/imageAnalysis.js` — SHA-256 exact-file matching and perceptual DCT hash near-duplicate grouping.
- `src/thumbnailQuality.js` — local Sharp metrics and thumbnail eligibility checks.
- `src/auditThumbnails.js` — Sharp-based thumbnail quality audit; writes `data/thumbnail-audit.json` when run.
- `src/semanticAnalysis.js` — Local DINOv3 embedding generation and checkpoint reuse.
- `src/semanticSimilarity.js` — Cosine similarity comparisons over stored embeddings.
- `src/classification.js` — conservative local heuristic classification with incremental checkpoints.
- `src/recommendations.js` — advisory category aggregation and explainable keep ranking.
- `src/runSemanticAnalysis.js` — CLI entry point for embedding generation.
- `src/runSemanticSimilarity.js` — CLI entry point for similarity generation.
- `src/createSemanticReport.js` — Semantic report generation from local similarity output and thumbnails.
- `src/testSemanticModel.js` — Semantic model check/experiment script.

### Chrome extension

- `chrome-extension/manifest.json` — MV3 permissions and local server host permission.
- `chrome-extension/popup.html` and `chrome-extension/popup.js` — Extension UI, inventory scan controls, and capture controller launch.
- `chrome-extension/capture.html` and `chrome-extension/capture.js` — Recovery controller UI and capture pipeline.
- `chrome-extension/capture-mode.js` — test/full recovery mode settings and bounded retry delay.

### Dashboard

- `public/index.html`, `public/style.css`, and `public/app.js` — Local inventory, thumbnail, image-analysis, and semantic similarity UI.
- `public/semantic-benchmark.html` — Static semantic similarity benchmark/report page.

## Local server and API

The server listens on port `4317` and explicitly binds to `127.0.0.1`. Keep photo-related processing and storage local. Do not add remote upload, telemetry, or external image/model processing. The semantic model configuration currently disables remote model loading.

Current routes in `src/server.js`:

- `GET /api/health` — server status and inventory count.
- `POST /api/photos/batch` — add or refresh discovered HTTPS photo URLs in the local inventory.
- `GET /api/photos/stats` — inventory count.
- `GET /api/photos` — paginated inventory records.
- `POST /api/thumbnails/batch` — validate and save up to 10 submitted JPEG crops per request, associated with known inventory URLs.
- `GET /api/thumbnails/stats` — local thumbnail coverage counts.
- `GET /api/thumbnails/recovery` — URLs with missing or audit-flagged stale thumbnails.
- `GET /api/thumbnails/missing` — paginated records without an existing local thumbnail.
- `GET /api/thumbnails/:filename` — serve a local thumbnail with a strict filename pattern.
- `POST /api/analysis/run` — start local SHA-256 and perceptual-hash analysis.
- `GET /api/analysis/status` — image-analysis progress.
- `GET /api/analysis/results` — saved image-analysis results.
- `GET /api/semantic-analysis/results` — read saved semantic similarity output, filter by threshold, and paginate pairs.
- `POST /api/semantic-analysis/run` and `GET /api/semantic-analysis/status` — start and monitor incremental local DINOv3 analysis.
- `POST /api/classification/run`, `GET /api/classification/status`, and `GET /api/classification/results` — local heuristic classification.
- `POST /api/recommendations/rebuild` and `GET /api/recommendations` — build and page through advisory recommendations.
- `POST /api/review-decisions` and `GET /api/review-decisions/export` — save and locally export review decisions; these routes do not alter photos.

Preserve route names, request/response shapes, and existing behavior when changing APIs. Do not add an endpoint or UI action that deletes Google Photos items or local user data.

## Thumbnail capture and recovery

The extension reads the currently active `photos.google.com` tab, discovers visible Google-hosted thumbnail background images, and sends discovered URLs to the local inventory API. Recovery loads target URLs from `GET /api/thumbnails/recovery`, scrolls the existing tab with overlap, and selects fully visible thumbnail regions. It captures the visible tab, crops candidate thumbnail regions in the extension page, and sends JPEG crop data URLs to the local server in batches of at most 10.

The server only associates a crop with a URL already in inventory and only accepts the configured Google thumbnail host. It validates JPEG format, dimensions, aspect ratio, and image variation before writing a deterministic SHA-256-named local file. A currently usable thumbnail is protected from replacement; a missing or audit-flagged thumbnail is eligible for recovery. Keep the crop capture local and do not access browser profile files or credentials.

A controlled 20-viewport recovery test passed. The current controller still has a 20-viewport test limit; milestone 8F is pending and must not be treated as a full-library pass until that is deliberately addressed and reviewed.

## Image and semantic analysis

- **SHA-256:** `src/imageAnalysis.js` hashes the complete local thumbnail bytes. Identical hashes indicate exact file-content matches.
- **Perceptual hash:** A 64-bit DCT-based hash represents broad visual structure. Hamming distance at or below the configured threshold groups visually similar images as near duplicates. This is a heuristic, not proof that two photos are duplicates.
- **DINOv3:** `src/semanticAnalysis.js` generates normalized 384-dimensional CLS-token embeddings from local thumbnails using the configured DINOv3 ONNX model. Embeddings are cached with a source SHA-256 so unchanged thumbnails can reuse them.
- **Cosine similarity:** `src/semanticSimilarity.js` compares normalized embeddings and stores nearest matches. A similarity score measures closeness in the model's embedding space. **It is not a duplicate probability, confidence, or percentage chance that two files are duplicates.** Keep visual similarity scores clearly labeled and distinct from any future duplicate-probability estimate. Do not present similarity percentages as probabilities.

## Current project status

- Milestone **8E completed**.
- Milestone **8F — Full-library thumbnail recovery** is implemented with explicit test/full modes; it still awaits real-library validation. Do not start a recovery pass during coding or automated tests.
- Milestones **8G–12** have implementation work and synthetic test coverage, but still await local application and real-library validation.
- Current user-provided inventory statistics:
  - Total inventory: **6,503**
  - Valid thumbnails: **4,723**
  - Invalid thumbnails: **594**
  - Missing thumbnails: **1,186**
  - Recovery targets: **1,780**
- These figures are a recorded project snapshot and can change as inventory or recovery changes.

## Mandatory development rules

1. Never delete Google Photos items.
2. Never delete existing local data, thumbnails, embeddings, model files, or backups. Do not clean or overwrite user data as a convenience.
3. Never access credentials, authentication tokens, browser profiles, or their contents.
4. Never transmit personal photographs or derived photo content to external services. Keep photo processing local.
5. Use the user's existing Google Photos Chrome tab for scanning and recovery; do not launch Chrome or Playwright from a development session.
6. Preserve existing functionality and API compatibility.
7. Work incrementally, one milestone at a time. Do not silently expand scope.
8. Validate JavaScript syntax after JavaScript modifications. Report the exact validation performed and its result. Do not claim checks that were not run.
9. Request approval before consequential operations, including broad or irreversible data changes, external actions, or starting a full-library recovery run.
10. At completion, report modified files, validation/test results, and material risks or limitations. Do not modify unrelated files.

## Upcoming milestones

- **8F:** Full-library thumbnail recovery.
- **8G:** Incremental AI reanalysis and invalid thumbnail exclusion.
- **9:** Blur and low-quality photo detection.
- **10:** Screenshot, document, and meme classification.
- **11:** AI best photo selection.
- **12:** Intelligent cleanup recommendations.
- **13:** User preference learning.
- **14:** User-approved cleanup workflow.

Do not begin milestones 13 or 14 without a separate user request. No milestone authorizes automatic deletion or modification of Google Photos items.

Milestone 14 remains user-approved review workflow only; it does not authorize automatic deletion. Any future cleanup action must be explicitly user-approved and must still comply with the rule never to delete Google Photos items.
