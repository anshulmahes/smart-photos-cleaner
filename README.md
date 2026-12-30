# Smart Google Photos Cleaner MVP v1.0

Smart Google Photos Cleaner is a local-first assistant for reviewing a Google Photos library. It inventories thumbnail URLs, analyzes local thumbnails, and presents advisory recommendations for manual review. It never deletes, moves, or modifies Google Photos items.

## Features

- Local dashboard for inventory, thumbnail health, image analysis, and review queues.
- Chrome extension for scanning and recovering thumbnails through the user's existing Google Photos tab.
- Local SHA-256 exact matching and perceptual DCT near-duplicate grouping.
- Incremental DINOv3 semantic embeddings and cosine similarity using a local model cache.
- Thumbnail-derived sharpness, exposure, contrast, blankness, and resolution indicators.
- Explainable heuristic photo categories and advisory best-photo rankings.
- Local review decisions and JSON export.

Similarity scores are measures in an embedding space, not duplicate probabilities. Quality indicators describe thumbnails and do not prove the quality of original photographs. Classification and keep suggestions require human review.

## Requirements

- Windows with Node.js 20 or newer.
- Dependencies from `package-lock.json`.
- The configured DINOv3 model already cached locally if semantic analysis is needed. The application does not automatically download the model.
- Chrome and the unpacked extension for scanning or recovery. Recovery uses the existing Google Photos tab; it does not launch Playwright.

## Install and start

From PowerShell in the project folder:

```powershell
npm.cmd ci
npm.cmd start
```

Open `http://127.0.0.1:4317`. The server binds only to localhost.

To load the Chrome extension, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the project's `chrome-extension` folder. Keep Google Photos open in its existing tab. Full-library recovery requires explicit selection and confirmation in the extension.

## Testing

```powershell
npm.cmd test
```

Tests use synthetic images and isolated temporary data. They do not validate real-library classification accuracy, live recovery layout behavior, or real DINOv3 inference.

## Privacy and safety

- Photo processing and storage remain local. The dashboard does not upload photos or derived image content.
- Do not commit `data/`, `backup/`, `.browser-profile/`, model caches, local exports, or credentials. These paths and generated outputs are ignored by Git.
- Review decisions are advisory. No Google Photos deletion or modification feature exists.
- Semantic model loading is configured for local cache only.

See [RELEASE_NOTES_V1.0.md](RELEASE_NOTES_V1.0.md) for release limitations and the future enhancement backlog.
