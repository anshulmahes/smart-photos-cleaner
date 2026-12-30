
const { runSemanticAnalysis } = require('./semanticAnalysis');

async function main() {
  // First test only five images.
  const result = await runSemanticAnalysis({
    limit: 0
  });

  console.log('\nFinal result:');
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => {
  console.error('Semantic analysis failed:');
  console.error(error);
  process.exitCode = 1;
});
