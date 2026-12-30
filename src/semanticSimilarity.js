
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const EMBEDDING_DIR = path.join(ROOT, 'data', 'semantic-embeddings');
const RESULT_FILE = path.join(ROOT, 'data', 'semantic-similarity.json');

const DIMENSIONS = 384;
const DEFAULT_TOP_K = 10;

function loadEmbeddings(limit = 0, options = {}) {
  const embeddingDir = options.embeddingDir || EMBEDDING_DIR;
  const indexFile = options.indexFile || path.join(path.dirname(embeddingDir), 'semantic-index.json');
  if (!fs.existsSync(indexFile)) throw new Error('A current semantic eligibility index is required. Run incremental semantic analysis first.');
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  const eligible = new Set(index.eligibleEmbeddingFiles || []);
  const thumbnailDir = options.thumbnailDir || path.join(ROOT, 'data', 'thumbnails');
  const files = fs.readdirSync(embeddingDir)
    .filter(file => file.endsWith('.json') && eligible.has(file))
    .sort();

  const selected = limit > 0 ? files.slice(0, limit) : files;

  const records = [];

  for (const file of selected) {
    const record = JSON.parse(
      fs.readFileSync(path.join(embeddingDir, file), 'utf8')
    );

    if (
      !Array.isArray(record.embedding) ||
      record.embedding.length !== DIMENSIONS ||
      record.model !== index.model ||
      record.modelConfig !== index.modelConfig ||
      !/^[a-f0-9]{64}\.jpg$/.test(record.imageFile || '')
    ) {
      console.warn(`Skipping invalid embedding: ${file}`);
      continue;
    }

    const imagePath = path.join(thumbnailDir, record.imageFile);
    if (!fs.existsSync(imagePath)) continue;
    const currentHash = crypto.createHash('sha256').update(fs.readFileSync(imagePath)).digest('hex');
    if (currentHash !== record.sha256) continue;

    records.push({
      imageFile: record.imageFile,
      embedding: Float32Array.from(record.embedding)
    });
  }

  return records;
}

function cosineSimilarity(a, b) {
  let dot = 0;

  for (let i = 0; i < DIMENSIONS; i++) {
    dot += a[i] * b[i];
  }

  // Embeddings are already normalized.
  return dot;
}

async function createSimilarityResults(records, topK = DEFAULT_TOP_K, onProgress = () => {}) {
  const nearest = records.map(() => []);

  let comparisons = 0;

  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      const score = cosineSimilarity(
        records[i].embedding,
        records[j].embedding
      );

      comparisons++;

      const left = nearest[i];
      const right = nearest[j];

      if (left.length < topK || score > left[left.length - 1].score) {
        left.push({ index: j, score });
        left.sort((a, b) => b.score - a.score);

        if (left.length > topK) left.pop();
      }

      if (right.length < topK || score > right[right.length - 1].score) {
        right.push({ index: i, score });
        right.sort((a, b) => b.score - a.score);

        if (right.length > topK) right.pop();
      }
    }

    if ((i + 1) % 100 === 0 || i === records.length - 1) {
      console.log(
        `Compared ${i + 1}/${records.length} images | ` +
        `Pairs: ${comparisons.toLocaleString()}`
      );
    }
    if ((i + 1) % 25 === 0) {
      onProgress({ current: i + 1, total: records.length, comparisons, stage: 'Comparing cosine similarity scores' });
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  return {
    comparisons,
    images: records.map((record, index) => ({
      imageFile: record.imageFile,
      nearestMatches: nearest[index].map(match => ({
        imageFile: records[match.index].imageFile,
        similarity: Number(match.score.toFixed(6)),
        similarityPercent: Number((match.score * 100).toFixed(2))
      }))
    }))
  };
}

async function runSemanticSimilarity(options = {}) {
  const limit = options.limit ?? 0;
  const topK = options.topK ?? DEFAULT_TOP_K;

  console.log('Loading semantic embeddings...');

  const resultFile = options.resultFile || RESULT_FILE;
  const records = loadEmbeddings(limit, options);

  console.log(`Loaded ${records.length} valid embeddings.`);
  console.log('Starting cosine similarity comparison...');

  const result = await createSimilarityResults(records, topK, options.onProgress);

  const output = {
    generatedAt: new Date().toISOString(),
    model: 'onnx-community/dinov3-vits16-pretrain-lvd1689m-ONNX',
    dimensions: DIMENSIONS,
    metric: 'cosine similarity',
    topK,
    imageCount: records.length,
    comparisons: result.comparisons,
    images: result.images
  };

  const tempFile = `${resultFile}.tmp`;

  fs.writeFileSync(tempFile, JSON.stringify(output));
  fs.renameSync(tempFile, resultFile);

  console.log('\nSEMANTIC SIMILARITY COMPLETE');
  console.log({
    images: output.imageCount,
    comparisons: output.comparisons,
    topK,
    resultFile
  });

  return output;
}

module.exports = { runSemanticSimilarity };
