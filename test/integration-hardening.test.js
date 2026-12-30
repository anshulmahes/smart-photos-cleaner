const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { inspectThumbnail } = require('../src/thumbnailQuality');
const { runImageAnalysis } = require('../src/imageAnalysis');
const { classifyQuality, classifyIncrementally } = require('../src/classification');
const { bestPhoto, buildRecommendations } = require('../src/recommendations');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-cleaner-api-'));
process.env.PHOTO_CLEANER_DATA_DIR = root;
const { startServer } = require('../src/server');
let server;
let base;

async function patternedJpeg({ width = 128, height = 128, value = 0 } = {}) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = value || (((x >> 3) + (y >> 3)) % 2 ? 225 : 25);
    const i = (y * width + x) * 3;
    raw[i] = v; raw[i + 1] = Math.max(0, Math.min(255, v + 12)); raw[i + 2] = Math.max(0, Math.min(255, v - 12));
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
}

test('isolated HTTP contract covers inventory, recovery, analysis and review APIs', async t => {
  server = startServer(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  });

  let response = await fetch(`${base}/api/health`);
  assert.deepEqual(Object.keys(await response.json()).sort(), ['service', 'status', 'totalPhotos']);
  const url = 'https://photos.fife.usercontent.google.com/synthetic-one';
  response = await fetch(`${base}/api/photos/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scanId: 'synthetic', photoUrls: [url] }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).added, 1);
  assert.equal((await (await fetch(`${base}/api/photos?limit=10&offset=0`)).json()).total, 1);
  assert.deepEqual(await (await fetch(`${base}/api/thumbnails/stats`)).json(), { total: 1, captured: 0, missing: 1, broken: 0, coveragePercent: 0 });
  assert.equal((await (await fetch(`${base}/api/thumbnails/recovery`)).json()).total, 1);

  const valid = await patternedJpeg();
  const upload = items => fetch(`${base}/api/thumbnails/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }) });
  response = await upload([{ url, dataUrl: `data:image/jpeg;base64,${valid.toString('base64')}` }, { url, dataUrl: `data:image/jpeg;base64,${valid.toString('base64')}` }]);
  const saved = await response.json();
  assert.equal(saved.saved, 1); assert.equal(saved.acceptedUrls.length, 1);
  assert.equal((await (await fetch(`${base}/api/thumbnails/recovery`)).json()).total, 0);
  const stats = await (await fetch(`${base}/api/thumbnails/stats`)).json();
  assert.equal(stats.captured, 1);

  response = await upload([{ url, dataUrl: 'data:image/jpeg;base64,not!base64' }, { nope: true }]);
  assert.equal((await response.json()).rejected, 2);
  assert.equal((await fetch(`${base}/api/analysis/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ qualityThresholds: { surprise: 1 } }) })).status, 400);
  assert.equal((await fetch(`${base}/api/semantic-analysis/status`)).status, 200);
  assert.equal((await fetch(`${base}/api/classification/results`)).status, 404);
  assert.equal((await fetch(`${base}/api/recommendations`)).status, 404);
  assert.equal((await fetch(`${base}/api/review-decisions/export`)).status, 200);
  fs.writeFileSync(path.join(root, 'image-analysis.json'), JSON.stringify({ records: [{ thumbnail: 'a.jpg', quality: { qualityScore: 40, indicators: { blur: true } } }] }));
  response = await fetch(`${base}/api/recommendations/rebuild`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 200);
  const summary = await (await fetch(`${base}/api/dashboard/summary`)).json();
  assert.equal(summary.inventory.total, 1);
  assert.equal(summary.thumbnails.valid, 1);
  assert.equal(summary.recommendations.pending, 1);
  const built = JSON.parse(fs.readFileSync(path.join(root, 'recommendations.json'), 'utf8'));
  const id = built.entries[0].id;
  const initialReview = await (await fetch(`${base}/api/recommendations?limit=1`)).json();
  const imageFile = built.entries[0].files[0];
  assert.equal(initialReview.entries[0].reviewStatus, 'unreviewed');
  assert.equal(initialReview.entries[0].photoDecisions[imageFile], null);
  assert.equal((await fetch(`${base}/api/review-decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisions: [{ recommendationId: 'a'.repeat(20), status: 'keep', selected: true }] }) })).status, 400);
  response = await fetch(`${base}/api/review-decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisions: [{ recommendationId: id, status: 'keep', selected: true }] }) });
  assert.equal(response.status, 200);
  const exported = await (await fetch(`${base}/api/review-decisions/export`)).json();
  assert.equal(exported.decisions[id].status, 'keep');
  response = await fetch(`${base}/api/review-decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisions: [{ recommendationId: id, imageFile, status: 'cleanup_candidate', selected: true }] }) });
  assert.equal(response.status, 200);
  assert.equal((await fetch(`${base}/api/review-decisions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decisions: [{ recommendationId: id, imageFile: 'not-in-group.jpg', status: 'keep', selected: true }] }) })).status, 400);
  const filtered = await (await fetch(`${base}/api/recommendations?category=low_quality_candidates&quality=blur`)).json();
  assert.equal(filtered.total, 1);
  assert.equal(filtered.entries[0].photoDecisions[imageFile].status, 'cleanup_candidate');
});

test('quality thresholds, exposure, blur, blankness, aspect and invalid sources are covered synthetically', async () => {
  const solidDark = await patternedJpeg({ value: 15 });
  const solidBright = await patternedJpeg({ value: 245 });
  const flat = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#777777' } }).jpeg().toBuffer();
  const wide = await patternedJpeg({ width: 400, height: 64 });
  assert.equal((await inspectThumbnail(solidDark)).indicators.underexposed, true);
  assert.equal((await inspectThumbnail(solidBright)).indicators.overexposed, true);
  assert.equal((await inspectThumbnail(flat)).indicators.nearBlank, true);
  assert.equal((await inspectThumbnail(wide)).valid, false);
  assert.equal((await inspectThumbnail(await patternedJpeg(), { minLaplacianVariance: 100000 })).indicators.blur, true);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-cleaner-analysis-'));
  try {
    const file = `${crypto.createHash('sha256').update('fixture').digest('hex')}.jpg`;
    fs.writeFileSync(path.join(temp, file), await patternedJpeg());
    const photos = [{ url: 'synthetic-good', thumbnail: file }, { url: 'missing', thumbnail: `${'f'.repeat(64)}.jpg` }, { url: 'unreadable', thumbnail: `${'e'.repeat(64)}.jpg` }];
    fs.writeFileSync(path.join(temp, `${'e'.repeat(64)}.jpg`), 'broken image');
    const result = await runImageAnalysis(photos, temp);
    assert.equal(result.records.length, 1);
    assert.equal(result.summary.skipped, 1);
    assert.equal(result.summary.missingOrInvalidReferenceCount, 1);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('classification rules, recommendation aggregation, ranking, identity and missing quality', async () => {
  assert.equal(classifyQuality({ width: 100, height: 100, edgeDensity: 0.03, colorfulness: 4 }).category, 'other_or_unknown');
  assert.equal(classifyQuality({ width: 800, height: 600, edgeDensity: 0.08, colorfulness: 60 }).category, 'personal_photograph');
  assert.equal(classifyQuality({ width: 600, height: 900, edgeDensity: 0.17, colorfulness: 4 }).category, 'receipt_or_bill');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-cleaner-class-'));
  try {
    const asset = { thumbnail: 'synthetic.jpg', sha256: 'source', quality: { width: 128, height: 128 } };
    assert.equal((await classifyIncrementally([asset], { outputDir: dir })).classified, 1);
    assert.equal((await classifyIncrementally([asset], { outputDir: dir })).reused, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const keep = bestPhoto([{ thumbnail: 'x', quality: { qualityScore: 80, width: 500, height: 500 } }, { thumbnail: 'y' }], new Map());
  assert.equal(keep.recommendedKeep, 'x'); assert.ok(keep.ranking[0].qualityScore === 80);
  const recs = buildRecommendations({ analysis: { records: [{ thumbnail: 'q', quality: { qualityScore: 20, indicators: { blur: true } } }], exactDuplicateGroups: [{ images: [{ thumbnail: 'a' }, { thumbnail: 'b' }] }], similarGroups: [{ images: [{ thumbnail: 'c' }, { thumbnail: 'd' }] }] }, semantic: { images: [{ imageFile: 'e', nearestMatches: [{ imageFile: 'f', similarity: 0.95 }] }] }, classifications: [{ imageFile: 'g', category: 'meme', confidence: 0.6, evidence: ['synthetic'] }] });
  assert.ok(recs.entries.some(x => x.category === 'potential_exact_duplicates'));
  assert.ok(recs.entries.some(x => x.category === 'near_duplicate_candidates'));
  assert.ok(recs.entries.some(x => x.category === 'similar_scene_photographs'));
  assert.ok(recs.entries.some(x => x.category === 'low_quality_candidates'));
  assert.ok(recs.entries.some(x => x.category === 'memes'));
  const input = { analysis: { records: [{ thumbnail: 'q', quality: { qualityScore: 20, indicators: { blur: true } } }] } };
  assert.equal(buildRecommendations(input).entries[0].id, buildRecommendations(input).entries[0].id);
});
