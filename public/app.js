const PAGE_SIZE = 48;
const state = { view: 'overview', offset: 0, total: 0, busy: false, pending: new Map(), classificationByFile: new Map(), entries: [] };
const views = {
  exact: { title: 'Exact Matches', category: 'potential_exact_duplicates', icon: '◉' },
  near: { title: 'Near Duplicates', category: 'near_duplicate_candidates', icon: '◎' },
  similar: { title: 'Similar Photos', category: 'similar_scene_photographs', icon: '✣' },
  blurry: { title: 'Blurry Photos', category: 'low_quality_candidates', icon: '◌', quality: 'blur' },
  exposure: { title: 'Dark and Overexposed Photos', category: 'low_quality_candidates', icon: '☼', quality: 'exposure' },
  screenshots: { title: 'Screenshots', category: 'screenshots', icon: '▣' },
  documents: { title: 'Documents and Receipts', category: 'documents', icon: '▤' },
  memes: { title: 'Memes and Text-heavy Images', category: 'memes,text_heavy_images', icon: '▧' },
  decisions: { title: 'Review Decisions', status: 'all', icon: '✓' }
};
const categoryCards = [
  ['exact', 'Exact matches', 'potential_exact_duplicates', '◉'],
  ['near', 'Near duplicates', 'near_duplicate_candidates', '◎'],
  ['similar', 'Similar photos', 'similar_scene_photographs', '✣'],
  ['blurry', 'Blurry candidates', 'quality_blur_candidates', '◌'],
  ['exposure', 'Exposure candidates', 'quality_exposure_candidates', '☼'],
  ['screenshots', 'Screenshots', 'screenshots', '▣'],
  ['documents', 'Documents & receipts', 'documents', '▤'],
  ['memes', 'Memes & text-heavy', 'memes', '▧']
];
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const number = value => Number(value || 0).toLocaleString();

function notify(message) {
  const toast = $('#toast'); toast.textContent = message; toast.classList.add('show');
  clearTimeout(notify.timer); notify.timer = setTimeout(() => toast.classList.remove('show'), 2400);
}

function thumbUrl(file) { return file ? `/api/thumbnails/${encodeURIComponent(file)}` : ''; }
function shortName(file) { return file ? `${file.slice(0, 12)}…${file.slice(-7)}` : 'Thumbnail unavailable'; }
function go(view) {
  state.view = view; state.offset = 0;
  $$('.view').forEach(node => node.classList.remove('active'));
  $$('.nav-item').forEach(node => node.classList.toggle('active', node.dataset.view === view));
  const pageView = view === 'all' || views[view] ? 'photos' : view;
  $(`#view-${pageView}`)?.classList.add('active');
  $('#currentSection').textContent = view === 'all' ? 'All Photos' : (views[view]?.title || ({ overview: 'Overview', settings: 'Settings & Analysis' }[view]));
  $('#sidebar').classList.remove('open');
  if (view === 'overview') loadOverview();
  if (view === 'all' || views[view]) loadPhotoView();
}

async function getJson(url, options) {
  const response = await fetch(url, options);
  let data = {};
  try { data = await response.json(); } catch {}
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function statCard(label, value, caption, icon, tone) {
  return `<article class="stat-card"><div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon ${tone}">${icon}</span></div><div class="stat-value">${number(value)}</div><div class="stat-caption">${caption}</div></article>`;
}

async function loadOverview() {
  $('#overviewStats').innerHTML = '<div class="loading-card">Loading local library summary…</div>';
  try {
    const data = await getJson('/api/dashboard/summary', { cache: 'no-store' });
    const inv = data.inventory || {}, th = data.thumbnails || {}, analysis = data.analysis || {}, rec = data.recommendations || {};
    $('#overviewStats').innerHTML = [
      statCard('Total inventory', inv.total, 'Discovered photo records', '▦', 'tone-blue'),
      statCard('Captured thumbnails', th.captured, `${th.coveragePercent || 0}% capture coverage`, '▣', 'tone-green'),
      statCard('Valid thumbnails', th.valid, 'Available for review and analysis', '✓', 'tone-green'),
      statCard('Invalid thumbnails', th.invalid, 'Flagged for review or recovery', '!', 'tone-amber'),
      statCard('Missing thumbnails', th.missing, 'No local preview available', '⌁', 'tone-red'),
      statCard('AI analysis coverage', analysis.covered, `${analysis.coveragePercent || 0}% of inventory`, '✣', 'tone-blue'),
      statCard('Recommendations reviewed', rec.reviewed, `${number(rec.pending)} pending`, '✓', 'tone-purple')
    ].join('');
    $('#categoryCards').innerHTML = categoryCards.map(([view, title, key, icon]) => {
      const count = key === 'low_quality_candidates' ? (rec.categoryCounts?.[key] || 0) : (rec.categoryCounts?.[key] || 0);
      return `<button class="category-card" data-go="${view}"><span class="category-icon">${icon}</span><span class="category-copy"><strong>${title}</strong><small>Open review queue</small></span><span class="category-count">${number(count)}</span></button>`;
    }).join('');
    const metrics = [
      ['Thumbnail capture', th.coveragePercent || 0, `${number(th.captured)} of ${number(inv.total)}`],
      ['AI analysis', analysis.coveragePercent || 0, `${number(analysis.covered)} eligible records`],
      ['Recommendations reviewed', rec.total ? rec.reviewed / rec.total * 100 : 0, `${number(rec.reviewed)} reviewed · ${number(rec.pending)} pending`]
    ];
    $('#healthMetrics').innerHTML = metrics.map(([label, value, copy]) => `<div class="health-metric"><div class="health-label"><span>${label}</span><b>${Number(value).toFixed(1)}%</b></div><div class="meter"><span style="width:${Math.max(0, Math.min(100, Number(value)))}%"></span></div><div class="stat-caption">${copy}</div></div>`).join('');
  } catch (error) {
    $('#overviewStats').innerHTML = `<div class="loading-card">Overview unavailable: ${error.message}</div>`;
  }
}

function showModal(file, label) {
  if (!file) return;
  $('#modalImage').src = thumbUrl(file); $('#modalCaption').textContent = label || shortName(file);
  $('#photoModal').showModal();
}

function photoTile(file, options = {}) {
  const { label = '', quality, classification, keep = false, decision, onDecision, warning = false } = options;
  const tile = document.createElement('article'); tile.className = `group-photo${keep ? ' keep-photo' : ''}`;
  if (keep) { const ribbon = document.createElement('span'); ribbon.className = 'keep-ribbon'; ribbon.textContent = 'SUGGESTED KEEP'; tile.append(ribbon); }
  const frame = document.createElement('div'); frame.className = 'photo-frame'; frame.tabIndex = 0; frame.setAttribute('role', 'button'); frame.setAttribute('aria-label', `Enlarge ${label || 'photo thumbnail'}`);
  if (file) { const image = document.createElement('img'); image.src = thumbUrl(file); image.loading = 'lazy'; image.alt = label || 'Local photo thumbnail'; frame.append(image); }
  else { const empty = document.createElement('span'); empty.className = 'photo-placeholder'; empty.textContent = 'Preview unavailable'; frame.append(empty); }
  frame.addEventListener('click', () => showModal(file, label || shortName(file)));
  frame.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') showModal(file, label || shortName(file)); });
  const meta = document.createElement('div'); meta.className = 'photo-meta';
  const title = document.createElement('strong'); title.textContent = label || shortName(file); meta.append(title);
  const facts = [];
  if (quality?.qualityScore !== undefined) facts.push(`Quality ${quality.qualityScore}`);
  if (classification?.category) facts.push(classification.category.replaceAll('_', ' '));
  facts.push(`Your decision: ${decision?.status && decision.status !== 'unreviewed' ? decision.status.replaceAll('_', ' ') : 'Undecided'}`);
  const line = document.createElement('small'); line.textContent = facts.join(' · ') || 'Local thumbnail'; meta.append(line);
  const details = document.createElement('details'); details.className = 'tech-details'; const summary = document.createElement('summary'); summary.textContent = 'Technical details';
  const body = document.createElement('p'); body.textContent = [file || 'No local thumbnail filename', quality ? `Quality score: ${quality.qualityScore ?? 'unknown'}; ${Object.entries(quality.indicators || {}).filter(([, flag]) => flag).map(([name]) => name).join(', ') || 'no flags'}` : '', classification?.evidence?.join('; ') || ''].filter(Boolean).join(' — ');
  details.append(summary, body); meta.append(details);
  if (onDecision) {
    const controls = document.createElement('div'); controls.className = 'group-actions photo-actions';
    for (const [status, text, cls] of [['keep', 'Keep photo', 'keep-action'], ['cleanup_candidate', 'Cleanup candidate', 'cleanup-action'], ['unreviewed', 'Undecided', 'skip-action']]) {
      const button = document.createElement('button'); button.className = `button ${cls}`; button.textContent = text;
      button.addEventListener('click', () => onDecision(status)); controls.append(button);
    }
    meta.append(controls);
  }
  tile.append(frame, meta); return tile;
}

async function loadClassificationMap() {
  if (state.classificationByFile.size) return;
  try { const data = await getJson('/api/classification/results', { cache: 'no-store' }); for (const item of data.results || []) state.classificationByFile.set(item.imageFile, item); } catch {}
}

function isLayoutSensitive(entry) {
  return (entry.files || []).some(file => ['screenshot', 'document', 'receipt_or_bill', 'meme', 'text_heavy_image'].includes(state.classificationByFile.get(file)?.category));
}

function makeDecision(entry, status, selected, imageFile) {
  const key = `${entry.id}:${imageFile || 'group'}`;
  state.pending.set(key, { recommendationId: entry.id, ...(imageFile ? { imageFile } : {}), status, selected });
  notify(status === 'cleanup_candidate' ? 'Marked as your cleanup candidate for review.' : `Saved ${status.replaceAll('_', ' ')} selection locally.`);
  renderRecommendationEntries(state.entries);
}

function renderRecommendationEntries(entries) {
  const grid = $('#photoGrid'); grid.replaceChildren(); grid.classList.add('recommendation-mode');
  if (!entries.length) { grid.innerHTML = '<div class="empty-state">No recommendations in this queue yet. Build recommendations from Settings &amp; Analysis after local analysis is available.</div>'; return; }
  for (const entry of entries) {
    const sensitive = isLayoutSensitive(entry);
    const group = document.createElement('article'); group.className = 'recommendation-group';
    const heading = document.createElement('div'); heading.className = 'group-heading';
    const name = document.createElement('h3'); name.textContent = entry.category.replaceAll('_', ' ');
    const status = document.createElement('span'); status.className = 'confidence'; status.textContent = entry.reviewDecision?.status ? `Your decision: ${entry.reviewDecision.status.replaceAll('_', ' ')}` : 'Your decision: Undecided';
    heading.append(name, status); group.append(heading);
    const reason = document.createElement('p'); reason.className = 'group-reason'; reason.textContent = (entry.reasons || []).join(' '); group.append(reason);
    if (entry.details?.similarityScore !== undefined) { const score = document.createElement('p'); score.className = 'group-reason'; score.textContent = `Cosine similarity score: ${entry.details.similarityScore} (not duplicate probability).`; group.append(score); }
    if (entry.details?.keep && !sensitive) { const keep = entry.details.keep; const factors = keep.ranking?.find(item => item.file === keep.recommendedKeep); const explain = document.createElement('p'); explain.className = 'group-reason'; explain.textContent = `Suggested keep: ${keep.recommendedKeep}. Confidence: ${keep.confidence}. ${keep.uncertainty}${factors ? ` Factors — thumbnail quality ${factors.qualityScore ?? 'unknown'}, resolution ${factors.resolutionScore}, group similarity ${factors.groupSimilarityScore ?? 'unavailable'}.` : ''}`; group.append(explain); }
    if (sensitive) { const warning = document.createElement('div'); warning.className = 'warning'; warning.textContent = 'Manual review required: similar screenshot, document, receipt, meme, or text layouts may contain different information. Review every image individually; layout similarity is not proof of duplicate content.'; group.append(warning); }
    const images = document.createElement('div'); images.className = `group-grid${entry.files?.length === 2 ? ' two-up' : ''}`;
    const keepFile = sensitive ? null : entry.details?.keep?.recommendedKeep;
    const groupDecision = state.pending.get(`${entry.id}:group`) || entry.reviewDecision;
    if (groupDecision?.status) status.textContent = `Your decision: ${groupDecision.status.replaceAll('_', ' ')}`;
    else if (Object.values(entry.photoDecisions || {}).some(Boolean)) status.textContent = 'Individual review saved';
    for (const file of entry.files || []) {
      const decision = state.pending.get(`${entry.id}:${file}`) || entry.photoDecisions?.[file];
      const classification = state.classificationByFile.get(file);
      const rank = entry.details?.keep?.ranking?.find(item => item.file === file);
      const quality = entry.details?.quality || (rank?.qualityScore !== null && rank?.qualityScore !== undefined ? { qualityScore: rank.qualityScore } : entry.details?.qualityScore !== undefined ? { qualityScore: entry.details.qualityScore, indicators: Object.fromEntries((entry.details.indicators || []).map(key => [key, true])) } : null);
      images.append(photoTile(file, { keep: file === keepFile, quality, classification, decision, onDecision: next => makeDecision(entry, next, next === 'keep' || next === 'cleanup_candidate', file) }));
    }
    group.append(images);
    const groupActions = document.createElement('div'); groupActions.className = 'group-actions';
    if (!sensitive && entry.details?.keep?.recommendedKeep) {
      const keep = document.createElement('button'); keep.className = 'button keep-action'; keep.textContent = 'Keep recommended photo';
      keep.addEventListener('click', () => makeDecision(entry, 'keep', true, entry.details.keep.recommendedKeep)); groupActions.append(keep);
    }
    const keepAll = document.createElement('button'); keepAll.className = 'button secondary'; keepAll.textContent = groupDecision?.status === 'keep' ? '✓ Keep all photos in group' : 'Keep all photos in group'; keepAll.addEventListener('click', () => makeDecision(entry, 'keep', true));
    const skip = document.createElement('button'); skip.className = 'button skip-action'; skip.textContent = 'Skip group'; skip.addEventListener('click', () => makeDecision(entry, 'dismissed', false));
    groupActions.append(keepAll, skip); group.append(groupActions); grid.append(group);
  }
}

async function loadPhotoView() {
  const config = views[state.view];
  $('#photosTitle').textContent = state.view === 'all' ? 'All Photos' : config.title;
  $('#photosEyebrow').textContent = state.view === 'all' ? 'LIBRARY' : 'REVIEW QUEUE';
  $('#photosSubtitle').textContent = state.view === 'all' ? 'Browse locally available thumbnails.' : 'Compare locally stored results and record your decision.';
  $('#photoGrid').innerHTML = '<div class="loading-card">Loading saved local results…</div>';
  $('#photoSearch').hidden = state.view !== 'all';
  $('#searchWrap').hidden = state.view !== 'all';
  $('#reviewTools').hidden = state.view === 'all';
  $('#groupNavigation').hidden = state.view === 'all';
  $('#allPagination').hidden = state.view !== 'all';
  $('#previousPage').textContent = state.view === 'all' ? '← Previous' : '← Previous group';
  $('#nextPage').textContent = state.view === 'all' ? 'Next →' : 'Next group →';
  try {
    await loadClassificationMap();
    let data;
    if (state.view === 'all') {
      data = await getJson(`/api/photos?limit=${PAGE_SIZE}&offset=${state.offset}`, { cache: 'no-store' });
      state.total = data.total; renderAllPhotos(data.photos || []);
    } else {
      const itemLimit = state.view === 'all' ? PAGE_SIZE : 1;
      const query = new URLSearchParams({ limit: String(itemLimit), offset: String(state.offset), ...(config.category ? { category: config.category } : {}), ...(config.quality ? { quality: config.quality } : {}), ...(config.status ? { status: config.status } : {}) });
      data = await getJson(`/api/recommendations?${query}`, { cache: 'no-store' });
      let entries = data.entries || [];
      state.entries = entries; state.total = data.total;
      renderRecommendationEntries(entries);
    }
    $('#viewCount').textContent = `${number(state.total)} items`;
    const itemLimit = state.view === 'all' ? PAGE_SIZE : 1;
    const pages = Math.max(1, Math.ceil(state.total / itemLimit));
    if (state.view === 'all') {
      $('#pageInfo').textContent = `Page ${Math.floor(state.offset / itemLimit) + 1} of ${pages}`;
      $('#previousPage').disabled = state.offset === 0; $('#nextPage').disabled = state.offset + itemLimit >= state.total;
    } else {
      $('#groupPosition').textContent = `Group ${state.total ? state.offset + 1 : 0} of ${state.total}`;
      $('#previousGroup').disabled = state.offset === 0; $('#nextGroup').disabled = state.offset + 1 >= state.total;
    }
  } catch (error) { $('#photoGrid').innerHTML = `<div class="empty-state">${error.message}. Build recommendations or check that the local server is running.</div>`; }
}

function renderAllPhotos(photos) {
  const grid = $('#photoGrid'); grid.replaceChildren(); grid.classList.remove('recommendation-mode');
  const query = $('#photoSearch').value.trim().toLowerCase();
  const filtered = photos.filter(photo => !query || (photo.thumbnail || '').toLowerCase().includes(query));
  if (!filtered.length) { grid.innerHTML = '<div class="empty-state">No photos on this page match the filter.</div>'; return; }
  for (const photo of filtered) grid.append(photoTile(photo.thumbnail, { label: shortName(photo.thumbnail), classification: state.classificationByFile.get(photo.thumbnail), quality: null }));
}

async function runJob(button) {
  const status = $('#jobStatus'); const original = button.textContent; button.disabled = true; status.textContent = 'Starting local job…';
  try {
    const response = await getJson(button.dataset.run, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    status.textContent = response.message || 'Job started.';
    for (;;) {
      const job = await getJson(button.dataset.status, { cache: 'no-store' });
      status.textContent = `${job.stage || 'Working'} · ${number(job.current ?? job.processed)} / ${number(job.total)}${job.error ? ` · ${job.error}` : ''}`;
      if (!job.running) break;
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    await loadOverview(); notify('Local job finished.');
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; button.textContent = original; }
}

$$('.nav-item').forEach(button => button.addEventListener('click', () => go(button.dataset.view)));
document.addEventListener('click', event => { const target = event.target.closest('[data-go]'); if (target) go(target.dataset.go); });
$('#refreshOverview').addEventListener('click', loadOverview);
$('#mobileMenu').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
$('#previousPage').addEventListener('click', () => { state.offset = Math.max(0, state.offset - (state.view === 'all' ? PAGE_SIZE : 1)); loadPhotoView(); });
$('#nextPage').addEventListener('click', () => { state.offset += state.view === 'all' ? PAGE_SIZE : 1; loadPhotoView(); });
$('#previousGroup').addEventListener('click', () => { state.offset = Math.max(0, state.offset - 1); loadPhotoView(); });
$('#nextGroup').addEventListener('click', () => { state.offset++; loadPhotoView(); });
$('#photoSearch').addEventListener('input', () => { if (state.view === 'all') loadPhotoView(); });
$('#closeModal').addEventListener('click', () => $('#photoModal').close());
$('#photoModal').addEventListener('click', event => { if (event.target === $('#photoModal')) $('#photoModal').close(); });
$('#saveDecisions').addEventListener('click', async () => {
  if (!state.pending.size) { notify('There are no unsaved decisions.'); return; }
  try {
    const result = await getJson('/api/review-decisions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decisions: [...state.pending.values()] }) });
    state.pending.clear(); notify(`Saved ${number(result.saved)} decisions locally.`); await loadPhotoView(); await loadOverview();
  } catch (error) { notify(`Could not save decisions: ${error.message}`); }
});
$('#exportDecisions').addEventListener('click', async () => {
  try {
    const data = await getJson('/api/review-decisions/export', { cache: 'no-store' });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'smart-photos-review-decisions.json'; link.click(); URL.revokeObjectURL(link.href);
    notify('Review decisions exported locally.');
  } catch (error) { notify(`Export failed: ${error.message}`); }
});
$$('.job-button').forEach(button => button.addEventListener('click', () => runJob(button)));
$('#buildRecommendations').addEventListener('click', async event => {
  const button = event.currentTarget; button.disabled = true; $('#jobStatus').textContent = 'Building recommendations from saved analysis…';
  try { const result = await getJson('/api/recommendations/rebuild', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); $('#jobStatus').textContent = `Built ${number(result.total)} advisory recommendations.`; await loadOverview(); notify('Recommendations refreshed.'); }
  catch (error) { $('#jobStatus').textContent = error.message; } finally { button.disabled = false; }
});

loadOverview();
