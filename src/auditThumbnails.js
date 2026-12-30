
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.join(__dirname, '..');

const THUMBNAIL_DIR = path.join(
  ROOT,
  'data',
  'thumbnails'
);

const OUTPUT_FILE = path.join(
  ROOT,
  'data',
  'thumbnail-audit.json'
);

const SETTINGS = {
  minWidth: 64,
  minHeight: 64,
  maxAspectRatio: 5,
  minStandardDeviation: 5
};

async function inspectThumbnail(filename) {
  const filePath = path.join(
    THUMBNAIL_DIR,
    filename
  );

  try {
    const image = sharp(filePath);
    const metadata = await image.metadata();
    const stats = await image.stats();

    const width = metadata.width || 0;
    const height = metadata.height || 0;

    const aspectRatio =
      Math.max(width, height) /
      Math.max(1, Math.min(width, height));

    const channels = stats.channels.slice(0, 3);

    const averageStdDev =
      channels.reduce(
        (sum, channel) => sum + channel.stdev,
        0
      ) / Math.max(1, channels.length);

    const reasons = [];

    if (width < SETTINGS.minWidth) {
      reasons.push('WIDTH_TOO_SMALL');
    }

    if (height < SETTINGS.minHeight) {
      reasons.push('HEIGHT_TOO_SMALL');
    }

    if (aspectRatio > SETTINGS.maxAspectRatio) {
      reasons.push('ABNORMAL_ASPECT_RATIO');
    }

    if (
      averageStdDev <
      SETTINGS.minStandardDeviation
    ) {
      reasons.push('NEARLY_BLANK');
    }

    return {
      filename,
      width,
      height,
      aspectRatio: Number(aspectRatio.toFixed(2)),
      standardDeviation: Number(
        averageStdDev.toFixed(2)
      ),
      fileSize: fs.statSync(filePath).size,
      valid: reasons.length === 0,
      reasons
    };

  } catch (error) {
    return {
      filename,
      valid: false,
      reasons: ['UNREADABLE_IMAGE'],
      error: error.message
    };
  }
}

async function main() {
  const files = fs.readdirSync(THUMBNAIL_DIR)
    .filter(file => /\.(jpg|jpeg|png|webp)$/i.test(file));

  console.log(
    `Found ${files.length} thumbnails.`
  );

  console.log('Starting thumbnail quality audit...');

  const valid = [];
  const invalid = [];
  const reasonCounts = {};

  for (let i = 0; i < files.length; i++) {
    const result = await inspectThumbnail(files[i]);

    if (result.valid) {
      valid.push(result);
    } else {
      invalid.push(result);

      for (const reason of result.reasons) {
        reasonCounts[reason] =
          (reasonCounts[reason] || 0) + 1;
      }
    }

    if (
      (i + 1) % 100 === 0 ||
      i === files.length - 1
    ) {
      console.log(
        `Progress: ${i + 1}/${files.length}` +
        ` | Passed: ${valid.length}` +
        ` | Flagged: ${invalid.length}`
      );
    }
  }

  const summary = {
    totalThumbnails: files.length,
    validThumbnails: valid.length,
    invalidThumbnails: invalid.length,
    validPercent: files.length
      ? Number(
          (valid.length / files.length * 100)
            .toFixed(2)
        )
      : 0,
    reasonCounts
  };

  const output = {
    generatedAt: new Date().toISOString(),
    settings: SETTINGS,
    summary,
    valid,
    invalid
  };

  fs.writeFileSync(
    OUTPUT_FILE,
    JSON.stringify(output, null, 2)
  );

  console.log('\nTHUMBNAIL AUDIT COMPLETE');

  console.log(
    JSON.stringify(summary, null, 2)
  );

  console.log('\nFirst 10 flagged thumbnails:');

  console.table(
    invalid.slice(0, 10).map(item => ({
      filename: item.filename.slice(0, 15) + '...',
      width: item.width,
      height: item.height,
      aspectRatio: item.aspectRatio,
      reasons: item.reasons.join(', ')
    }))
  );

  console.log('\nReport saved:', OUTPUT_FILE);

  console.log(
    'No thumbnails or Google Photos items were deleted.'
  );
}

main().catch(error => {
  console.error('Audit failed:', error);
  process.exitCode = 1;
});
