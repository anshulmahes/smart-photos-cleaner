
const fs = require('fs');
const path = require('path');

const MODEL_ID =
  'onnx-community/dinov3-vits16-pretrain-lvd1689m-ONNX';

async function main() {
  console.log('Finding a local thumbnail...');

  const thumbnailDir = path.join(__dirname, '..', 'data', 'thumbnails');

  const files = fs.readdirSync(thumbnailDir)
    .filter(file => /\.(jpg|jpeg|png|webp)$/i.test(file));

  if (files.length === 0) {
    throw new Error('No local thumbnails found.');
  }

  const imagePath = path.join(thumbnailDir, files[0]);

  console.log('Test image:', files[0]);
  console.log('Loading Transformers.js...');

  const { pipeline, env, RawImage } =
    await import('@huggingface/transformers');

  env.cacheDir = path.join(__dirname, '..', 'data', 'models');

  console.log('Loading DINOv3 model...');

  const extractor = await pipeline(
    'image-feature-extraction',
    MODEL_ID,
    { dtype: 'q4' }
  );

  console.log('Reading image directly from disk...');

  const image = await RawImage.read(imagePath);

  console.log('Image dimensions:', image.width, 'x', image.height);

  console.log('Running local inference...');

  const output = await extractor(image);

  console.log('\n================================');
  console.log('MODEL TEST SUCCESSFUL');
  console.log('================================');

  console.log('Tensor dimensions:', output.dims);
  console.log('Tensor type:', output.type);
  console.log('Tensor size:', output.size);

  console.log(
    'First 10 feature values:',
    Array.from(output.data.slice(0, 10))
  );

  console.log('\nImage:', files[0]);
  console.log('Model:', MODEL_ID);
}

main().catch(error => {
  console.error('\nMODEL TEST FAILED');
  console.error(error);
  process.exitCode = 1;
});
