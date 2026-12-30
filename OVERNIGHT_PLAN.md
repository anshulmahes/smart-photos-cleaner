# Overnight Development Plan

## Guardrails

- Work only in `C:\SmartGooglePhotosCleaner` and use source plus synthetic fixtures.
- Never launch Chrome, Playwright, the local server, or the capture controller.
- Never inspect files under `data/`, `backup/`, or `.browser-profile/`; do not include them in backups or Git operations.
- Never run real-library analysis/recovery. All tests must create and clean up only their own temporary synthetic fixtures.
- Keep the server bound to `127.0.0.1`; do not add external image or model services.
- Preserve old APIs while adding optional fields/endpoints.
- Do not start milestone 13 or 14.

## 8F — Full-library thumbnail recovery

### Design

Add explicit `test` and `full` capture modes selected by the user in the extension UI. Keep the existing 20-viewport test default. Full mode removes the viewport cap but remains opt-in, is resumable through server-reported targets, uses retries/backoff for local API failures, and reports saved/repaired/rejected/failed/remaining counts. Keep capture bound to the existing Google Photos tab. Continue server-side validation and protection for currently valid thumbnails.

### Tasks

- Add mode selection and explicit full-pass confirmation in extension UI.
- Make viewport limit mode-dependent and preserve test behavior.
- Improve capture result accounting, retry behavior, and progress visibility.
- Prevent duplicate in-flight server and controller work.
- Add synthetic tests for config/queue bookkeeping and server thumbnail decisions where testable without production data.

### Acceptance criteria

- Default/test mode remains capped at 20 viewports.
- Full mode requires explicit user action and has no arbitrary viewport cap.
- Existing tab is still the only browser target.
- Accepted, repaired, rejected, failed, and remaining values are clear; API errors retry with bounded backoff.
- Existing valid thumbnails remain protected. No actual capture run is started.

## 8G — Incremental AI reanalysis

### Design

Build a shared eligible-thumbnail index from inventory references and Sharp quality validation. Exclude missing, unreadable, and invalid thumbnails. Fingerprint and model/config metadata gate reuse. Stale embedding files remain untouched on disk but are excluded from current similarity results. Use bounded processing and atomically write result/checkpoint files.

### Tasks

- Add reusable quality/eligibility module and configurable rules.
- Update exact/perceptual and semantic analysis to use eligible sources.
- Add model/config-aware embedding cache identity and progress/checkpoint status.
- Add serialization-safe synthetic tests for eligibility, incremental reuse, stale exclusion, and failure recovery.

### Acceptance criteria

- Invalid/missing/unreadable sources are not indexed.
- Unchanged source SHA-256 + model + config reuses embedding; changed identity regenerates it.
- Orphan/stale embedding files are preserved but excluded from result generation.
- Pairwise work is bounded/streamed where possible and status exposes progress.

## 9 — Blur and low-quality detection

### Design

Use Sharp-derived grayscale Laplacian variance as a blur/sharpness indicator and luminance histogram metrics for exposure, contrast, and blankness. Keep thresholds configurable. Label all scores as thumbnail-derived indicators and avoid claims about original-resolution quality.

### Tasks

- Add quality metrics and explainable indicators.
- Store additive quality fields alongside analysis results.
- Add dashboard review section, filtering, and pagination.
- Test metrics with generated synthetic patterns/gradients/solid images.

### Acceptance criteria

- Indicators include blur/sharpness, exposure, contrast, blankness, and dimensions.
- Results include thresholds and an explicit thumbnail-only limitation.
- Dashboard displays candidates and explanations without changing existing routes/flows.

## 10 — Local classification

### Design

Start with explainable, deterministic local heuristics (dimensions/aspect ratio, edge density, grayscale/text-like structure, repeated meme layout signals). Keep `unknown` as the safe fallback. Do not use DINOv3 embeddings as labels. Represent model/version/evidence so a future optional local model can be added without migration pressure.

### Tasks

- Add configurable classifier and evidence schema.
- Incrementally classify only eligible thumbnails whose source hash or classifier version changed.
- Add category filters and summary counts.
- Test with generated synthetic patterns and fixtures.

### Acceptance criteria

- Categories cover personal photograph, screenshot, document, receipt/bill, meme, text-heavy, and unknown/other.
- Heuristic confidence is conservative; uncertain items remain unknown.
- No model downloads or network access are required.

## 11 — Best-photo recommendations

### Design

Rank eligible members of perceptual/similarity groups using quality indicators, resolution, and group similarity. Composition and face-quality evidence are omitted unless a suitable local model is already available and validated. Recommendations include a keep candidate, alternatives, factor breakdown, uncertainty, and override-ready fields; no member is marked unwanted automatically.

### Tasks

- Add deterministic ranking and explanation schema.
- Add dashboard group review, manual override, and uncertainty display.
- Test scoring and ties with synthetic records.

### Acceptance criteria

- Recommendations are advisory and explain component scores.
- Group members remain reviewable; no automatic deletion or unwanted designation.
- Missing/invalid quality evidence lowers confidence rather than inventing a score.

## 12 — Unified recommendations

### Design

Combine exact matches, perceptual groups, semantic similarity scores, quality, classification, and keep recommendations into paginated advisory review categories. Preserve clear distinctions between similarity score and duplicate probability; do not calculate or label similarity as probability. Store review decisions locally in a separate additive file and export user-selected decisions locally.

### Tasks

- Add unified recommendation builder and stable reason codes/evidence.
- Add read-only list/filter/pagination APIs and local review decision save/export APIs.
- Add dashboard overview, filters, sorting, side-by-side view, keep suggestions, selection controls, and review status.
- Test aggregation and decision persistence with temporary synthetic directories.

### Acceptance criteria

- Every item explains its inclusion with evidence and reason.
- Similarity fields remain labeled scores, not probabilities.
- Review selections and exports do not alter photos or delete local source data.
- Existing dashboard/API functionality remains compatible.

## Cross-milestone validation

- Use Node built-in test runner and generated images only.
- Run `node --check` for every modified JavaScript file and `npm test` for synthetic automated tests.
- Do not run `npm start`, browser automation, capture, or any analysis command against project data.
- Record exact commands, outcomes, limitations, and whether real-library validation is pending.
