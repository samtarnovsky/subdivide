/**
 * add-jurisdiction-routes.js — run once with: node add-jurisdiction-routes.js
 * Adds jurisdiction config, caching, extraction, and auto-discovery endpoints.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const target = path.join(__dirname, 'server/index.js');
let src = fs.readFileSync(target, 'utf8');

const routes = `
// ══════════════════════════════════════════════════════════════════════════════
// JURISDICTION CONFIG & ORDINANCE SYSTEM
// ══════════════════════════════════════════════════════════════════════════════

const JCONFIG_PATH   = path.join(__dirname, '../config/jurisdictions.json');
const JCACHE_DIR     = path.join(__dirname, '../library/jurisdictions');
const crypto_mod     = require('crypto');

// Ensure dirs exist
if (!fs.existsSync(JCACHE_DIR)) fs.mkdirSync(JCACHE_DIR, { recursive: true });
if (!fs.existsSync(path.dirname(JCONFIG_PATH))) fs.mkdirSync(path.dirname(JCONFIG_PATH), { recursive: true });
if (!fs.existsSync(JCONFIG_PATH)) {
  fs.writeFileSync(JCONFIG_PATH, JSON.stringify({ jurisdictions: {}, update_interval_days: 30, version: '1.0' }, null, 2));
}

function loadJConfig() { return JSON.parse(fs.readFileSync(JCONFIG_PATH, 'utf8')); }
function saveJConfig(cfg) { fs.writeFileSync(JCONFIG_PATH, JSON.stringify(cfg, null, 2)); }
function jCachePath(slug) { return path.join(JCACHE_DIR, slug + '.json'); }
function loadJCache(slug) {
  const p = jCachePath(slug);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}
function saveJCache(slug, data) { fs.writeFileSync(jCachePath(slug), JSON.stringify(data, null, 2)); }

// ── GET /api/jurisdiction?county=Wake+County+NC ──────────────────────────────
// Returns cached extracted standards if available and fresh, else null
app.get('/api/jurisdiction', async (req, res) => {
  const { county } = req.query;
  if (!county) return res.status(400).json({ error: 'county required' });

  const cfg = loadJConfig();
  const jur = cfg.jurisdictions[county];
  if (!jur) return res.json({ known: false, county });

  const cached = loadJCache(jur.slug);
  const UPDATE_MS = (cfg.update_interval_days || 30) * 86400000;
  const needsUpdate = !cached || !jur.last_checked ||
    (Date.now() - new Date(jur.last_checked).getTime() > UPDATE_MS);

  if (!needsUpdate && cached) {
    return res.json({ known: true, fresh: true, jurisdiction: jur, standards: cached });
  }

  res.json({ known: true, fresh: false, jurisdiction: jur, standards: cached || null, needsExtraction: true });
});

// ── POST /api/jurisdiction/extract ───────────────────────────────────────────
// Downloads ordinance PDF and uses Opus to extract dimensional standards
app.post('/api/jurisdiction/extract', async (req, res) => {
  const { county } = req.body;
  if (!county) return res.status(400).json({ error: 'county required' });

  const cfg = loadJConfig();
  const jur = cfg.jurisdictions[county];
  if (!jur) return res.status(404).json({ error: 'Jurisdiction not in config. Use /discover first.' });

  const udoUrl = jur.udo_pdf_url || jur.udo_url;
  if (!udoUrl) return res.status(400).json({ error: 'No ordinance URL configured for this jurisdiction' });

  try {
    // Fetch the ordinance PDF
    console.log('Fetching ordinance for', county, 'from', udoUrl);
    const pdfRes = await fetch(udoUrl, { timeout: 30000, headers: { 'User-Agent': 'SUBDIVIDE/1.0 LandDevelopmentTool' } });
    if (!pdfRes.ok) throw new Error('HTTP ' + pdfRes.status + ' fetching ordinance PDF');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    const hash = crypto_mod.createHash('md5').update(pdfBuf).digest('hex');

    // Check if content changed
    const cached = loadJCache(jur.slug);
    if (cached && jur.source_hash === hash) {
      cfg.jurisdictions[county].last_checked = new Date().toISOString();
      saveJConfig(cfg);
      return res.json({ unchanged: true, standards: cached });
    }

    // Parse PDF text
    const pdfParse = require('pdf-parse');
    const pdfData = await pdfParse(pdfBuf);
    const text = pdfData.text.slice(0, 20000);

    // Extract with Opus
    const msg = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 3000,
      messages: [{
        role: 'user',
        content: \`You are a land-use regulations expert. Extract ALL dimensional and development standards from this \${county} ordinance. Return a comprehensive JSON object including:
{
  "residentialZones": [{ "name": string, "minLotArea": number (sqft), "minLotWidth": number (ft), "frontSetback": number, "rearSetback": number, "sideSetback": number, "maxHeight": number, "maxCoverage": number (%) }],
  "treeConservation": { "requiredPct": number, "creditAreas": string[], "canopyCredit": string },
  "stormwater": { "maxImpervious": number (%), "scmRequired": boolean, "treatmentStandard": string },
  "openSpace": { "requiredPct": number, "rosMinSize": number (acres) },
  "subdivision": { "maxDensity": number (du/ac), "minRoadROW": number (ft), "localStreetROW": number, "collectorROW": number },
  "buffers": { "perimeterBuffer": number (ft), "streamBuffer": number (ft), "wetlandBuffer": number (ft) },
  "source": "${county}",
  "effectiveDate": string,
  "notes": string
}
ORDINANCE TEXT:
\${text}\`
      }]
    });

    const raw = msg.content[0].text;
    const match = raw.match(/\\{[\\s\\S]*\\}/);
    const standards = match ? JSON.parse(match[0]) : { notes: raw, source: county };

    // Save cache and update config
    saveJCache(jur.slug, standards);
    cfg.jurisdictions[county].last_checked = new Date().toISOString();
    cfg.jurisdictions[county].source_hash = hash;
    saveJConfig(cfg);

    console.log('Jurisdiction extracted:', county);
    res.json({ standards, county, hash, extracted: true });
  } catch (err) {
    console.error('Jurisdiction extract error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── POST /api/jurisdiction/discover ──────────────────────────────────────────
// Uses Opus with web_search to find ordinance URLs for unknown jurisdictions
app.post('/api/jurisdiction/discover', async (req, res) => {
  const { county, state, planningJurisdiction } = req.body;
  const jurisdiction = planningJurisdiction || county;
  if (!jurisdiction) return res.status(400).json({ error: 'county or planningJurisdiction required' });

  try {
    console.log('Discovering ordinances for:', jurisdiction);
    const msg = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 2000,
      tools: [{
        type: 'computer_use_20250124',
        name: 'web_search',
      }],
      messages: [{
        role: 'user',
        content: \`Search the web and find the official ordinance/UDO/LDC URLs for \${jurisdiction}\${state ? ', ' + state : ''}.

Find:
1. The primary zoning/land development ordinance (UDO, LDC, or Zoning Ordinance) — prefer direct PDF link
2. Tree conservation or protection ordinance
3. Stormwater management ordinance or design manual

Return ONLY a JSON object:
{
  "jurisdiction": "\${jurisdiction}",
  "udo_url": "https://...",
  "udo_pdf_url": "https://... (direct PDF if found)",
  "tree_ordinance_url": "https://...",
  "stormwater_url": "https://...",
  "notes": "any relevant notes about recent updates or changes",
  "confidence": "high|medium|low"
}\`
      }]
    });

    const raw = msg.content.find(c => c.type === 'text')?.text || '';
    const match = raw.match(/\\{[\\s\\S]*\\}/);
    if (!match) throw new Error('No JSON in Opus response');
    const discovered = JSON.parse(match[0]);

    // Add to jurisdictions config
    const cfg = loadJConfig();
    const slug = jurisdiction.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    cfg.jurisdictions[jurisdiction] = {
      slug,
      state: state || '',
      county: county || jurisdiction,
      udo_url:            discovered.udo_url || null,
      udo_pdf_url:        discovered.udo_pdf_url || null,
      tree_ordinance_url: discovered.tree_ordinance_url || null,
      stormwater_url:     discovered.stormwater_url || null,
      notes:              discovered.notes || '',
      last_checked:       null,
      source_hash:        null,
      auto_discovered:    true,
      discovery_date:     new Date().toISOString(),
    };
    saveJConfig(cfg);

    res.json({ discovered, added: true, jurisdiction });
  } catch (err) {
    console.error('Jurisdiction discover error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/jurisdiction/list ────────────────────────────────────────────────
app.get('/api/jurisdiction/list', (req, res) => {
  const cfg = loadJConfig();
  const list = Object.entries(cfg.jurisdictions).map(([name, jur]) => ({
    name,
    slug: jur.slug,
    hasPdfUrl: !!jur.udo_pdf_url,
    hasCache: !!loadJCache(jur.slug),
    lastChecked: jur.last_checked,
    autoDiscovered: !!jur.auto_discovered,
  }));
  res.json(list);
});

`;

const marker = '// ─── Serve React build in production';
if (src.includes(marker)) {
  src = src.replace(marker, routes + marker);
} else {
  src = src.replace('app.listen(PORT', routes + 'app.listen(PORT');
}
fs.writeFileSync(target, src);
console.log('✓ Jurisdiction routes added to server/index.js');
