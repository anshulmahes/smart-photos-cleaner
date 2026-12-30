
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const sharp = require("sharp");
const { inspectThumbnail } = require("./thumbnailQuality");

const SIZE = 16;
const FREQUENCIES = 8;
const NEAR_DUPLICATE_THRESHOLD = 6;

const cosine = Array.from({ length: FREQUENCIES }, (_, frequency) =>
  Array.from({ length: SIZE }, (_, position) =>
    Math.cos(
      ((2 * position + 1) * frequency * Math.PI) / (2 * SIZE)
    )
  )
);

const popcount = Array.from({ length: 16 }, (_, value) => {
  let count = 0;
  for (let n = value; n; n &= n - 1) count++;
  return count;
});

async function calculatePerceptualHash(buffer) {
  const { data } = await sharp(buffer)
    .rotate()
    .resize(SIZE, SIZE, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const coefficients = [];

  for (let v = 0; v < FREQUENCIES; v++) {
    for (let u = 0; u < FREQUENCIES; u++) {
      let sum = 0;

      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          sum +=
            data[y * SIZE + x] *
            cosine[u][x] *
            cosine[v][y];
        }
      }

      const scaleU = u === 0 ? Math.sqrt(1 / SIZE) : Math.sqrt(2 / SIZE);
      const scaleV = v === 0 ? Math.sqrt(1 / SIZE) : Math.sqrt(2 / SIZE);

      coefficients.push(sum * scaleU * scaleV);
    }
  }

  // Exclude the DC coefficient when calculating the median.
  const sorted = coefficients.slice(1).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];

  let hash = 0n;

  for (let i = 0; i < coefficients.length; i++) {
    if (coefficients[i] > median) {
      hash |= 1n << BigInt(63 - i);
    }
  }

  return hash.toString(16).padStart(16, "0");
}

function hammingDistance(hashA, hashB) {
  let distance = 0;

  for (let i = 0; i < 16; i++) {
    const a = parseInt(hashA[i], 16);
    const b = parseInt(hashB[i], 16);
    distance += popcount[a ^ b];
  }

  return distance;
}

function createUnionFind(size) {
  const parent = Array.from({ length: size }, (_, i) => i);
  const rank = new Array(size).fill(0);

  function find(value) {
    if (parent[value] !== value) {
      parent[value] = find(parent[value]);
    }
    return parent[value];
  }

  function union(a, b) {
    let rootA = find(a);
    let rootB = find(b);

    if (rootA === rootB) return;

    if (rank[rootA] < rank[rootB]) {
      [rootA, rootB] = [rootB, rootA];
    }

    parent[rootB] = rootA;

    if (rank[rootA] === rank[rootB]) {
      rank[rootA]++;
    }
  }

  return { find, union };
}

function collectGroups(map, records) {
  return Array.from(map.values())
    .filter(indices => indices.length > 1)
    .map(indices => ({
      count: indices.length,
      images: indices.map(index => records[index])
    }))
    .sort((a, b) => b.count - a.count);
}

async function runImageAnalysis(photos, thumbnailDir, onProgress = () => {}, options = {}) {
  const records = [];
  let skipped = 0;
  let excludedInvalid = 0;

  const available = photos.filter(photo => {
    return (
      photo.thumbnail &&
      /^[a-f0-9]{64}\.jpg$/.test(photo.thumbnail) &&
      fs.existsSync(path.join(thumbnailDir, photo.thumbnail))
    );
  });

  for (let i = 0; i < available.length; i++) {
    const photo = available[i];

    try {
      const filePath = path.join(thumbnailDir, photo.thumbnail);
      const buffer = fs.readFileSync(filePath);
      const quality = await inspectThumbnail(buffer, options.qualityThresholds);
      if (!quality.valid) {
        excludedInvalid++;
        continue;
      }

      const sha256 = crypto
        .createHash("sha256")
        .update(buffer)
        .digest("hex");

      const phash = await calculatePerceptualHash(buffer);

      records.push({
        url: photo.url,
        thumbnail: photo.thumbnail,
        sha256,
        phash,
        quality
      });
    } catch (error) {
      skipped++;
      console.error(
        "Image analysis skipped:",
        photo.thumbnail,
        error.message
      );
    }

    if ((i + 1) % 25 === 0 || i + 1 === available.length) {
      onProgress({
        processed: i + 1,
        total: available.length,
        skipped,
        stage: "Calculating image fingerprints"
      });
    }
  }

  // Exact duplicates: identical file content.
  const exactMap = new Map();

  for (const record of records) {
    if (!exactMap.has(record.sha256)) {
      exactMap.set(record.sha256, []);
    }

    exactMap.get(record.sha256).push(record);
  }

  const exactDuplicateGroups = Array.from(exactMap.values())
    .filter(group => group.length > 1)
    .map(images => ({
      count: images.length,
      images
    }))
    .sort((a, b) => b.count - a.count);

  // Near duplicates: compare perceptual hashes.
  const unionFind = createUnionFind(records.length);
  let comparisons = 0;
  let similarPairs = 0;

  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      comparisons++;

      const distance = hammingDistance(
        records[i].phash,
        records[j].phash
      );

      // Exact duplicates are reported separately.
      if (distance > 0 && distance <= NEAR_DUPLICATE_THRESHOLD) {
        unionFind.union(i, j);
        similarPairs++;
      }
    }

    if ((i + 1) % 250 === 0 || i + 1 === records.length) {
      onProgress({
        processed: i + 1,
        total: records.length,
        comparisons,
        similarPairs,
        stage: "Comparing visual fingerprints"
      });
    }
    if ((i + 1) % 50 === 0) {
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  const similarMap = new Map();

  for (let i = 0; i < records.length; i++) {
    const root = unionFind.find(i);

    if (!similarMap.has(root)) {
      similarMap.set(root, []);
    }

    similarMap.get(root).push(i);
  }

  const similarGroups = collectGroups(similarMap, records);

  return {
    generatedAt: new Date().toISOString(),
    settings: {
      algorithm: "SHA-256 + perceptual DCT hash",
      hashSize: "64-bit",
      nearDuplicateThreshold: NEAR_DUPLICATE_THRESHOLD
    },
    summary: {
      totalInventory: photos.length,
      availableThumbnails: available.length,
      analyzed: records.length,
      skipped,
      excludedInvalid,
      missingOrInvalidReferenceCount: photos.length - available.length,
      qualityCandidateCount: records.filter(record =>
        Object.values(record.quality?.indicators || {}).some(Boolean) ||
        (record.quality?.qualityScore ?? 100) < 45
      ).length,
      exactDuplicateGroups: exactDuplicateGroups.length,
      exactDuplicateImages: exactDuplicateGroups.reduce(
        (sum, group) => sum + group.count,
        0
      ),
      similarGroups: similarGroups.length,
      similarImages: similarGroups.reduce(
        (sum, group) => sum + group.count,
        0
      ),
      comparisons,
      similarPairs
    },
    exactDuplicateGroups,
    similarGroups,
    records
  };
}

module.exports = { runImageAnalysis };
