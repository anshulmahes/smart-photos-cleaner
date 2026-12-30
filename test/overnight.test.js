const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const sharp = require('sharp');
const { inspectThumbnail } = require('../src/thumbnailQuality');
const { runSemanticAnalysis } = require('../src/semanticAnalysis');
const { runSemanticSimilarity } = require('../src/semanticSimilarity');
const { classifyQuality, classifyIncrementally } = require('../src/classification');
const { bestPhoto, buildRecommendations } = require('../src/recommendations');

async function syntheticJpeg(variant = 0) {
  const width = 128;
  const height = 128;
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = ((Math.floor(x / 8) + Math.floor(y / 8) + variant) % 2) ? 220 : 30;
      const index = (y * width + x) * 3;
      data[index] = value;
      data[index + 1] = Math.min(255, value + (variant ? 20 : 0));
      data[index + 2] = Math.max(0, value - (variant ? 15 : 0));
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'smart-photos-synthetic-'));
}

test('thumbnail quality detects synthetic blank and textured samples', async () => {
  const blank = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#777777' } }).jpeg().toBuffer();
  const textured = await syntheticJpeg();
  const blankResult = await inspectThumbnail(blank);
  const texturedResult = await inspectThumbnail(textured);
  assert.equal(blankResult.indicators.nearBlank, true);
  assert.equal(blankResult.valid, false);
  assert.equal(texturedResult.width, 128);
  assert.ok(texturedResult.sharpnessVariance > blankResult.sharpnessVariance);
  assert.match(texturedResult.scope, /Thumbnail-derived/);
});

test('semantic analysis checkpoints incremental synthetic embeddings and preserves old versions', async () => {
  const root = makeTempDir();
  try {
    const thumbnails = path.join(root, 'thumbnails');
    const embeddings = path.join(root, 'embeddings');
    fs.mkdirSync(thumbnails);
    const file = `${crypto.createHash('sha256').update('synthetic-one').digest('hex')}.jpg`;
    fs.writeFileSync(path.join(thumbnails, file), await syntheticJpeg());
    let extractorCalls = 0;
    const extractor = async () => {
      extractorCalls++;
      const data = new Float32Array(201 * 384);
      data[0] = 1;
      return { dims: [1, 201, 384], data };
    };
    const options = { thumbnailDir: thumbnails, embeddingDir: embeddings, indexFile: path.join(root, 'semantic-index.json'), photos: [{ thumbnail: file }], extractor, modelId: 'synthetic-model', modelConfig: 'test-v1' };
    const first = await runSemanticAnalysis(options);
    const second = await runSemanticAnalysis(options);
    assert.equal(first.generated, 1);
    assert.equal(second.reused, 1);
    assert.equal(extractorCalls, 1);
    assert.equal(JSON.parse(fs.readFileSync(options.indexFile, 'utf8')).eligibleEmbeddingFiles.length, 1);
    const changedFile = `${crypto.createHash('sha256').update('synthetic-two').digest('hex')}.jpg`;
    fs.writeFileSync(path.join(thumbnails, changedFile), await syntheticJpeg(1));
    options.photos = [{ thumbnail: changedFile }];
    const third = await runSemanticAnalysis(options);
    assert.equal(third.generated, 1);
    assert.equal(fs.readdirSync(embeddings).filter(name => name.endsWith('.json')).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('semantic similarity ignores embeddings absent from the current eligible index', async () => {
  const root = makeTempDir();
  try {
    const embeddings = path.join(root, 'embeddings');
    const thumbnails = path.join(root, 'thumbnails');
    fs.mkdirSync(embeddings);
    fs.mkdirSync(thumbnails);
    const good = 'a'.repeat(64) + '.jpg.' + '1'.repeat(20) + '.json';
    const stale = 'b'.repeat(64) + '.jpg.' + '2'.repeat(20) + '.json';
    const embedding = Array.from({ length: 384 }, (_, index) => index === 0 ? 1 : 0);
    for (const [name, imageFile] of [[good, 'a'.repeat(64) + '.jpg'], [stale, 'b'.repeat(64) + '.jpg']]) {
      const source = Buffer.from(`synthetic ${imageFile}`);
      fs.writeFileSync(path.join(thumbnails, imageFile), source);
      fs.writeFileSync(path.join(embeddings, name), JSON.stringify({ imageFile, embedding, sha256: crypto.createHash('sha256').update(source).digest('hex'), model: 'synthetic-model', modelConfig: 'test-v1' }));
    }
    const indexFile = path.join(root, 'semantic-index.json');
    fs.writeFileSync(indexFile, JSON.stringify({ eligibleEmbeddingFiles: [good], model: 'synthetic-model', modelConfig: 'test-v1' }));
    const result = await runSemanticSimilarity({ embeddingDir: embeddings, thumbnailDir: thumbnails, indexFile, resultFile: path.join(root, 'result.json') });
    assert.equal(result.imageCount, 1);
    assert.equal(result.comparisons, 0);
    fs.writeFileSync(path.join(thumbnails, 'a'.repeat(64) + '.jpg'), Buffer.from('changed synthetic source'));
    const staleResult = await runSemanticSimilarity({ embeddingDir: embeddings, thumbnailDir: thumbnails, indexFile, resultFile: path.join(root, 'stale-result.json') });
    assert.equal(staleResult.imageCount, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('classification is incremental and recommendation scores remain advisory', async () => {
  const root = makeTempDir();
  try {
  const unknown = classifyQuality({ width: 100, height: 100, edgeDensity: 0.03, colorfulness: 4 });
  assert.equal(unknown.category, 'other_or_unknown');
  const assets = [{ thumbnail: 'c'.repeat(64) + '.jpg', sha256: 'source-hash', quality: { width: 100, height: 100, edgeDensity: 0.03, colorfulness: 4 } }];
  const firstClassification = await classifyIncrementally(assets, { outputDir: root });
  const secondClassification = await classifyIncrementally(assets, { outputDir: root });
  assert.equal(firstClassification.classified, 1);
  assert.equal(secondClassification.reused, 1);
  const keep = bestPhoto([
    { thumbnail: 'small.jpg', quality: { qualityScore: 30, width: 100, height: 100 } },
    { thumbnail: 'better.jpg', quality: { qualityScore: 75, width: 600, height: 500 } }
  ], new Map());
  assert.equal(keep.recommendedKeep, 'better.jpg');
  assert.equal(keep.advisory, true);
  const recommendations = buildRecommendations({ semantic: { images: [{ imageFile: 'a.jpg', nearestMatches: [{ imageFile: 'b.jpg', similarity: 0.96 }] }] } });
  assert.match(recommendations.similarityLabel, /not duplicate probabilities/);
  assert.equal(recommendations.entries[0].advisory, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capture mode supports configured test limits and preserves uncapped full mode with bounded retries', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'chrome-extension', 'capture-mode.js'), 'utf8');
  const load = search => {
    const context = { window: { location: { search } }, URLSearchParams };
    vm.runInNewContext(source, context);
    return context.window;
  };
  const testMode = load('?mode=test');
  const limit50 = load('?mode=test&limit=50');
  const limit100 = load('?mode=test&limit=100');
  const limit200 = load('?mode=test&limit=200');
  const invalidLimit = load('?mode=test&limit=25');
  const fullMode = load('?mode=full');
  assert.equal(testMode.captureSettings.viewportLimit, 20);
  assert.equal(testMode.captureSettings.testViewportLimit, 20);
  assert.equal(limit50.captureSettings.viewportLimit, 50);
  assert.equal(limit100.captureSettings.viewportLimit, 100);
  assert.equal(limit200.captureSettings.viewportLimit, 200);
  assert.equal(invalidLimit.captureSettings.viewportLimit, 20);
  assert.equal(fullMode.captureSettings.viewportLimit, Infinity);
  assert.equal(testMode.captureSettings.retryDelay(0), 500);
  assert.equal(testMode.captureSettings.retryDelay(10), 4000);
  assert.equal(testMode.captureDiagnostics.serverRemainingCount({ total: 17, urls: [] }), 17);
  assert.equal(testMode.captureDiagnostics.serverRemainingCount({ total: 'bad' }), null);
});
