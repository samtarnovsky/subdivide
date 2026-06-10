/**
 * add-jurisdiction-rules.js — run once: node add-jurisdiction-rules.js
 *
 * 1. Adds jurisdiction rules schema + endpoints to server/index.js
 * 2. Modifies /api/library/import to run dual Opus extraction
 *    (site data + jurisdiction-level rules) on every DD report import
 */
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'server/index.js');
let src = fs.readFileSync(target, 'utf8');

// ── Jurisdiction rules config helpers ────────────────────────────────────────
const JRULES_DIR = path.join(__dirname, 'config/jurisdictions');
if (!fs.existsSync(JRULES_DIR)) fs.mkdirSync(JRULES_DIR, { recursive: true });

const rulesEndpoints = `
// ══════════════════════════════════════════════════════════════════════════════
// JURISDICTION KNOWLEDGE BASE
// Municipal rules extracted from DD reports — self-populates over time
// ══════════════════════════════════════════════════════════════════════════════

const JRULES_DIR = path.join(__dirname, '../config/jurisdictions');
if (!fs.existsSync(JRULES_DIR)) fs.mkdirSync(JRULES_DIR, { recursive: true });

function slugify(s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g,''); }
function jRulesPath(muni) { return path.join(JRULES_DIR, slugify(muni) + '.json'); }

function loadJRules(municipality) {
  const p = jRulesPath(municipality);
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
}

function saveJRules(municipality, data) {
  const p = jRulesPath(municipality);
  const existing = loadJRules(municipality) || {};
  // Deep merge — never overwrite a known value with null
  const merged = deepMerge(existing, data);
  merged.municipality = municipality;
  merged.slug = slugify(municipality);
  merged.last_updated = new Date().toISOString();
  merged.source_documents = Array.from(new Set([...(existing.source_documents||[]), ...(data.source_documents||[])]));
  fs.writeFileSync(p, JSON.stringify(merged, null, 2));
  return merged;
}

function deepMerge(target, source) {
  const out = Object.assign({}, target);
  Object.keys(source).forEach(k => {
    if (source[k] === null || source[k] === undefined) return; // never overwrite with null
    if (typeof source[k] === 'object' && !Array.isArray(source[k]) && source[k] !== null) {
      out[k] = deepMerge(target[k] || {}, source[k]);
    } else {
      out[k] = source[k];
    }
  });
  return out;
}

// ── GET /api/jrules/:municipality ─────────────────────────────────────────────
app.get('/api/jrules/:municipality', (req, res) => {
  const muni = decodeURIComponent(req.params.municipality);
  const rules = loadJRules(muni);
  if (!rules) return res.json({ known: false, municipality: muni });
  res.json({ known: true, ...rules });
});

// ── GET /api/jrules ───────────────────────────────────────────────────────────
app.get('/api/jrules', (req, res) => {
  const files = fs.readdirSync(JRULES_DIR).filter(f => f.endsWith('.json'));
  const list = files.map(f => {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(JRULES_DIR, f), 'utf8'));
      return { municipality: d.municipality, slug: d.slug, last_updated: d.last_updated, source_count: (d.source_documents||[]).length };
    } catch { return null; }
  }).filter(Boolean);
  res.json(list);
});

// ── PATCH /api/jrules/:municipality ───────────────────────────────────────────
// Manual override of any rule field
app.patch('/api/jrules/:municipality', (req, res) => {
  const muni = decodeURIComponent(req.params.municipality);
  const updated = saveJRules(muni, req.body);
  res.json({ ok: true, rules: updated });
});

// ── DELETE /api/jrules/:municipality ──────────────────────────────────────────
app.delete('/api/jrules/:municipality', (req, res) => {
  const p = jRulesPath(decodeURIComponent(req.params.municipality));
  if (fs.existsSync(p)) fs.unlinkSync(p);
  res.json({ ok: true });
});

`;

// ── Jurisdiction rules extraction prompt ─────────────────────────────────────
const RULES_PROMPT = `You are a land development expert reviewing a Due Diligence or engineering report.
Extract ALL jurisdiction-level development standards that would apply to ANY residential project in this municipality — not site-specific facts.

Return ONLY valid JSON matching this schema (use null for anything not found):
{
  "municipality": string (e.g. "Wake County NC", "Durham NC", "Apex NC"),
  "jurisdiction_type": "county|city|town",
  "rules": {
    "rca_pct": number,
    "rca_label": string (e.g. "Tree Conservation Area", "Resource Conservation Area"),
    "cul_de_sac_max_length_ft": number,
    "block_length_min_ft": number,
    "block_length_max_ft": number,
    "road_row": { "local_ft": number, "minor_collector_ft": number, "major_collector_ft": number },
    "min_access_points": { "comment": string, "thresholds": [{ "units_above": number, "min_access_points": number }] },
    "play_lawn_min_acres": number,
    "play_lawn_pct_of_ros": number,
    "amenity_required_above_units": number,
    "amenity_min_acres": number,
    "entrance_median_required": boolean,
    "entrance_median_min_length_ft": number,
    "lot_widths": { "TH24_ft": number, "SF40_ft": number, "SF50_ft": number, "SF60_ft": number },
    "min_lot_area_sf": { "TH24": number, "SF40": number, "SF50": number, "SF60": number },
    "max_lot_coverage_pct": number,
    "tia_threshold_units": number,
    "perimeter_buffer_ft": number,
    "buffers_by_adjacency": {
      "highway_arterial_ft": number, "railroad_ft": number,
      "commercial_ft": number, "industrial_ft": number,
      "residential_ft": number
    },
    "open_space_pct": number,
    "supplemental_open_space_pct": number,
    "non_res_area_pct": number,
    "max_impervious_pct": number,
    "scm_required": boolean,
    "tca_required_pct": number
  },
  "proximity_rules": [
    {
      "trigger": string (e.g. "I-540", "US-1", "watershed overlay", "flood zone"),
      "condition": string (e.g. "adjacent", "within 500ft", "overlay"),
      "buffer_ft": number,
      "buffer_type": string (e.g. "Type A", "Type B", "riparian"),
      "side": string (e.g. "west side", "all sides", null),
      "notes": string
    }
  ],
  "confidence": "high|medium|low",
  "sources_cited": string[]
}`;

// ── Modified library import with dual extraction ──────────────────────────────
const dualExtractFn = `
// Jurisdiction rules extraction (second Opus call per import)
async function extractJurisdictionRules(text, filename) {
  try {
    const msg = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 3000,
      messages: [{
        role: 'user',
        content: \`${RULES_PROMPT.replace(/`/g, '\\`')}

DOCUMENT (\${filename}):
\${text}\`
      }]
    });
    const raw = msg.content[0].text;
    const match = raw.match(/\\{[\\s\\S]*\\}/);
    return match ? JSON.parse(match[0]) : null;
  } catch(e) {
    console.warn('Jurisdiction rules extraction error:', e.message);
    return null;
  }
}

`;

// Insert dual extraction function before the library import route
const insertBeforeLibImport = 'app.post(\'/api/library/import\'';
if (!src.includes('extractJurisdictionRules')) {
  src = src.replace(insertBeforeLibImport, dualExtractFn + insertBeforeLibImport);
}

// Add rules endpoints before static serving
const markerStatic = '// ─── Serve React build in production';
if (src.includes(markerStatic) && !src.includes('JURISDICTION KNOWLEDGE BASE')) {
  src = src.replace(markerStatic, rulesEndpoints + markerStatic);
}

// Patch the library import handler to call extractJurisdictionRules after site data extraction
const oldSaveEntry = `      idx.entries.push(entry);
      results.push({ success: true, id, name: extracted.projectName || file.originalname });`;
const newSaveEntry = `      idx.entries.push(entry);

      // Extract and persist jurisdiction-level rules from this document
      if (extracted.projectName || text.length > 500) {
        const jRules = await extractJurisdictionRules(text, file.originalname);
        if (jRules && jRules.municipality) {
          jRules.source_documents = [file.originalname];
          saveJRules(jRules.municipality, jRules);
          entry.municipality = jRules.municipality;
          entry.jurisdiction_rules_extracted = true;
          console.log('Jurisdiction rules extracted for:', jRules.municipality, '(confidence:', jRules.confidence + ')');
        }
      }

      results.push({ success: true, id, name: extracted.projectName || file.originalname, municipality: entry.municipality });`;

if (src.includes(oldSaveEntry)) {
  src = src.replace(oldSaveEntry, newSaveEntry);
  console.log('✓ Patched library import with dual extraction');
} else {
  console.warn('⚠ Could not patch library import — string not found. Add extractJurisdictionRules call manually.');
}

fs.writeFileSync(target, src);
console.log('✓ Jurisdiction rules system added to server/index.js');

// Write Wake County seed config
const wakeRules = {
  municipality: 'Wake County NC',
  slug: 'wake-county-nc',
  last_updated: new Date().toISOString(),
  source_documents: ['seed_config'],
  rules: {
    rca_pct: 22,
    rca_label: 'Tree Conservation Area',
    cul_de_sac_max_length_ft: 500,
    block_length_min_ft: 200,
    block_length_max_ft: 1200,
    road_row: { local_ft: 50, minor_collector_ft: 60, major_collector_ft: 60 },
    min_access_points: {
      comment: 'Based on site access standards',
      thresholds: [{ units_above: 0, min_access_points: 1 }, { units_above: 100, min_access_points: 2 }]
    },
    play_lawn_min_acres: 0.25,
    play_lawn_pct_of_ros: null,
    amenity_required_above_units: 50,
    amenity_min_acres: 2.0,
    entrance_median_required: null,
    lot_widths: { TH24_ft: 24, SF40_ft: 40, SF50_ft: 50, SF60_ft: 60 },
    max_lot_coverage_pct: 65,
    tia_threshold_units: 100,
    perimeter_buffer_ft: 30,
    buffers_by_adjacency: { highway_arterial_ft: 100, railroad_ft: 50, commercial_ft: 15, industrial_ft: 25, residential_ft: 10 },
    open_space_pct: 3.5,
    supplemental_open_space_pct: 5,
    non_res_area_pct: 5,
    max_impervious_pct: 24,
    scm_required: true,
    tca_required_pct: 22
  },
  proximity_rules: [
    { trigger: 'I-540', condition: 'adjacent', buffer_ft: 100, buffer_type: 'Type A', side: 'all sides', notes: 'NCDOT right-of-way buffer' },
    { trigger: 'I-40', condition: 'adjacent', buffer_ft: 100, buffer_type: 'Type A', side: 'all sides', notes: 'NCDOT right-of-way buffer' },
    { trigger: 'US-1', condition: 'adjacent', buffer_ft: 75, buffer_type: 'Type B', side: 'all sides', notes: 'NCDOT right-of-way buffer' },
    { trigger: 'watershed_overlay', condition: 'overlay', buffer_ft: 100, buffer_type: 'riparian', side: null, notes: 'Jordan Lake watershed rules apply in portions of SW Wake County' },
    { trigger: 'perennial_stream', condition: 'adjacent', buffer_ft: 100, buffer_type: 'riparian', side: 'both', notes: '50ft undisturbed + 50ft managed per Wake County' },
    { trigger: 'intermittent_stream', condition: 'adjacent', buffer_ft: 50, buffer_type: 'riparian', side: 'both', notes: '50ft buffer, may reduce to 30ft in some zones' }
  ],
  confidence: 'high'
};

const durhamRules = {
  municipality: 'Durham NC',
  slug: 'durham-nc',
  last_updated: new Date().toISOString(),
  source_documents: ['seed_config'],
  rules: {
    rca_pct: null,
    rca_label: 'Resource Conservation Area',
    cul_de_sac_max_length_ft: 600,
    block_length_min_ft: 200,
    block_length_max_ft: 1200,
    road_row: { local_ft: 50, minor_collector_ft: 60, major_collector_ft: 70 },
    min_access_points: { comment: 'Durham LDC — verify latest version', thresholds: [{ units_above: 0, min_access_points: 1 }, { units_above: 75, min_access_points: 2 }] },
    play_lawn_min_acres: 0.25,
    amenity_required_above_units: 75,
    amenity_min_acres: 1.5,
    entrance_median_required: null,
    lot_widths: { TH24_ft: 22, SF40_ft: 40, SF50_ft: 50, SF60_ft: 60 },
    max_lot_coverage_pct: 70,
    tia_threshold_units: 75,
    perimeter_buffer_ft: 25,
    buffers_by_adjacency: { highway_arterial_ft: 100, railroad_ft: 50, commercial_ft: 20, industrial_ft: 30, residential_ft: 10 },
    open_space_pct: 5,
    max_impervious_pct: 24,
    scm_required: true,
    tca_required_pct: null
  },
  proximity_rules: [
    { trigger: 'I-85', condition: 'adjacent', buffer_ft: 100, buffer_type: 'Type A', side: 'all sides', notes: 'NCDOT ROW buffer' },
    { trigger: 'I-40', condition: 'adjacent', buffer_ft: 100, buffer_type: 'Type A', side: 'all sides', notes: 'NCDOT ROW buffer' },
    { trigger: 'perennial_stream', condition: 'adjacent', buffer_ft: 100, buffer_type: 'riparian', side: 'both', notes: 'Durham riparian buffer per LDC' }
  ],
  confidence: 'medium',
  notes: 'Durham new LDC published 2025 — verify all values against current document'
};

fs.writeFileSync(path.join(JRULES_DIR, 'wake-county-nc.json'), JSON.stringify(wakeRules, null, 2));
fs.writeFileSync(path.join(JRULES_DIR, 'durham-nc.json'), JSON.stringify(durhamRules, null, 2));
console.log('✓ Seed configs written for Wake County NC and Durham NC');
