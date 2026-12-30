
const {
  runSemanticSimilarity
} = require('./semanticSimilarity');

async function main() {
  // Benchmark the first 500 images before comparing the full library.
  const result = await runSemanticSimilarity({
    limit: 0,
    topK: 10
  });

  console.log('\nSample nearest matches:');

  for (const image of result.images.slice(0, 5)) {
    console.log('\nImage:', image.imageFile);

    for (const match of image.nearestMatches.slice(0, 3)) {
      console.log(
        `  ${match.imageFile} — ${match.similarityPercent}%`
      );
    }
  }
}

main().catch(error => {
  console.error('Similarity analysis failed:', error);
  process.exitCode = 1;
});
