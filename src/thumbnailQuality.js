const sharp = require("sharp");

const DEFAULT_THRESHOLDS = Object.freeze({
  minWidth: 64,
  minHeight: 64,
  maxAspectRatio: 5,
  minStandardDeviation: 5,
  minLaplacianVariance: 8,
  underexposedMean: 45,
  overexposedMean: 210
});

function variance(values, mean) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

async function inspectThumbnail(input, overrides = {}) {
  const thresholds = { ...DEFAULT_THRESHOLDS, ...overrides };
  const source = sharp(input);
  const metadata = await source.metadata();
  const width = metadata.width || 0;
  const height = metadata.height || 0;
  const { data, info } = await source.clone()
    .rotate()
    .resize(96, 96, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const channels = info.channels;
  const count = info.width * info.height;
  const luminance = new Float64Array(count);
  let channelMeans = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const base = i * channels;
    const red = data[base];
    const green = data[base + Math.min(1, channels - 1)];
    const blue = data[base + Math.min(2, channels - 1)];
    luminance[i] = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    channelMeans[0] += red;
    channelMeans[1] += green;
    channelMeans[2] += blue;
  }
  channelMeans = channelMeans.map(value => value / Math.max(1, count));
  const mean = luminance.reduce((sum, value) => sum + value, 0) / Math.max(1, count);
  const standardDeviation = Math.sqrt(variance(luminance, mean));
  let underexposed = 0;
  let overexposed = 0;
  for (const value of luminance) {
    if (value < thresholds.underexposedMean) underexposed++;
    if (value > thresholds.overexposedMean) overexposed++;
  }
  const laplacian = [];
  let edgePixels = 0;
  let edgeBandPixels = 0;
  for (let y = 1; y < info.height - 1; y++) {
    for (let x = 1; x < info.width - 1; x++) {
      const index = y * info.width + x;
      const value = 4 * luminance[index] - luminance[index - 1] -
        luminance[index + 1] - luminance[index - info.width] -
        luminance[index + info.width];
      laplacian.push(value);
      if (Math.abs(value) >= 32) {
        edgePixels++;
        if (y < info.height * 0.25 || y > info.height * 0.75) edgeBandPixels++;
      }
    }
  }
  const laplacianMean = laplacian.reduce((sum, value) => sum + value, 0) / Math.max(1, laplacian.length);
  const sharpnessVariance = variance(laplacian, laplacianMean);
  const aspectRatio = Math.max(width, height) / Math.max(1, Math.min(width, height));
  const reasons = [];
  if (width < thresholds.minWidth || height < thresholds.minHeight) reasons.push("LOW_THUMBNAIL_RESOLUTION");
  if (aspectRatio > thresholds.maxAspectRatio) reasons.push("ABNORMAL_ASPECT_RATIO");
  if (standardDeviation < thresholds.minStandardDeviation) reasons.push("NEAR_BLANK");
  if (sharpnessVariance < thresholds.minLaplacianVariance) reasons.push("LOW_SHARPNESS_INDICATOR");

  const exposureScore = Math.max(0, 100 - Math.abs(mean - 127.5) * 0.55);
  const contrastScore = Math.min(100, standardDeviation * 2.5);
  const sharpnessScore = Math.min(100, 100 * sharpnessVariance / (sharpnessVariance + 160));
  const resolutionScore = Math.min(100, 100 * Math.sqrt((width * height) / (1024 * 1024)));
  const qualityScore = Math.round(0.35 * sharpnessScore + 0.25 * exposureScore + 0.2 * contrastScore + 0.2 * resolutionScore);

  return {
    valid: !reasons.some(reason => ["LOW_THUMBNAIL_RESOLUTION", "ABNORMAL_ASPECT_RATIO", "NEAR_BLANK"].includes(reason)),
    width,
    height,
    aspectRatio: Number(aspectRatio.toFixed(3)),
    meanLuminance: Number(mean.toFixed(2)),
    luminanceStandardDeviation: Number(standardDeviation.toFixed(2)),
    sharpnessVariance: Number(sharpnessVariance.toFixed(2)),
    edgeDensity: Number((edgePixels / Math.max(1, laplacian.length)).toFixed(4)),
    topBottomEdgeDensity: Number((edgeBandPixels / Math.max(1, laplacian.length * 0.5)).toFixed(4)),
    colorfulness: Number((Math.max(...channelMeans) - Math.min(...channelMeans)).toFixed(2)),
    underexposedFraction: Number((underexposed / Math.max(1, count)).toFixed(4)),
    overexposedFraction: Number((overexposed / Math.max(1, count)).toFixed(4)),
    indicators: {
      blur: sharpnessVariance < thresholds.minLaplacianVariance,
      underexposed: mean < thresholds.underexposedMean,
      overexposed: mean > thresholds.overexposedMean,
      nearBlank: standardDeviation < thresholds.minStandardDeviation,
      lowThumbnailResolution: width < thresholds.minWidth || height < thresholds.minHeight
    },
    qualityScore,
    reasons,
    thresholds,
    scope: "Thumbnail-derived indicators; thumbnail quality does not establish original-photo quality.",
    compressionArtifacts: { measured: false, reason: "No reliable compression-artifact detector is configured." }
  };
}

module.exports = { DEFAULT_THRESHOLDS, inspectThumbnail };
