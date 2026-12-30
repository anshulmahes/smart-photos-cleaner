
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const INPUT = path.join(ROOT, 'data', 'semantic-similarity.json');
const OUTPUT = path.join(ROOT, 'public', 'semantic-benchmark.html');

const data = JSON.parse(fs.readFileSync(INPUT, 'utf8'));

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

const sections = data.images.slice(0, 50).map((item, index) => {
  const matches = item.nearestMatches.slice(0, 3);

  return `
    <section class="group">
      <h3>Image ${index + 1}</h3>
      <div class="images">
        <article>
          <img src="/api/thumbnails/${encodeURIComponent(item.imageFile)}">
          <b>Original</b>
          <small>${escapeHtml(item.imageFile)}</small>
        </article>
        ${matches.map(match => `
          <article>
            <img src="/api/thumbnails/${encodeURIComponent(match.imageFile)}">
            <b>Cosine score: ${match.similarity.toFixed(4)}</b>
            <small>${escapeHtml(match.imageFile)}</small>
          </article>
        `).join('')}
      </div>
    </section>
  `;
}).join('');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Semantic Similarity Review</title>
<style>
body { font-family: Arial, sans-serif; margin: 24px; background: #f5f6f8; color: #222; }
.group { background: white; padding: 16px; margin: 18px 0; border-radius: 10px; }
.images { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
article { min-width: 0; }
img { width: 100%; height: 220px; object-fit: contain; background: #eee; border-radius: 6px; }
b, small { display: block; margin-top: 8px; overflow-wrap: anywhere; }
small { color: #666; font-size: 11px; }
@media(max-width: 800px) { .images { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
</head>
<body>
<h1>Semantic Similarity Review</h1>
<p>First 50 images and their top 3 nearest matches.</p>
<p>Model: ${escapeHtml(data.model)} | Images: ${data.imageCount}</p>
<p>Cosine scores are similarity measurements, not duplicate probabilities.</p>
${sections}
</body>
</html>`;

fs.writeFileSync(OUTPUT, html, 'utf8');

console.log('Report created:', OUTPUT);
console.log('Review groups:', Math.min(50, data.images.length));
