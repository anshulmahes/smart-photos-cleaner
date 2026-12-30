const crypto = require('crypto');

function stableId(category, files) {
  return crypto.createHash('sha256').update(`${category}|${[...files].sort().join('|')}`).digest('hex').slice(0, 20);
}

function bestPhoto(group, qualityByFile, semanticSimilarityScore = null) {
  const scored = group.map(item => {
    const file = typeof item === 'string' ? item : item.thumbnail || item.imageFile;
    const quality = qualityByFile.get(file) || item.quality || {};
    const q = Number(quality.qualityScore);
    const width = Number(quality.width) || 0;
    const height = Number(quality.height) || 0;
    const resolution = Math.min(100, 100 * Math.sqrt((width * height) / (1024 * 1024)));
    let groupSimilarity = Number.isFinite(semanticSimilarityScore)
      ? Math.max(0, Math.min(100, (semanticSimilarityScore + 1) * 50))
      : null;
    if (groupSimilarity === null && item?.phash && group.length > 1) {
      const distances = group.filter(other => other !== item && other?.phash)
        .map(other => {
          let distance = 0;
          for (let i = 0; i < 16; i++) {
            distance += ((parseInt(item.phash[i], 16) ^ parseInt(other.phash[i], 16)).toString(2).match(/1/g) || []).length;
          }
          return distance;
        });
      if (distances.length) groupSimilarity = 100 * (1 - distances.reduce((sum, value) => sum + value, 0) / distances.length / 64);
    }
    const score = (Number.isFinite(q) ? q * 0.65 : 0) + resolution * 0.2 + (groupSimilarity ?? 0) * 0.15;
    return { file, score: Number(score.toFixed(2)), qualityScore: Number.isFinite(q) ? q : null, resolutionScore: Number(resolution.toFixed(2)), groupSimilarityScore: groupSimilarity === null ? null : Number(groupSimilarity.toFixed(2)) };
  }).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
  if (!scored.length) return null;
  const gap = scored.length > 1 ? scored[0].score - scored[1].score : 0;
  return {
    recommendedKeep: scored[0].file,
    alternatives: scored.slice(1),
    ranking: scored,
    confidence: scored.length === 1 ? 'low' : gap >= 12 ? 'moderate' : 'low',
    uncertainty: gap < 12 ? 'Top scores are close or quality evidence is incomplete.' : 'Recommendation uses thumbnail-derived quality and resolution only.',
    advisory: true
  };
}

function buildRecommendations(input = {}) {
  const entries = [];
  const qualityRecords = input.analysis?.records || [];
  const qualityByFile = new Map(qualityRecords.map(record => [record.thumbnail, record.quality || {}]));
  const add = (category, files, reasons, details = {}) => {
    const uniqueFiles = [...new Set(files.filter(Boolean))];
    if (!uniqueFiles.length) return;
    entries.push({ id: stableId(category, uniqueFiles), category, files: uniqueFiles, reasons, details, reviewStatus: 'unreviewed', advisory: true });
  };
  for (const group of input.analysis?.exactDuplicateGroups || []) {
    const files = group.images.map(record => record.thumbnail);
    const keep = bestPhoto(group.images, qualityByFile);
    add('potential_exact_duplicates', files, ['Local thumbnail bytes have matching SHA-256 hashes.'], { keep });
  }
  for (const group of input.analysis?.similarGroups || []) {
    const files = group.images.map(record => record.thumbnail);
    const keep = bestPhoto(group.images, qualityByFile);
    add('near_duplicate_candidates', files, ['Perceptual DCT hashes are within the configured Hamming-distance threshold. This is visual similarity evidence, not proof of duplicate content.'], { keep });
  }
  const semanticThreshold = Number(input.semanticThreshold ?? 0.9);
  const semanticSeen = new Set();
  for (const record of input.semantic?.images || []) {
    for (const match of record.nearestMatches || []) {
      if (match.similarity < semanticThreshold || record.imageFile === match.imageFile) continue;
      const files = [record.imageFile, match.imageFile].sort();
      const id = files.join('|');
      if (semanticSeen.has(id)) continue;
      semanticSeen.add(id);
      add('similar_scene_photographs', files, [`DINOv3 cosine similarity score ${match.similarity} meets threshold ${semanticThreshold}. Similarity score is not duplicate probability.`], { similarityScore: match.similarity, threshold: semanticThreshold, metric: 'cosine similarity score', keep: bestPhoto(files, qualityByFile, match.similarity) });
    }
  }
  for (const record of qualityRecords) {
    const q = record.quality || {};
    const signals = Object.entries(q.indicators || {}).filter(([, value]) => value).map(([key]) => key);
    if (signals.length || (Number.isFinite(q.qualityScore) && q.qualityScore < 45)) {
      add('low_quality_candidates', [record.thumbnail], ['One or more thumbnail-derived quality indicators were flagged.'], { qualityScore: q.qualityScore, indicators: signals, scope: q.scope });
    }
  }
  const classifications = input.classifications || [];
  for (const record of classifications) {
    const categoryMap = {
      personal_photograph: 'personal_photographs', screenshot: 'screenshots',
      document: 'documents', receipt_or_bill: 'documents', meme: 'memes',
      text_heavy_image: 'text_heavy_images', other_or_unknown: 'manual_review'
    };
    add(categoryMap[record.category] || 'manual_review', [record.imageFile], [
      `Local heuristic category: ${record.category} (${record.confidence} confidence).`,
      ...(record.evidence || [])
    ], { classification: record.category, confidence: record.confidence, classifier: record.classifier });
  }
  const rankedGroups = entries.filter(entry => entry.details.keep);
  for (const entry of rankedGroups) {
    add('recommended_photos_to_keep', entry.files,
      [`A group ranking recommends ${entry.details.keep.recommendedKeep} based on thumbnail quality, available thumbnail resolution, and group similarity evidence where available.`],
      { sourceRecommendationId: entry.id, keep: entry.details.keep });
  }
  const keepRecommendations = entries.filter(entry => entry.details.keep).map(entry => ({
    recommendationId: entry.id, category: entry.category, ...entry.details.keep
  }));
  const categoryCounts = {};
  for (const entry of entries) categoryCounts[entry.category] = (categoryCounts[entry.category] || 0) + 1;
  return { generatedAt: new Date().toISOString(), total: entries.length, categoryCounts, entries, keepRecommendations, similarityLabel: 'Similarity scores are not duplicate probabilities.', advisory: true };
}

module.exports = { bestPhoto, buildRecommendations };
