
const crypto = require("crypto");
const sharp = require("sharp");
const express = require("express");
const path = require("path");
const fs = require("fs");
const { runImageAnalysis } = require("./imageAnalysis");
const { runSemanticAnalysis } = require("./semanticAnalysis");
const { runSemanticSimilarity } = require("./semanticSimilarity");
const { classifyIncrementally } = require("./classification");
const { buildRecommendations } = require("./recommendations");
const { DEFAULT_THRESHOLDS } = require("./thumbnailQuality");

const app = express();
const PORT = Number(process.env.PHOTO_CLEANER_PORT || 4317);

const DATA_DIR = process.env.PHOTO_CLEANER_DATA_DIR || path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "photos.json");
const ANALYSIS_FILE = path.join(DATA_DIR, "image-analysis.json");
const THUMBNAIL_DIR = path.join(DATA_DIR, "thumbnails");
const AUDIT_FILE = path.join(DATA_DIR, "thumbnail-audit.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(THUMBNAIL_DIR, { recursive: true });

app.use(express.json({ limit: "25mb" }));

// Chrome extension CORS support.
app.use((req, res, next) => {
  const origin = req.headers.origin || "";

  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use(express.static(path.join(__dirname, "..", "public")));

// ========================================
// INVENTORY MANAGEMENT
// ========================================

let photos = new Map();

try {
  if (fs.existsSync(DATA_FILE)) {
    const saved = JSON.parse(
      fs.readFileSync(DATA_FILE, "utf8")
    );

    for (const photo of saved.photos || []) {
      if (photo.url) {
        photos.set(photo.url, photo);
      }
    }
  }
} catch (error) {
  console.error(
    "Could not load photo inventory:",
    error.message
  );
}

function saveInventory() {
  const tempFile = DATA_FILE + ".tmp";

  const data = {
    updatedAt: new Date().toISOString(),
    totalUniqueUrls: photos.size,
    photos: Array.from(photos.values())
  };

  fs.writeFileSync(
    tempFile,
    JSON.stringify(data, null, 2)
  );

  fs.renameSync(tempFile, DATA_FILE);
}

// ========================================
// HEALTH CHECK
// ========================================

app.get("/api/health", (req, res) => {
  res.json({
    status: "running",
    service: "Smart Google Photos Cleaner",
    totalPhotos: photos.size
  });
});

// ========================================
// PHOTO INVENTORY API
// ========================================

app.post("/api/photos/batch", (req, res) => {
  const { scanId, photoUrls } = req.body || {};

  if (!Array.isArray(photoUrls)) {
    return res.status(400).json({
      error: "photoUrls must be an array"
    });
  }

  if (photoUrls.length > 250) {
    return res.status(400).json({
      error: "Maximum 250 URLs per batch"
    });
  }

  const now = new Date().toISOString();

  let added = 0;
  let updated = 0;

  for (const rawUrl of photoUrls) {
    if (typeof rawUrl !== "string") continue;

    try {
      const parsed = new URL(rawUrl);

      if (parsed.protocol !== "https:") continue;

      const url = parsed.href;
      const existing = photos.get(url);

      if (existing) {
        existing.lastSeenAt = now;
        existing.lastScanId = scanId || null;
        updated++;
      } else {
        photos.set(url, {
          url,
          firstSeenAt: now,
          lastSeenAt: now,
          firstScanId: scanId || null,
          lastScanId: scanId || null
        });

        added++;
      }
    } catch {
      // Ignore malformed URLs.
    }
  }

  try {
    saveInventory();

    res.json({
      success: true,
      received: photoUrls.length,
      added,
      alreadyKnown: updated,
      totalUniqueUrls: photos.size
    });

  } catch (error) {
    console.error(
      "Inventory save failed:",
      error.message
    );

    res.status(500).json({
      error: "Could not save photo inventory"
    });
  }
});

// ========================================
// THUMBNAIL QUALITY AUDIT
// ========================================

let auditFlags = new Map();

try {
  const audit = JSON.parse(
    fs.readFileSync(AUDIT_FILE, "utf8")
  );

  for (const item of audit.invalid || []) {
    auditFlags.set(
      item.filename,
      Date.parse(audit.generatedAt)
    );
  }

  console.log(
    `Loaded ${auditFlags.size} thumbnail audit flags.`
  );

} catch (error) {
  console.warn(
    "Thumbnail audit unavailable:",
    error.message
  );
}

function hasLocalThumbnail(photo) {
  if (!photo?.thumbnail) return false;

  if (!/^[a-f0-9]{64}\.jpg$/.test(photo.thumbnail)) {
    return false;
  }

  return fs.existsSync(
    path.join(THUMBNAIL_DIR, photo.thumbnail)
  );
}

function needsRecovery(photo) {
  if (!hasLocalThumbnail(photo)) {
    return true;
  }

  if (!auditFlags.has(photo.thumbnail)) {
    return false;
  }

  const updatedAt = Date.parse(
    photo.thumbnailUpdatedAt
  );

  const auditedAt = auditFlags.get(
    photo.thumbnail
  );

  return !(updatedAt > auditedAt);
}

async function validateCrop(buffer) {
  const image = sharp(buffer, {
    limitInputPixels: 4000000,
    failOn: "error"
  });

  const metadata = await image.metadata();

  if (metadata.format !== "jpeg") {
    return false;
  }

  const width = metadata.width || 0;
  const height = metadata.height || 0;

  if (width < 64 || height < 64) {
    return false;
  }

  const aspectRatio =
    Math.max(width, height) /
    Math.min(width, height);

  if (aspectRatio > 5) {
    return false;
  }

  const stats = await image.stats();

  const channels = stats.channels.slice(0, 3);

  const averageStdDev =
    channels.reduce(
      (sum, channel) => sum + channel.stdev,
      0
    ) / Math.max(1, channels.length);

  if (averageStdDev < 5) {
    return false;
  }

  return true;
}

// ========================================
// THUMBNAIL STORAGE AND RECOVERY
// ========================================

let thumbnailBatchBusy = false;

app.post("/api/thumbnails/batch", async (req, res) => {
  const { items } = req.body || {};

  if (!Array.isArray(items) || items.length > 10) {
    return res.status(400).json({
      error: "Maximum 10 thumbnail items allowed."
    });
  }

  if (thumbnailBatchBusy || analysisJob.running || semanticJob.running || classificationJob.running) {
    return res.status(409).json({
      error: "Another thumbnail or analysis job is running"
    });
  }

  thumbnailBatchBusy = true;

  const acceptedUrls = [];

  let saved = 0;
  let matched = 0;
  let repaired = 0;
  let unmatched = 0;
  let rejected = 0;
  const seenUrls = new Set();

  try {
    for (const item of items) {
      if (
        typeof item?.url !== "string" ||
        typeof item?.dataUrl !== "string"
      ) {
        rejected++;
        continue;
      }

      let parsed;

      try {
        parsed = new URL(item.url);
      } catch {
        rejected++;
        continue;
      }

      if (
        parsed.protocol !== "https:" ||
        parsed.hostname !==
          "photos.fife.usercontent.google.com"
      ) {
        rejected++;
        continue;
      }

      const photo = photos.get(parsed.href);

      if (!photo) {
        unmatched++;
        continue;
      }

      // A URL may be present more than once in a submitted batch.
      if (seenUrls.has(parsed.href)) continue;
      seenUrls.add(parsed.href);

      const match = item.dataUrl.match(
        /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/
      );

      if (!match) { rejected++; continue; }

      const buffer = Buffer.from(
        match[1],
        "base64"
      );

      if (
        buffer.length === 0 ||
        buffer.length > 2 * 1024 * 1024
      ) {
        rejected++;
        continue;
      }

      const hadExistingThumbnail = hasLocalThumbnail(photo);

      // Protect existing usable thumbnails.
      if (!needsRecovery(photo)) {
        acceptedUrls.push(parsed.href);
        continue;
      }

      // Validate the new thumbnail before saving.
      try {
        const valid = await validateCrop(buffer);

        if (!valid) {
          rejected++;
          continue;
        }

      } catch {
        rejected++;
        continue;
      }

      const filename =
        crypto.createHash("sha256")
          .update(parsed.href)
          .digest("hex") + ".jpg";

      const filePath = path.join(
        THUMBNAIL_DIR,
        filename
      );

      // Save through a temporary file.
      const tempFile = filePath + ".tmp";

      fs.writeFileSync(tempFile, buffer);
      fs.renameSync(tempFile, filePath);

      photo.thumbnail = filename;
      photo.thumbnailUpdatedAt =
        new Date().toISOString();

      matched++;
      saved++;
      if (hadExistingThumbnail) repaired++;

      acceptedUrls.push(parsed.href);
    }

    if (saved > 0) {
      saveInventory();
    }

    res.json({
      success: true,
      received: items.length,
      matched,
      saved,
      repaired,
      unmatched,
      rejected,
      acceptedUrls
    });

  } catch (error) {
    console.error(
      "Thumbnail storage failed:",
      error.message
    );

    res.status(500).json({
      error: "Could not save thumbnails."
    });

  } finally {
    thumbnailBatchBusy = false;
  }
});

// ========================================
// THUMBNAIL COVERAGE STATISTICS
// ========================================

app.get("/api/thumbnails/stats", (req, res) => {
  let captured = 0;
  let missing = 0;
  let broken = 0;

  for (const photo of photos.values()) {
    if (hasLocalThumbnail(photo)) {
      captured++;
    } else {
      missing++;

      if (photo.thumbnail) {
        broken++;
      }
    }
  }

  res.setHeader("Cache-Control", "no-store");

  res.json({
    total: photos.size,
    captured,
    missing,
    broken,
    coveragePercent: photos.size
      ? Number(
          (captured / photos.size * 100)
            .toFixed(2)
        )
      : 0
  });
});

// ========================================
// SMART THUMBNAIL RECOVERY API
// ========================================

app.get("/api/thumbnails/recovery", (req, res) => {
  const targets = Array.from(
    photos.values()
  ).filter(needsRecovery);

  const missing = targets.filter(
    photo => !hasLocalThumbnail(photo)
  ).length;

  const flagged = targets.filter(
    hasLocalThumbnail
  ).length;

  res.setHeader("Cache-Control", "no-store");

  res.json({
    total: targets.length,
    missing,
    flagged,
    urls: targets.map(photo => photo.url)
  });
});

// Existing missing-thumbnail API.
app.get("/api/thumbnails/missing", (req, res) => {
  const limit = Math.min(
    Math.max(
      Number.parseInt(req.query.limit, 10) || 100,
      1
    ),
    250
  );

  const offset = Math.max(
    Number.parseInt(req.query.offset, 10) || 0,
    0
  );

  const missingPhotos = Array.from(photos.values())
    .filter(photo => !hasLocalThumbnail(photo))
    .sort((a, b) =>
      (b.lastSeenAt || "").localeCompare(
        a.lastSeenAt || ""
      )
    );

  res.setHeader("Cache-Control", "no-store");

  res.json({
    totalMissing: missingPhotos.length,
    limit,
    offset,
    photos: missingPhotos
      .slice(offset, offset + limit)
      .map(photo => ({
        url: photo.url,
        lastSeenAt: photo.lastSeenAt || null
      }))
  });
});

// ========================================
// LOCAL IMAGE ANALYSIS
// ========================================

let analysisResult = null;
let semanticJob = {
  running: false,
  stage: "Not started",
  current: 0,
  total: 0,
  processed: 0,
  skipped: 0,
  failed: 0,
  invalid: 0,
  error: null
};

let classificationJob = { running: false, stage: "Not started", current: 0, total: 0, error: null };

let analysisJob = {
  running: false,
  stage: "Not started",
  processed: 0,
  total: 0,
  error: null
};

try {
  if (fs.existsSync(ANALYSIS_FILE)) {
    analysisResult = JSON.parse(
      fs.readFileSync(ANALYSIS_FILE, "utf8")
    );
  }

} catch (error) {
  console.error(
    "Could not load previous image analysis:",
    error.message
  );
}

app.post("/api/analysis/run", (req, res) => {
  if (analysisJob.running || semanticJob.running || classificationJob.running || thumbnailBatchBusy) {
    return res.status(409).json({
      error: "Image analysis or thumbnail upload is already running."
    });
  }

  const requestedThresholds = req.body?.qualityThresholds;
  if (requestedThresholds !== undefined &&
      (!requestedThresholds || typeof requestedThresholds !== "object" || Array.isArray(requestedThresholds) ||
       Object.entries(requestedThresholds).some(([key, value]) =>
         !Object.hasOwn(DEFAULT_THRESHOLDS, key) || !Number.isFinite(value) || value < 0 || value > 10000))) {
    return res.status(400).json({ error: "qualityThresholds contains an unsupported or invalid value." });
  }
  const qualityThresholds = requestedThresholds
    ? { ...DEFAULT_THRESHOLDS, ...requestedThresholds }
    : DEFAULT_THRESHOLDS;

  analysisJob = {
    running: true,
    stage: "Starting",
    processed: 0,
    total: 0,
    error: null
  };

  res.json({
    success: true,
    message: "Image analysis started."
  });

  setImmediate(async () => {
    try {
      const result = await runImageAnalysis(
        Array.from(photos.values()),
        THUMBNAIL_DIR,
        progress => {
          analysisJob = {
            ...analysisJob,
            ...progress,
            running: true
          };
        },
        { qualityThresholds }
      );

      const tempFile = ANALYSIS_FILE + ".tmp";

      fs.writeFileSync(
        tempFile,
        JSON.stringify(result, null, 2)
      );

      fs.renameSync(tempFile, ANALYSIS_FILE);

      analysisResult = result;

      analysisJob = {
        running: false,
        stage: "Completed",
        processed: result.summary.analyzed,
        total: result.summary.availableThumbnails,
        error: null,
        summary: result.summary
      };

      console.log(
        "Image analysis completed:",
        result.summary
      );

    } catch (error) {
      console.error(
        "Image analysis failed:",
        error
      );

      analysisJob = {
        ...analysisJob,
        running: false,
        stage: "Failed",
        error: error.message
      };
    }
  });
});

// Incremental local semantic embeddings and similarity results.
app.post("/api/semantic-analysis/run", (req, res) => {
  if (analysisJob.running || semanticJob.running || classificationJob.running || thumbnailBatchBusy) {
    return res.status(409).json({ error: "Another analysis or thumbnail job is running." });
  }
  semanticJob = { running: true, stage: "Starting", current: 0, total: 0, processed: 0, skipped: 0, failed: 0, invalid: 0, error: null };
  res.json({ success: true, message: "Incremental semantic analysis started." });
  setImmediate(async () => {
    try {
      await runSemanticAnalysis({
        photos: Array.from(photos.values()),
        onProgress: progress => { semanticJob = { ...semanticJob, ...progress, running: true }; }
      });
      semanticJob = { ...semanticJob, stage: "Building similarity scores", running: true };
      const result = await runSemanticSimilarity({
        onProgress: progress => { semanticJob = { ...semanticJob, ...progress, running: true }; }
      });
      semanticJob = { ...semanticJob, running: false, stage: "Completed", current: result.imageCount, total: result.imageCount, error: null };
    } catch (error) {
      semanticJob = { ...semanticJob, running: false, stage: "Failed", error: error.message };
      console.error("Semantic analysis failed:", error.message);
    }
  });
});

app.get("/api/semantic-analysis/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(semanticJob);
});

app.post("/api/classification/run", (req, res) => {
  if (analysisJob.running || semanticJob.running || classificationJob.running || thumbnailBatchBusy) {
    return res.status(409).json({ error: "Another analysis or thumbnail job is running." });
  }
  if (!analysisResult?.records) {
    return res.status(409).json({ error: "Run eligible thumbnail analysis before classification." });
  }
  classificationJob = { running: true, stage: "Classifying eligible thumbnails", current: 0, total: analysisResult.records.length, error: null };
  res.json({ success: true, message: "Local classification started." });
  setImmediate(async () => {
    try {
      const result = await classifyIncrementally(analysisResult.records, {
        onProgress: progress => { classificationJob = { ...classificationJob, ...progress, running: true }; }
      });
      const file = path.join(DATA_DIR, "classifications.json");
      const temp = `${file}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(result, null, 2));
      fs.renameSync(temp, file);
      classificationJob = { running: false, stage: "Completed", current: result.total, total: result.total, classified: result.classified, reused: result.reused, failed: result.failed, error: null };
    } catch (error) {
      classificationJob = { ...classificationJob, running: false, stage: "Failed", error: error.message };
    }
  });
});

app.get("/api/classification/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(classificationJob);
});

app.get("/api/classification/results", (req, res) => {
  const file = path.join(DATA_DIR, "classifications.json");
  if (!fs.existsSync(file)) return res.status(404).json({ error: "Classification results are not available." });
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(file);
});

app.get("/api/analysis/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(analysisJob);
});

app.get("/api/analysis/results", (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  if (!analysisResult) {
    return res.status(404).json({
      error: "No image analysis results available yet."
    });
  }

  res.json(analysisResult);
});

// ========================================
// SERVE LOCAL THUMBNAILS
// ========================================

app.get("/api/thumbnails/:filename", (req, res) => {
  const filename = req.params.filename;

  if (!/^[a-f0-9]{64}\.jpg$/.test(filename)) {
    return res.sendStatus(400);
  }

  const filePath = path.join(
    THUMBNAIL_DIR,
    filename
  );

  res.setHeader("Cache-Control", "no-store");

  res.sendFile(filePath, error => {
    if (error && !res.headersSent) {
      res.sendStatus(404);
    }
  });
});

// ========================================
// INVENTORY DASHBOARD
// ========================================

app.get("/api/photos/stats", (req, res) => {
  res.json({
    totalUniqueUrls: photos.size,
    updatedAt: new Date().toISOString()
  });
});

// Read-only dashboard summary derived from local inventory and saved analysis.
app.get("/api/dashboard/summary", (req, res) => {
  let captured = 0;
  let missing = 0;
  let invalid = 0;
  for (const photo of photos.values()) {
    if (!hasLocalThumbnail(photo)) { missing++; continue; }
    captured++;
    if (needsRecovery(photo)) invalid++;
  }
  const valid = Math.max(0, captured - invalid);
  let analysisCoverage = 0;
  try {
    const analysis = fs.existsSync(ANALYSIS_FILE) ? JSON.parse(fs.readFileSync(ANALYSIS_FILE, "utf8")) : null;
    analysisCoverage = Math.min(photos.size, analysis?.records?.length || 0);
  } catch {}
  let categoryCounts = {};
  let reviewed = 0;
  let pending = 0;
  try {
    const recommendation = fs.existsSync(RECOMMENDATION_FILE) ? JSON.parse(fs.readFileSync(RECOMMENDATION_FILE, "utf8")) : { entries: [] };
    const decisions = fs.existsSync(REVIEW_FILE) ? JSON.parse(fs.readFileSync(REVIEW_FILE, "utf8")).decisions || {} : {};
    const decisionKeys = new Set(Object.keys(decisions));
    categoryCounts = { ...(recommendation.categoryCounts || {}), quality_blur_candidates: 0, quality_exposure_candidates: 0 };
    for (const entry of recommendation.entries || []) {
      if (entry.category === "low_quality_candidates") {
        if (entry.details?.indicators?.includes("blur")) categoryCounts.quality_blur_candidates++;
        if (entry.details?.indicators?.some(indicator => ["underexposed", "overexposed"].includes(indicator))) categoryCounts.quality_exposure_candidates++;
      }
      const photoDecisionExists = (entry.files || []).some(file => decisionKeys.has(`${entry.id}:${file}`));
      const status = decisions[entry.id]?.status || (photoDecisionExists ? "reviewed" : entry.reviewStatus) || "unreviewed";
      if (status === "unreviewed") pending++; else reviewed++;
    }
  } catch {}
  res.setHeader("Cache-Control", "no-store");
  res.json({
    inventory: { total: photos.size },
    thumbnails: { captured, valid, invalid, missing, coveragePercent: photos.size ? Number((captured / photos.size * 100).toFixed(2)) : 0 },
    analysis: { covered: analysisCoverage, total: photos.size, coveragePercent: photos.size ? Number((analysisCoverage / photos.size * 100).toFixed(2)) : 0 },
    recommendations: { categoryCounts, reviewed, pending, total: reviewed + pending }
  });
});

app.get("/api/photos", (req, res) => {
  const limit = Math.min(
    Math.max(
      Number.parseInt(req.query.limit, 10) || 60,
      1
    ),
    100
  );

  const offset = Math.max(
    Number.parseInt(req.query.offset, 10) || 0,
    0
  );

  const allPhotos = Array.from(photos.values())
    .sort((a, b) => {
      const aHasThumbnail = a.thumbnail ? 1 : 0;
      const bHasThumbnail = b.thumbnail ? 1 : 0;

      if (aHasThumbnail !== bHasThumbnail) {
        return bHasThumbnail - aHasThumbnail;
      }

      return (b.lastSeenAt || "").localeCompare(
        a.lastSeenAt || ""
      );
    });

  res.setHeader("Cache-Control", "no-store");

  res.json({
    total: allPhotos.length,
    limit,
    offset,
    photos: allPhotos.slice(
      offset,
      offset + limit
    )
  });
});

// ========================================
// SEMANTIC SIMILARITY API
// ========================================

app.get("/api/semantic-analysis/results", (req, res) => {
  const resultFile = path.join(
    DATA_DIR,
    "semantic-similarity.json"
  );

  try {
    if (!fs.existsSync(resultFile)) {
      return res.status(404).json({
        error: "Semantic analysis results not found"
      });
    }

    const result = JSON.parse(
      fs.readFileSync(resultFile, "utf8")
    );

    const threshold = Number(
      req.query.threshold ?? 0.85
    );

    if (
      !Number.isFinite(threshold) ||
      threshold < -1 ||
      threshold > 1
    ) {
      return res.status(400).json({
        error: "Invalid similarity threshold"
      });
    }

    const uniquePairs = new Map();

    for (const image of result.images) {
      for (const match of image.nearestMatches) {
        if (match.similarity < threshold) {
          continue;
        }

        if (image.imageFile === match.imageFile) {
          continue;
        }

        const key = [
          image.imageFile,
          match.imageFile
        ].sort().join("|");

        const existing = uniquePairs.get(key);

        if (
          !existing ||
          match.similarity > existing.similarity
        ) {
          uniquePairs.set(key, {
            imageA: image.imageFile,
            imageB: match.imageFile,
            similarity: match.similarity
          });
        }
      }
    }

    const pairs = Array.from(uniquePairs.values())
      .sort((a, b) =>
        b.similarity - a.similarity
      );

    const requestedLimit = Number(
      req.query.limit ?? 20
    );

    const requestedOffset = Number(
      req.query.offset ?? 0
    );

    const limit = Number.isFinite(requestedLimit)
      ? Math.min(
          100,
          Math.max(1, Math.floor(requestedLimit))
        )
      : 20;

    const offset = Number.isFinite(requestedOffset)
      ? Math.max(0, Math.floor(requestedOffset))
      : 0;

    res.setHeader("Cache-Control", "no-store");

    res.json({
      generatedAt: result.generatedAt,
      model: result.model,
      imageCount: result.imageCount,
      comparisons: result.comparisons,
      threshold,
      totalPairs: pairs.length,
      limit,
      offset,
      pairs: pairs.slice(offset, offset + limit)
    });

  } catch (error) {
    console.error(
      "Semantic results error:",
      error
    );

    res.status(500).json({
      error: error.message
    });
  }
});

// ========================================
// ADVISORY REVIEW RECOMMENDATIONS
// ========================================

const RECOMMENDATION_FILE = path.join(DATA_DIR, "recommendations.json");
const REVIEW_FILE = path.join(DATA_DIR, "review-decisions.json");

app.post("/api/recommendations/rebuild", (req, res) => {
  try {
    const readJson = (file, fallback) => fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, "utf8"))
      : fallback;
    const threshold = Number(req.body?.semanticThreshold ?? 0.9);
    if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
      return res.status(400).json({ error: "Invalid similarity threshold." });
    }
    const analysis = readJson(ANALYSIS_FILE, null);
    if (!analysis) return res.status(409).json({ error: "Image analysis results are required." });
    const semantic = readJson(path.join(DATA_DIR, "semantic-similarity.json"), { images: [] });
    const classifications = readJson(path.join(DATA_DIR, "classifications.json"), { results: [] });
    const result = buildRecommendations({ analysis, semantic, classifications: classifications.results || [], semanticThreshold: threshold });
    const temp = `${RECOMMENDATION_FILE}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(result, null, 2));
    fs.renameSync(temp, RECOMMENDATION_FILE);
    res.json({ success: true, total: result.total, categoryCounts: result.categoryCounts, generatedAt: result.generatedAt });
  } catch (error) {
    res.status(500).json({ error: "Could not build recommendations." });
  }
});

app.get("/api/recommendations", (req, res) => {
  if (!fs.existsSync(RECOMMENDATION_FILE)) return res.status(404).json({ error: "Recommendations have not been built." });
  try {
    const result = JSON.parse(fs.readFileSync(RECOMMENDATION_FILE, "utf8"));
    const decisions = fs.existsSync(REVIEW_FILE)
      ? JSON.parse(fs.readFileSync(REVIEW_FILE, "utf8")).decisions || {}
      : {};
    const category = String(req.query.category || "all");
    const status = String(req.query.status || "all");
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const requestedCategories = category.split(",").filter(Boolean);
    const requestedQuality = String(req.query.quality || "");
    const entries = result.entries.map(entry => ({
      ...entry,
      reviewDecision: decisions[entry.id] || null,
      photoDecisions: Object.fromEntries((entry.files || []).map(file => [file, decisions[`${entry.id}:${file}`] || null])),
      reviewStatus: decisions[entry.id]?.status || entry.reviewStatus
    })).filter(entry => (category === "all" || requestedCategories.includes(entry.category)) &&
      (status === "all" || entry.reviewStatus === status) &&
      (!requestedQuality || (entry.details?.indicators || []).some(indicator => requestedQuality === "exposure" ? ["underexposed", "overexposed"].includes(indicator) : indicator === requestedQuality)));
    res.setHeader("Cache-Control", "no-store");
    res.json({ generatedAt: result.generatedAt, total: entries.length, limit, offset,
      categoryCounts: result.categoryCounts, entries: entries.slice(offset, offset + limit),
      similarityLabel: result.similarityLabel, advisory: true });
  } catch {
    res.status(500).json({ error: "Could not load recommendations." });
  }
});

app.post("/api/review-decisions", (req, res) => {
  const incoming = req.body?.decisions;
  if (!Array.isArray(incoming) || incoming.length > 500) {
    return res.status(400).json({ error: "decisions must be an array of at most 500 entries." });
  }
  const allowedStatuses = new Set(["unreviewed", "keep", "cleanup_candidate", "reviewed", "manual_review", "dismissed"]);
  let prior = { decisions: {} };
  try {
    if (fs.existsSync(REVIEW_FILE)) prior = JSON.parse(fs.readFileSync(REVIEW_FILE, "utf8"));
  } catch {
    return res.status(500).json({ error: "Existing review decisions could not be read; no changes saved." });
  }
  const decisions = { ...(prior.decisions || {}) };
  let currentRecommendationIds = new Map();
  try {
    const current = JSON.parse(fs.readFileSync(RECOMMENDATION_FILE, "utf8"));
    currentRecommendationIds = new Map((current.entries || []).map(entry => [entry.id, entry]));
  } catch {
    return res.status(409).json({ error: "Build current recommendations before saving review decisions." });
  }
  for (const item of incoming) {
    if (typeof item?.recommendationId !== "string" || !/^[a-f0-9]{20}$/.test(item.recommendationId) ||
        !allowedStatuses.has(item.status) || typeof item.selected !== "boolean") {
      return res.status(400).json({ error: "Each decision needs a valid recommendationId, status, and selected value." });
    }
    if (!currentRecommendationIds.has(item.recommendationId)) {
      return res.status(400).json({ error: "Review decision references a recommendation that does not exist in the current results." });
    }
    let decisionKey = item.recommendationId;
    if (item.imageFile !== undefined) {
      const recommendation = currentRecommendationIds.get(item.recommendationId);
      if (typeof item.imageFile !== "string" || !recommendation?.files?.includes(item.imageFile)) {
        return res.status(400).json({ error: "Photo decision must reference a photo in the current recommendation group." });
      }
      decisionKey = `${item.recommendationId}:${item.imageFile}`;
    }
    decisions[decisionKey] = {
      recommendationId: item.recommendationId,
      ...(item.imageFile ? { imageFile: item.imageFile } : {}),
      status: item.status,
      selected: item.selected,
      updatedAt: new Date().toISOString()
    };
  }
  const temp = `${REVIEW_FILE}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ updatedAt: new Date().toISOString(), decisions }, null, 2));
  fs.renameSync(temp, REVIEW_FILE);
  res.json({ success: true, saved: incoming.length, totalDecisions: Object.keys(decisions).length });
});

app.get("/api/review-decisions/export", (req, res) => {
  const data = fs.existsSync(REVIEW_FILE)
    ? JSON.parse(fs.readFileSync(REVIEW_FILE, "utf8"))
    : { updatedAt: null, decisions: {} };
  res.setHeader("Cache-Control", "no-store");
  res.json({ exportedAt: new Date().toISOString(), ...data, localOnly: true });
});

// ========================================
// START LOCAL SERVER
// ========================================

function startServer(port = PORT) {
  const server = app.listen(port, "127.0.0.1", () => {
    console.log(`Smart Google Photos Cleaner running at http://127.0.0.1:${server.address().port}`);
    console.log("Smart thumbnail recovery enabled.");
    console.log("Local-only server. No photo deletion is implemented.");
  });
  return server;
}

if (require.main === module) startServer();

module.exports = { app, startServer };
