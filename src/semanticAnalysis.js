
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { inspectThumbnail } = require('./thumbnailQuality');

const MODEL_ID =
  'onnx-community/dinov3-vits16-pretrain-lvd1689m-ONNX';

const EMBEDDING_SIZE = 384;
const TOKEN_COUNT = 201;
const MODEL_CONFIG = 'q4-cls-384-v1';

const ROOT_DIR = path.join(__dirname, '..');
const THUMBNAIL_DIR = path.join(ROOT_DIR, 'data', 'thumbnails');
const MODEL_CACHE_DIR = path.join(ROOT_DIR, 'data', 'models');
const EMBEDDING_DIR = path.join(ROOT_DIR, 'data', 'semantic-embeddings');

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function normalizeVector(values) {
  let magnitudeSquared = 0;

  for (const value of values) {
    magnitudeSquared += value * value;
  }

  const magnitude = Math.sqrt(magnitudeSquared);

  if (!magnitude || !Number.isFinite(magnitude)) {
    throw new Error('Invalid embedding vector.');
  }

  return Array.from(values, value => value / magnitude);
}

async function loadExtractor() {
  const { pipeline, env } =
    await import('@huggingface/transformers');

  env.cacheDir = MODEL_CACHE_DIR;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;

  console.log('Loading DINOv3 from local model cache...');

  return pipeline(
    'image-feature-extraction',
    MODEL_ID,
    { dtype: 'q4' }
  );
}

async function createEmbedding(extractor, imagePath) {
  const output = await extractor(imagePath);

  if (
    output.dims.length !== 3 ||
    output.dims[0] !== 1 ||
    output.dims[1] !== TOKEN_COUNT ||
    output.dims[2] !== EMBEDDING_SIZE
  ) {
    throw new Error(
      `Unexpected model output dimensions: ${output.dims}`
    );
  }

  // First token = CLS/global image representation.
  const clsValues = output.data.slice(0, EMBEDDING_SIZE);

  return normalizeVector(clsValues);
}

async function runSemanticAnalysis(options = {}) {
  const limit = options.limit ?? 0;
  const onProgress = options.onProgress ?? (() => {});
  const thumbnailDir = options.thumbnailDir || THUMBNAIL_DIR;
  const embeddingDir = options.embeddingDir || EMBEDDING_DIR;
  const indexFile = options.indexFile || path.join(path.dirname(embeddingDir), 'semantic-index.json');
  const modelId = options.modelId || MODEL_ID;
  const modelConfig = options.modelConfig || MODEL_CONFIG;
  const extractor = options.extractor || null;

  fs.mkdirSync(embeddingDir, { recursive: true });

  let photos = options.photos;
  if (!photos) {
    const inventoryPath = options.inventoryPath || path.join(ROOT_DIR, 'data', 'photos.json');
    const inventory = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
    photos = inventory.photos || [];
  }
  const files = [];
  let invalid = 0;
  const seen = new Set();
  for (const photo of photos) {
    const file = photo.thumbnail;
    if (!file || !/^[a-f0-9]{64}\.jpg$/.test(file) || seen.has(file)) continue;
    const imagePath = path.join(thumbnailDir, file);
    if (!fs.existsSync(imagePath)) { invalid++; continue; }
    try {
      const quality = await inspectThumbnail(imagePath, options.qualityThresholds);
      if (!quality.valid) { invalid++; continue; }
      seen.add(file);
      files.push(file);
    } catch {
      invalid++;
    }
  }
  files.sort();

  const total = limit > 0
    ? Math.min(limit, files.length)
    : files.length;

  console.log(`Found ${files.length} local thumbnails.`);
  console.log(`This run will process up to ${total}.`);

  const activeExtractor = total > 0 ? (extractor || await loadExtractor()) : extractor;

  let processed = 0;
  let skipped = 0;
  let failed = 0;
  const eligibleEmbeddingFiles = [];
  const saveCheckpoint = (current, complete = false) => {
    const checkpoint = `${indexFile}.tmp`;
    fs.writeFileSync(checkpoint, JSON.stringify({
      generatedAt: new Date().toISOString(), model: modelId,
      modelConfig, eligibleEmbeddingFiles: [...eligibleEmbeddingFiles],
      current, total, failed, invalid, complete
    }, null, 2));
    fs.renameSync(checkpoint, indexFile);
  };

  for (let i = 0; i < total; i++) {
    const file = files[i];
    const imagePath = path.join(thumbnailDir, file);

    try {
      const imageBuffer = fs.readFileSync(imagePath);
      const imageHash = sha256(imageBuffer);
      const identity = sha256(Buffer.from(`${imageHash}|${modelId}|${modelConfig}`));
      const embeddingFilename = `${file}.${identity.slice(0, 20)}.json`;
      const embeddingPath = path.join(embeddingDir, embeddingFilename);

      // Reuse an existing embedding if its source image is unchanged.
      let canReuse = false;
      if (fs.existsSync(embeddingPath)) {
        try {
          const existing = JSON.parse(
            fs.readFileSync(embeddingPath, 'utf8')
          );

          if (
            existing.sha256 === imageHash &&
            existing.model === modelId &&
            existing.modelConfig === modelConfig &&
            existing.embedding?.length === EMBEDDING_SIZE
          ) {
            skipped++;
            eligibleEmbeddingFiles.push(embeddingFilename);
            canReuse = true;
          }
        } catch {
          // Invalid or incomplete checkpoint: regenerate it.
        }
      }

      if (!canReuse) {
        const embedding = await createEmbedding(activeExtractor, imagePath);

        const record = {
          imageFile: file,
          sha256: imageHash,
          model: modelId,
          modelConfig,
          dimensions: EMBEDDING_SIZE,
          representation: 'CLS token',
          embedding
        };

        const tempPath = `${embeddingPath}.tmp`;

        fs.writeFileSync(tempPath, JSON.stringify(record));

        fs.renameSync(tempPath, embeddingPath);

        processed++;
        eligibleEmbeddingFiles.push(embeddingFilename);
      }

      const progress = {
        current: i + 1,
        total,
        processed,
        skipped,
        failed,
        invalid,
        image: file
      };

      onProgress(progress);

      if ((i + 1) % 5 === 0 || i === total - 1) {
        console.log(
          `Progress ${i + 1}/${total} | ` +
          `Generated: ${processed} | ` +
          `Reused: ${skipped} | Failed: ${failed}`
        );
      }
    } catch (error) {
      failed++;

      console.error(`Failed: ${file}`);
      console.error(error.message);
    }
    onProgress({ current: i + 1, total, processed, skipped, failed, invalid, image: file, stage: 'Embedding progress' });
    saveCheckpoint(i + 1, i === total - 1);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    model: modelId,
    modelConfig,
    totalAvailable: files.length,
    selectedForRun: total,
    generated: processed,
    reused: skipped,
    failed,
    invalid,
    eligible: eligibleEmbeddingFiles.length,
    embeddingDirectory: embeddingDir
  };

  saveCheckpoint(total, true);

  console.log('\nSEMANTIC EMBEDDING RUN COMPLETE');
  console.log(summary);

  return summary;
}

module.exports = {
  runSemanticAnalysis,
  createEmbedding,
  normalizeVector
};
