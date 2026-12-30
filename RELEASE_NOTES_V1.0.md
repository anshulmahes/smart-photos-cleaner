# Smart Google Photos Cleaner MVP v1.0

## Release summary

Smart Google Photos Cleaner v1.0 is a local-first photo library review assistant. It organizes local inventory and thumbnail coverage, presents saved image and semantic analysis, and records user review decisions. It does not delete, move, or modify Google Photos items.

## Implemented features

- Local dashboard with responsive navigation, library overview, dynamic inventory and thumbnail statistics, analysis coverage, and recommendation counts.
- Paginated all-photo grid, responsive recommendation group review, lazy thumbnail loading, enlarged local previews, and expandable technical details.
- Local thumbnail recovery through the Chrome extension using the existing Google Photos tab, with test/full modes, configurable test viewport limits, capture diagnostics, and server-reconciled remaining counts.
- Local exact-match SHA-256 analysis and perceptual DCT near-duplicate grouping.
- Incremental, quality-gated DINOv3 semantic embeddings and cosine similarity, using the configured local model cache.
- Thumbnail-derived blur, exposure, contrast, blankness, and resolution indicators.
- Explainable local heuristic classification for photo, screenshot, document, receipt, meme, and text-heavy categories, with an unknown fallback.
- Advisory best-photo ranking and combined recommendation queues.
- Per-group and per-photo review decisions, local decision export, and safeguards for layout-sensitive screenshot/document groups.
- Local-only processing and storage; no Google Photos deletion action.

## Launch instructions

From the project folder in PowerShell:

```powershell
npm.cmd start
```

Open `http://127.0.0.1:4317` in a browser. To use thumbnail recovery, load the unpacked Chrome extension from `chrome-extension/` and use the existing Google Photos tab. Full recovery remains an explicit user action.

The local DINOv3 model must already be present in the configured cache for semantic analysis. The application does not download it automatically.

## Validation and known limitations

- **Visual browser validation passed**, as recorded for the MVP release.
- Decision persistence and local export still require confirmation during normal usage.
- Automated synthetic tests pass, but live recovery behavior, performance on the full library, real-library classification accuracy, and semantic inference quality have limitations that require user review.
- Semantic similarity remains pairwise and can be slow on a large library. Similarity scores are not duplicate probabilities.
- Classification uses deterministic heuristics, not a trained category model. Quality indicators describe thumbnails and do not establish original-photo quality.
- Layout-sensitive groups require manual review. Recommendations are advisory and never trigger deletion.

## Future enhancement backlog

These items are not part of v1.0 and are not started by this release checkpoint:

- Confirm saved review decisions and exported files during ordinary dashboard use.
- Improve recommendation browsing and comparison after MVP feedback.
- Measure analysis performance on representative user-approved samples and optimize only where needed.
- Calibrate quality and classification heuristics with user-reviewed examples.
- Validate thumbnail recovery in the existing Chrome tab before considering a full-library pass.
- Consider later user preference learning and review workflow milestones only after separate authorization.

## Release checkpoint contents

`backup/mvp-v1.0/` contains the application source, frontend, Chrome extension, tests, package manifests, README, project guidance, and project status. Model caches, thumbnails, embeddings, and other production data are excluded.
