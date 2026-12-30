const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CLASSIFIER_VERSION = 'local-heuristics-v1';
const CATEGORIES = [
  'personal_photograph', 'screenshot', 'document', 'receipt_or_bill',
  'meme', 'text_heavy_image', 'other_or_unknown'
];

function classifyQuality(quality = {}) {
  const width = Number(quality.width) || 0;
  const height = Number(quality.height) || 0;
  const ratio = width / Math.max(1, height);
  const edges = Number(quality.edgeDensity) || 0;
  const textBands = Number(quality.topBottomEdgeDensity) || 0;
  const color = Number(quality.colorfulness) || 0;
  const evidence = [];
  let category = 'other_or_unknown';
  let confidence = 0.35;

  if (edges >= 0.2 && color <= 20) {
    category = 'text_heavy_image'; confidence = 0.60;
    evidence.push('High edge density and limited color variation suggest dense text or line content');
  } else if (textBands >= 0.22 && edges >= 0.12 && color >= 12 && ratio >= 1.25 && ratio <= 2.1) {
    category = 'meme'; confidence = 0.60;
    evidence.push('Wide layout with concentrated upper/lower edge bands may indicate overlaid caption text');
  } else if (edges >= 0.16 && color <= 15 && ratio < 0.9) {
    category = 'receipt_or_bill'; confidence = 0.62;
    evidence.push('Portrait thumbnail with dense edges and low color variation');
  } else if (edges >= 0.15 && color <= 18 && ratio >= 0.65 && ratio <= 1.6) {
    category = 'document'; confidence = 0.60;
    evidence.push('Dense edge structure and low color variation');
  } else if (edges >= 0.12 && color < 38 && [0.5625, 0.667, 0.75, 1.333, 1.5, 1.778].some(r => Math.abs(ratio - r) < 0.04)) {
    category = 'screenshot'; confidence = 0.60;
    evidence.push('Screen-like aspect ratio and structured edges');
  } else if (color >= 22 && edges >= 0.045 && ratio < 4.5) {
    category = 'personal_photograph'; confidence = 0.60;
    evidence.push('Color variation and image texture are consistent with a photograph');
  }

  if (edges >= 0.18) evidence.push('Text-heavy or line-dense content may be present');
  if (category === 'other_or_unknown' || confidence < 0.6) {
    category = 'other_or_unknown';
    confidence = Math.min(confidence, 0.49);
    evidence.push('Heuristic evidence is insufficient for a reliable category');
  }
  return { category, confidence: Number(confidence.toFixed(2)), evidence, classifier: CLASSIFIER_VERSION, model: null };
}

async function classifyIncrementally(assets, options = {}) {
  const outputDir = options.outputDir || path.join(__dirname, '..', 'data', 'classifications');
  const version = options.version || CLASSIFIER_VERSION;
  const onProgress = options.onProgress || (() => {});
  fs.mkdirSync(outputDir, { recursive: true });
  const results = [];
  let reused = 0;
  let classified = 0;
  let failed = 0;
  for (let i = 0; i < assets.length; i++) {
    const asset = assets[i];
    const sourceHash = asset.sha256 || crypto.createHash('sha256').update(JSON.stringify(asset.quality || {})).digest('hex');
    const filename = `${asset.thumbnail || asset.imageFile}.json`;
    const filePath = path.join(outputDir, filename);
    try {
      if (fs.existsSync(filePath)) {
        const prior = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (prior.sourceHash === sourceHash && prior.classifier === version) {
          reused++;
          results.push(prior);
          onProgress({ current: i + 1, total: assets.length, reused, classified, failed });
          continue;
        }
      }
      const classification = classifyQuality(asset.quality);
      const record = { imageFile: asset.thumbnail || asset.imageFile, sourceHash, ...classification, classifier: version };
      const tempPath = `${filePath}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(record));
      fs.renameSync(tempPath, filePath);
      results.push(record);
      classified++;
    } catch (error) {
      failed++;
      onProgress({ current: i + 1, total: assets.length, reused, classified, failed, error: error.message });
      continue;
    }
    onProgress({ current: i + 1, total: assets.length, reused, classified, failed });
    if ((i + 1) % 25 === 0) await new Promise(resolve => setImmediate(resolve));
  }
  return { version, total: assets.length, reused, classified, failed, results };
}

module.exports = { CATEGORIES, CLASSIFIER_VERSION, classifyQuality, classifyIncrementally };
