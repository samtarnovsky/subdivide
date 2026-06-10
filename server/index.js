require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const fetch = require('node-fetch');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const Anthropic = require('@anthropic-ai/sdk');
const PDFDocument = require('pdfkit');
const pdfParse = require('pdf-parse');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// ─── Directory setup ─────────────────────────────────────────────────────────
const PROJECTS_DIR = path.join(__dirname, '../projects');
const LIBRARY_DIR  = path.join(__dirname, '../library');
const LIBRARY_INDEX = path.join(LIBRARY_DIR, 'index.json');

[PROJECTS_DIR, LIBRARY_DIR].forEach(d => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});
if (!fs.existsSync(LIBRARY_INDEX)) {
  fs.writeFileSync(LIBRARY_INDEX, JSON.stringify({ entries: [] }, null, 2));
}

// ─── ArcGIS Parcel Proxy ──────────────────────────────────────────────────────
const ARCGIS_BASE = 'https://maps.wakegov.com/arcgis/rest/services/Property/Parcels/MapServer/0';

app.get('/api/parcel/pin/:pin', async (req, res) => {
  const { pin } = req.params;
  const url = `${ARCGIS_BASE}/query?where=PIN_NUM%3D%27${encodeURIComponent(pin)}%27&outFields=*&returnGeometry=true&outSR=4326&f=geojson`;
  try {
    const response = await fetch(url, { timeout: 15000 });
    if (!response.ok) throw new Error(`ArcGIS HTTP ${response.status}`);
    const data = await response.json();
    if (!data.features || data.features.length === 0) {
      return res.status(404).json({ error: 'Parcel not found', pin });
    }
    res.json(data.features[0]);


  } catch (err) {
    console.error('ArcGIS proxy error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/parcel/search', async (req, res) => {
  const { q } = req.query;
  if (!q) return res.status(400).json({ error: 'Missing query param q' });
  const where = encodeURIComponent(`PIN_NUM LIKE '%${q}%'`);
  const url = `${ARCGIS_BASE}/query?where=${where}&outFields=PIN_NUM,SITE_ADDRESS,TOTAL_ACRES&returnGeometry=false&resultRecordCount=10&f=json`;
  try {
    const response = await fetch(url, { timeout: 15000 });
    const data = await response.json();
    const results = (data.features || []).map(f => f.attributes);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Projects API ─────────────────────────────────────────────────────────────
app.get('/api/projects', (req, res) => {
  const files = fs.readdirSync(PROJECTS_DIR).filter(f => f.endsWith('.json'));
  const projects = files.map(f => {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, f), 'utf8'));
      return { id: data.id, name: data.name, updatedAt: data.updatedAt, acreage: data.acreage };
    } catch { return null; }
  }).filter(Boolean);
  res.json(projects);
});

app.get('/api/projects/:id', (req, res) => {
  const file = path.join(PROJECTS_DIR, `${req.params.id}.json`);
  if (!fs.existsSync(file)) return res.status(404).json({ error: 'Not found' });
  res.json(JSON.parse(fs.readFileSync(file, 'utf8')));
});

app.post('/api/projects', (req, res) => {
  const project = { id: uuidv4(), updatedAt: new Date().toISOString(), ...req.body };
  fs.writeFileSync(path.join(PROJECTS_DIR, `${project.id}.json`), JSON.stringify(project, null, 2));
  res.json({ id: project.id });
});

app.put('/api/projects/:id', (req, res) => {
  const file = path.join(PROJECTS_DIR, `${req.params.id}.json`);
  const project = { ...req.body, id: req.params.id, updatedAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(project, null, 2));
  res.json({ ok: true });
});

app.delete('/api/projects/:id', (req, res) => {
  const file = path.join(PROJECTS_DIR, `${req.params.id}.json`);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  res.json({ ok: true });
});

// ─── OSM Overpass Proxy ───────────────────────────────────────────────────────
// Accepts the Overpass QL query in the POST body (plain text) to avoid
// URL-length limits and GET-param encoding issues with multi-line queries.
app.post('/api/overpass', async (req, res) => {
  // Body is JSON { query: "..." } — express.json() middleware handles it.
  const query = (req.body && req.body.query) || '';
  if (!query) return res.status(400).json({ error: 'Missing query in body' });

  // Multiple public Overpass endpoints — try each in order until one succeeds.
  // User-Agent is required: Overpass rejects server-side requests without one (HTTP 406).
  const OVERPASS_MIRRORS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.openstreetmap.ru/api/interpreter',
  ];
  const HEADERS = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': 'Subdivide/1.0 (Lennar land development tool)',
  };
  const encoded = `data=${encodeURIComponent(query)}`;

  const tryMirror = async (url) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: HEADERS,
      body: encoded,
      timeout: 28000,
    });
    if (!response.ok) throw new Error(`Overpass HTTP ${response.status} from ${url}`);
    return response.json();
  };

  try {
    let data, lastErr;
    for (const mirror of OVERPASS_MIRRORS) {
      try {
        data = await tryMirror(mirror);
        console.log(`[overpass] OK via ${mirror} — ${(data.elements || []).length} elements`);
        break;
      } catch (e) {
        console.warn(`[overpass] ${mirror} failed: ${e.message}`);
        lastErr = e;
        // brief pause before trying next mirror
        await new Promise(r => setTimeout(r, 800));
      }
    }
    if (!data) throw lastErr || new Error('All Overpass mirrors failed');
    res.json(data);
  } catch (err) {
    console.error('[overpass] proxy error:', err.message);
    res.status(502).json({ error: err.message });
  }
});

// ─── UDO PDF Parsing ──────────────────────────────────────────────────────────
const udoUpload = multer({ dest: require('path').join(__dirname, '../tmp/udo_uploads') });
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

app.post('/api/udo/parse', udoUpload.single('pdf'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const pdfBuffer = fs.readFileSync(req.file.path);
    const pdfData = await pdfParse(pdfBuffer);
    const text = pdfData.text.slice(0, 12000);

    const message = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 2048,
      messages: [{
        role: 'user',
        content: `You are a land-use regulations expert. Extract zoning standards from this UDO/ordinance text. Return a JSON object with these fields (use null if not found):
{
  "minLotWidth": number (feet),
  "minLotArea": number (sq ft),
  "frontSetback": number (feet),
  "rearSetback": number (feet),
  "sideSetback": number (feet),
  "maxBuildingHeight": number (feet),
  "maxLotCoverage": number (percent 0-100),
  "openSpaceRequired": number (percent 0-100),
  "parkingSpacesPerUnit": number,
  "allowedUses": string[],
  "notes": string
}
UDO TEXT:
${text}`
      }]
    });

    const raw = message.content[0].text;
    const match = raw.match(/\{[\s\S]*\}/);
    const standards = match ? JSON.parse(match[0]) : { notes: raw };
    fs.unlinkSync(req.file.path);
    res.json(standards);
  } catch (err) {
    console.error('UDO parse error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Library API ─────────────────────────────────────────────────────────────
const libUpload = multer({ dest: require('path').join(__dirname, '../tmp/lib_uploads'), limits: { fileSize: 50 * 1024 * 1024 } });

function loadLibraryIndex() {
  return JSON.parse(fs.readFileSync(LIBRARY_INDEX, 'utf8'));
}
function saveLibraryIndex(data) {
  fs.writeFileSync(LIBRARY_INDEX, JSON.stringify(data, null, 2));
}

// Feature vector fields for cosine similarity
const FEATURE_FIELDS = ['acreage', 'totalLots', 'density', 'thPct', 'sf40Pct', 'sf50Pct', 'sf60Pct', 'tcaPct'];

function toVector(entry) {
  return FEATURE_FIELDS.map(f => parseFloat(entry[f]) || 0);
}

function cosineSimilarity(a, b) {
  const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
  const magA = Math.sqrt(a.reduce((s, v) => s + v * v, 0));
  const magB = Math.sqrt(b.reduce((s, v) => s + v * v, 0));
  if (magA === 0 || magB === 0) return 0;
  return dot / (magA * magB);
}

app.get('/api/library', (req, res) => {
  const idx = loadLibraryIndex();
  res.json(idx.entries || []);
});


// Jurisdiction rules extraction (second Opus call per import)
async function extractJurisdictionRules(text, filename) {
  try {
    const msg = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 3000,
      messages: [{
        role: 'user',
        content: `You are a land development expert reviewing a Due Diligence or engineering report.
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
}

DOCUMENT (${filename}):
${text}`
      }]
    });
    const raw = msg.content[0].text;
    const match = raw.match(/\{[\s\S]*\}/);
    return match ? JSON.parse(match[0]) : null;
  } catch(e) {
    console.warn('Jurisdiction rules extraction error:', e.message);
    return null;
  }
}

app.post('/api/library/import', libUpload.array('files'), async (req, res) => {
  const files = req.files;
  if (!files || files.length === 0) return res.status(400).json({ error: 'No files uploaded' });

  const results = [];
  const idx = loadLibraryIndex();
  if (!idx.entries) idx.entries = [];

  for (const file of files) {
    try {
      const pdfBuffer = fs.readFileSync(file.path);
      const pdfData = await pdfParse(pdfBuffer);
      const text = pdfData.text.slice(0, 15000);

      const message = await anthropic.messages.create({
        model: 'claude-opus-4-6',
        max_tokens: 2048,
        messages: [{
          role: 'user',
          content: `You are a land development expert. Extract site data from this subdivision concept sketch or plan document. Return JSON with these exact fields (use null if not found):
{
  "projectName": string,
  "location": string,
  "acreage": number,
  "totalLots": number,
  "density": number (du/ac),
  "thPct": number (townhome % 0-100),
  "sf40Pct": number (40ft SF % 0-100),
  "sf50Pct": number (50ft SF % 0-100),
  "sf60Pct": number (60ft SF % 0-100),
  "tcaPct": number (tree conservation area % 0-100),
  "rosPct": number (recreation open space % 0-100),
  "scmCount": number (stormwater control measures),
  "roadLinealFt": number,
  "engineer": string,
  "date": string
}
DOCUMENT TEXT:
${text}`
        }]
      });

      const raw = message.content[0].text;
      const match = raw.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('No JSON found in response');
      const extracted = JSON.parse(match[0]);

      const id = uuidv4();
      const destPath = path.join(LIBRARY_DIR, `${id}.pdf`);
      fs.copyFileSync(file.path, destPath);

      const entry = {
        id,
        filename: file.originalname,
        importedAt: new Date().toISOString(),
        ...extracted,
        vector: toVector(extracted)
      };

      idx.entries.push(entry);
      results.push({ success: true, id, name: extracted.projectName || file.originalname });
      fs.unlinkSync(file.path);
    } catch (err) {
      console.error(`Library import error for ${file.originalname}:`, err.message);
      results.push({ success: false, filename: file.originalname, error: err.message });
      try { fs.unlinkSync(file.path); } catch {}
    }
  }

  saveLibraryIndex(idx);
  res.json({ results });
});

app.post('/api/library/similar', (req, res) => {
  const { acreage, totalLots, density, thPct, sf40Pct, sf50Pct, sf60Pct, tcaPct } = req.body;
  const query = { acreage, totalLots, density, thPct, sf40Pct, sf50Pct, sf60Pct, tcaPct };
  const queryVec = toVector(query);

  const idx = loadLibraryIndex();
  const entries = idx.entries || [];

  const scored = entries.map(e => ({
    ...e,
    similarity: cosineSimilarity(queryVec, e.vector || toVector(e))
  })).sort((a, b) => b.similarity - a.similarity).slice(0, 3);

  // Sanity check: compare density against reference average
  const avgDensity = entries.length > 0
    ? entries.reduce((s, e) => s + (parseFloat(e.density) || 0), 0) / entries.length
    : null;

  const sanityWarning = avgDensity && density && density > avgDensity * 1.2
    ? `Computed yield (${density.toFixed(2)} du/ac) exceeds library average (${avgDensity.toFixed(2)} du/ac) by more than 20%. Please verify.`
    : null;

  res.json({ similar: scored, avgDensity, sanityWarning });
});

// ─── Save sketch-generated layout to library (with decision capture + rating) ──
// Unlike /api/library/import (PDF ingestion), this accepts a live sketch result.
app.post('/api/library/sketch', (req, res) => {
  const { projectName, siteData, decisions, rating } = req.body;
  if (!siteData) return res.status(400).json({ error: 'siteData required' });

  const id = uuidv4();
  const entry = {
    id,
    source: 'sketch',
    projectName: projectName || siteData.projectName || 'Untitled',
    importedAt: new Date().toISOString(),
    // Scalar site data (same fields as PDF imports for similarity search)
    acreage:     siteData.acreage,
    totalLots:   siteData.totalLots,
    density:     siteData.density,
    thPct:       siteData.thPct,
    sf40Pct:     siteData.sf40Pct,
    sf50Pct:     siteData.sf50Pct,
    sf60Pct:     siteData.sf60Pct,
    tcaPct:      siteData.tcaPct,
    rcaPct:      siteData.rcaPct,
    rosPct:      siteData.rosPct,
    scmCount:    siteData.scmCount,
    roadLinealFt:siteData.roadLinealFt,
    countByProduct: siteData.countByProduct || null,
    // Decision capture fields
    decisions: decisions || null,
    // Training label
    rating: (typeof rating === 'number' && rating >= 1 && rating <= 5) ? rating : null,
    // Feature vector for cosine similarity
    vector: toVector({
      acreage:  siteData.acreage,
      totalLots:siteData.totalLots,
      density:  siteData.density,
      thPct:    siteData.thPct,
      sf40Pct:  siteData.sf40Pct,
      sf50Pct:  siteData.sf50Pct,
      sf60Pct:  siteData.sf60Pct,
      tcaPct:   siteData.tcaPct,
    }),
  };

  const idx = loadLibraryIndex();
  if (!idx.entries) idx.entries = [];
  idx.entries.push(entry);
  saveLibraryIndex(idx);

  console.log(`Library sketch saved: ${entry.projectName} (${entry.acreage} AC, rating=${entry.rating ?? 'unrated'})`);
  res.json({ id });
});

app.delete('/api/library/:id', (req, res) => {
  const idx = loadLibraryIndex();
  idx.entries = (idx.entries || []).filter(e => e.id !== req.params.id);
  saveLibraryIndex(idx);
  const pdfPath = path.join(LIBRARY_DIR, `${req.params.id}.pdf`);
  if (fs.existsSync(pdfPath)) fs.unlinkSync(pdfPath);
  res.json({ ok: true });
});

app.post('/api/library/:id/reprocess', async (req, res) => {
  const idx = loadLibraryIndex();
  const entry = (idx.entries || []).find(e => e.id === req.params.id);
  if (!entry) return res.status(404).json({ error: 'Not found' });

  const pdfPath = path.join(LIBRARY_DIR, `${req.params.id}.pdf`);
  if (!fs.existsSync(pdfPath)) return res.status(404).json({ error: 'PDF file missing' });

  try {
    const pdfBuffer = fs.readFileSync(pdfPath);
    const pdfData = await pdfParse(pdfBuffer);
    const text = pdfData.text.slice(0, 15000);

    const message = await anthropic.messages.create({
      model: 'claude-opus-4-6',
      max_tokens: 2048,
      messages: [{
        role: 'user',
        content: `Extract site data from this subdivision document. Return JSON with: projectName, location, acreage, totalLots, density, thPct, sf40Pct, sf50Pct, sf60Pct, tcaPct, rosPct, scmCount, roadLinealFt, engineer, date. Text:\n${text}`
      }]
    });

    const raw = message.content[0].text;
    const match = raw.match(/\{[\s\S]*\}/);
    const extracted = match ? JSON.parse(match[0]) : {};

    Object.assign(entry, extracted, { vector: toVector(extracted) });
    saveLibraryIndex(idx);
    res.json({ ok: true, entry });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/library/export/csv', (req, res) => {
  const idx = loadLibraryIndex();
  const entries = idx.entries || [];
  const headers = ['id', 'projectName', 'location', 'acreage', 'totalLots', 'density', 'thPct', 'sf40Pct', 'sf50Pct', 'sf60Pct', 'tcaPct', 'rosPct', 'scmCount', 'engineer', 'date', 'importedAt'];
  const rows = entries.map(e => headers.map(h => JSON.stringify(e[h] ?? '')).join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename="library_export.csv"');
  res.send(csv);
});

app.get('/api/library/stats', (req, res) => {
  const idx = loadLibraryIndex();
  const entries = idx.entries || [];
  if (entries.length === 0) return res.json({ count: 0 });

  const avg = field => entries.reduce((s, e) => s + (parseFloat(e[field]) || 0), 0) / entries.length;
  res.json({
    count: entries.length,
    avgAcreage: avg('acreage'),
    avgDensity: avg('density'),
    avgLots: avg('totalLots'),
    avgTcaPct: avg('tcaPct'),
    avgRosPct: avg('rosPct'),
    avgScmCount: avg('scmCount')
  });
});

// ─── PDF Export ───────────────────────────────────────────────────────────────
app.post('/api/export/pdf', (req, res) => {
  const { siteData, pngDataUrl } = req.body;
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margins: { top: 36, left: 36, right: 36, bottom: 36 } });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${siteData.projectName || 'sketch'}.pdf"`);
  doc.pipe(res);

  // Title
  doc.font('Helvetica-Bold').fontSize(14).text('CONCEPTUAL SUBDIVISION SKETCH', { align: 'center' });
  doc.font('Helvetica').fontSize(10).text(siteData.projectName || '', { align: 'center' });
  doc.moveDown(0.5);

  // Site data table
  const tableData = [
    ['SITE DATA', ''],
    ['Total Site Area', `${siteData.acreage || '—'} AC`],
    ['Total Lots', `${siteData.totalLots || '—'}`],
    ['Gross Density', `${siteData.density || '—'} DU/AC`],
    ['24\' Townhome Lots', `${siteData.thLots || 0} (${siteData.thPct || 0}%)`],
    ['40\' SF Lots', `${siteData.sf40Lots || 0} (${siteData.sf40Pct || 0}%)`],
    ['50\' SF Lots', `${siteData.sf50Lots || 0} (${siteData.sf50Pct || 0}%)`],
    ['60\' SF Lots', `${siteData.sf60Lots || 0} (${siteData.sf60Pct || 0}%)`],
    ['Tree Conservation Area', `${siteData.tcaAcres || '—'} AC (${siteData.tcaPct || 0}%)`],
    ['Recreation Open Space', `${siteData.rosAcres || '—'} AC (${siteData.rosPct || 0}%)`],
    ['Stormwater Control Measures', `${siteData.scmCount || 0}`],
    ['Road Length (Est.)', `${siteData.roadLinealFt || '—'} LF`],
  ];

  const startX = 36;
  let y = doc.y;
  tableData.forEach((row, i) => {
    if (i === 0) {
      doc.font('Helvetica-Bold').fontSize(9);
    } else {
      doc.font(i % 2 === 0 ? 'Helvetica' : 'Helvetica').fontSize(9);
      doc.rect(startX, y, 250, 16).fillAndStroke(i % 2 === 0 ? '#f5f5f5' : '#ffffff', '#cccccc');
    }
    doc.fillColor('black').text(row[0], startX + 4, y + 4, { width: 160 });
    doc.text(row[1], startX + 165, y + 4, { width: 80 });
    y += 16;
  });

  // Embed sketch image if provided
  if (pngDataUrl) { try { const base64 = pngDataUrl.replace(/^data:image\/png;base64,/, ""); const imgBuffer = Buffer.from(base64, "base64"); doc.image(imgBuffer, 310, 50, { width: 460, height: 520 }); } catch(e) { console.warn("PDF image embed skipped:", e.message); } }

  doc.end();
});


// ── USGS Elevation Proxy ──────────────────────────────────────────────────────
// Samples a grid of points inside parcel bounds and queries USGS EPQS for real
// elevation data. Returns grid with lat/lng/elevation for each sample point.
app.post('/api/elevation', async (req, res) => {
  const { bounds, gridSize = 6 } = req.body;
  if (!bounds || bounds.length !== 4) return res.status(400).json({ error: 'bounds required [minLng,minLat,maxLng,maxLat]' });
  const [minLng, minLat, maxLng, maxLat] = bounds;

  // Build sample grid
  const points = [];
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const lat = minLat + (r + 0.5) / gridSize * (maxLat - minLat);
      const lng = minLng + (c + 0.5) / gridSize * (maxLng - minLng);
      points.push({ lat, lng, r, c });
    }
  }

  // Query USGS EPQS in parallel (max 36 points)
  const results = await Promise.all(points.map(async (pt) => {
    try {
      const url = `https://epqs.nationalmap.gov/v1/json?x=${pt.lng}&y=${pt.lat}&units=Feet&includeDate=false`;
      const resp = await fetch(url, { timeout: 12000 });
      if (!resp.ok) throw new Error('USGS HTTP ' + resp.status);
      const data = await resp.json();
      // USGS returns value directly or nested under properties
      const elev = parseFloat(data.value ?? data.properties?.value ?? 0);
      return { lat: pt.lat, lng: pt.lng, r: pt.r, c: pt.c, elevation: isNaN(elev) ? 0 : elev };
    } catch (e) {
      console.warn('EPQS error for', pt.lat, pt.lng, e.message);
      return { lat: pt.lat, lng: pt.lng, r: pt.r, c: pt.c, elevation: null };
    }
  }));

  res.json({ grid: results, gridSize, bounds });
});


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

// ── Hydro fetch helper (node-fetch v2; axios is NOT imported on the server) ────
// node-fetch v2 supports a built-in `timeout` option (ms) — no AbortController needed.
async function hydroFetch(url, timeoutMs) {
  const res = await fetch(url, {
    timeout: timeoutMs || 15000,
    headers: { 'User-Agent': 'Subdivide/1.0 (Lennar land planning)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.split('?')[0]}`);
  return res.json();
}

// Expand [minLng,minLat,maxLng,maxLat] by metres in every direction
function expandBboxM(bbox, metres) {
  const latDeg = metres / 111320;
  const midLat = (bbox[1] + bbox[3]) / 2;
  const lngDeg = metres / (111320 * Math.cos(midLat * Math.PI / 180));
  return [bbox[0] - lngDeg, bbox[1] - latDeg, bbox[2] + lngDeg, bbox[3] + latDeg];
}

// Return [minLng, minLat, maxLng, maxLat] of a GeoJSON geometry (no turf required)
function geomBbox(geometry) {
  const pts = [];
  const collect = (c) => {
    if (!c || !c.length) return;
    if (typeof c[0] === 'number') { pts.push(c); return; }
    c.forEach(collect);
  };
  collect(geometry?.coordinates);
  if (!pts.length) return null;
  return [
    Math.min(...pts.map(p => p[0])),
    Math.min(...pts.map(p => p[1])),
    Math.max(...pts.map(p => p[0])),
    Math.max(...pts.map(p => p[1])),
  ];
}

function bboxOverlaps(a, b) {
  if (!a || !b) return false;
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

// FCode → stream type (NC DEQ riparian buffer rules)
// NHDPlus HR uses mixed-case 'FCode'; NHD National uses uppercase 'FCODE'.
// Accept either. Returns 'perennial' | 'intermittent' | 'ephemeral' | null (skip).
//
// Source trust hierarchy:
//   nhd-hr         — NHDPlus High Resolution: trust FCode (accurate, 1:24,000)
//   nc-onemap-*    — NC OneMap: trust minor1/descrip_cl (state-maintained)
//   nhd-national   — NHD National (1:100,000): FCode 46003 (intermittent) is frequently
//                    wrong for small NC streams due to scale and infrequent updates.
//                    Conservative default: unnamed FCode-46003 from NHD National → perennial.
//                    Rationale: under-buffering (50ft vs 100ft) is a regulatory risk;
//                    over-buffering (100ft vs 50ft) is a lost-yield risk correctable
//                    in subsequent engineering. Planning sketches should err on the
//                    side of larger buffers until field survey confirms otherwise.
function streamTypeFromProps(props, source) {
  const raw = props.FCode ?? props.FCODE ?? props.fcode ?? props.FType ?? props.FTYPE;
  const fc = parseInt(raw, 10);

  // FCode 55800 = Artificial Path — NHD centerlines drawn through waterbody interiors
  // for network connectivity. NOT a real stream; exclude entirely.
  if (fc === 55800) return null;

  // Named streams (GNIS) → perennial regardless of FCode or source
  const gnisName = (props.GNIS_Name || props.GNIS_NAME || '').trim();
  if (gnisName.length > 0) return 'perennial';

  if (fc === 46007) return 'ephemeral';
  if (fc === 46003 || fc === 33400) {
    // For high-quality sources, trust the intermittent classification
    if (source === 'nhd-hr' || source === 'nc-onemap-major' || source === 'nc-onemap-minor') {
      return 'intermittent';
    }
    // NHD National: unnamed intermittent is unreliable at 1:100,000 — default perennial
    return 'perennial';
  }
  return 'perennial';
}

// ── GET /api/nhd/features ─────────────────────────────────────────────────────
// Fetches NHD flowlines (streams) + waterbodies from USGS National Map.
//
// Sources (tried in order, results merged):
//   1. NHDPlus HR MapServer — Layer 6 = NHDFlowline, Layer 8 = NHDWaterbody
//      (highest resolution; covers contiguous US)
//   2. NHD National MapServer — Layer 6 = NHDFlowline, Layer 4 = NHDWaterbody
//      (fallback if HR returns 0 features; different tile cache)
//
// Bbox is expanded 150ft so streams whose centerline sits just outside the
// parcel edge (but whose NC DEQ riparian buffer covers developable area) are
// still captured and their buffer polygons clipped to the parcel in lotLayout.
app.get('/api/nhd/features', async (req, res) => {
  const { bbox } = req.query; // "minLng,minLat,maxLng,maxLat"
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  const rawBbox = bbox.split(',').map(Number);

  // Expand 46m ≈ 150ft — catches streams near but not inside the parcel boundary
  const [minLng, minLat, maxLng, maxLat] = expandBboxM(rawBbox, 46);
  const geomStr = encodeURIComponent(JSON.stringify({
    xmin: minLng, ymin: minLat, xmax: maxLng, ymax: maxLat,
    spatialReference: { wkid: 4326 },
  }));
  // Request both 'FCode' (NHDPlus HR) and 'FCODE' (NHD National) — each service ignores unknown fields
  const commonQ = `geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326`
    + `&outFields=FCode,FCODE,GNIS_Name,GNIS_NAME,ReachCode,REACHCODE,Permanent_Identifier`
    + `&f=geojson&returnGeometry=true&where=1%3D1&geometry=${geomStr}`;

  const HR  = 'https://hydro.nationalmap.gov/arcgis/rest/services/NHDPlus_HR/MapServer';
  const NAT = 'https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer';

  const features = [];

  // ── Flowlines ────────────────────────────────────────────────────────────────
  let gotFlowlines = false;
  try {
    const data = await hydroFetch(`${HR}/6/query?${commonQ}`);
    const lines = data?.features || [];
    if (lines.length > 0) {
      gotFlowlines = true;
      lines.forEach(f => {
        f.properties = f.properties || {};
        f.properties._layer      = 'stream';
        f.properties._source     = 'nhd-hr';
        const sType = streamTypeFromProps(f.properties, 'nhd-hr');
        if (sType === null) return; // skip artificial paths / non-stream features
        f.properties._streamType = sType;
        features.push(f);
      });
      console.log(`[NHD] HR flowlines: ${lines.length}`);
    } else {
      console.log('[NHD] HR flowlines: 0 — trying National fallback');
    }
  } catch (e) {
    console.warn('[NHD] HR flowline error:', e.message, '— trying National fallback');
  }

  if (!gotFlowlines) {
    try {
      const data = await hydroFetch(`${NAT}/6/query?${commonQ}`);
      const lines = data?.features || [];
      lines.forEach(f => {
        f.properties = f.properties || {};
        f.properties._layer      = 'stream';
        f.properties._source     = 'nhd-national';
        const sType = streamTypeFromProps(f.properties, 'nhd-national');
        if (sType === null) return; // skip artificial paths / non-stream features
        f.properties._streamType = sType;
        features.push(f);
      });
      console.log(`[NHD] National flowlines: ${lines.length}`);
    } catch (e) {
      console.warn('[NHD] National flowline error:', e.message);
    }
  }

  // ── Waterbodies ───────────────────────────────────────────────────────────────
  // NHDPlus HR: Layer 8 = NHDWaterbody (NOT layer 4 — that's WBD HU-10)
  // NHD National: Layer 4 = NHDWaterbody
  let gotWaterbodies = false;
  try {
    const data = await hydroFetch(`${HR}/8/query?${commonQ}`);
    const wbs = data?.features || [];
    if (wbs.length > 0) {
      gotWaterbodies = true;
      wbs.forEach(f => {
        f.properties = f.properties || {};
        f.properties._layer  = 'wetland';
        f.properties._source = 'nhd-hr';
        features.push(f);
      });
      console.log(`[NHD] HR waterbodies: ${wbs.length}`);
    }
  } catch (e) {
    console.warn('[NHD] HR waterbody error:', e.message);
  }

  if (!gotWaterbodies) {
    try {
      const data = await hydroFetch(`${NAT}/4/query?${commonQ}`);
      const wbs = data?.features || [];
      wbs.forEach(f => {
        f.properties = f.properties || {};
        f.properties._layer  = 'wetland';
        f.properties._source = 'nhd-national';
        features.push(f);
      });
      console.log(`[NHD] National waterbodies: ${wbs.length}`);
    } catch (e) {
      console.warn('[NHD] National waterbody error:', e.message);
    }
  }

  // ── NHDPlus V2.1 stream order upgrade ────────────────────────────────────────
  // EPA WATERS hosts NHDPlus V2.1 with Strahler stream order for every US reach.
  // NHD National FCode is unreliable for small streams (1:100,000 scale, infrequently
  // updated). Stream order is a geometry-derived attribute: order 1 = headwater
  // (may be intermittent), order >= 2 = tributary confluence exists (perennial by
  // convention — these streams carry base flow year-round in NC).
  //
  // Upgrade logic: for each NHD feature currently classified as intermittent,
  // check if a NHDPlus V2.1 feature with stream order >= 2 overlaps its bbox.
  // If yes, re-classify as perennial (100ft buffer).
  const intermittentNow = features.filter(
    f => f.properties?._layer === 'stream' && f.properties?._streamType === 'intermittent'
  );
  if (intermittentNow.length > 0) {
    try {
      const np21Q = `geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326`
        + `&outFields=ReachCode,REACHCODE,StreamOrde,STREAMORDE,GNIS_NAME,FCode,FCODE`
        + `&f=geojson&returnGeometry=true&where=1%3D1&geometry=${geomStr}`;
      const np21 = await hydroFetch(
        `https://watersgeo.epa.gov/arcgis/rest/services/NHDPlus_NP21/NHDSnapshot/MapServer/0/query?${np21Q}`,
        8000
      );
      const np21Feats = np21?.features || [];
      if (np21Feats.length > 0) {
        let upgraded = 0;
        intermittentNow.forEach(nhdF => {
          const nhdBox = geomBbox(nhdF.geometry);
          const overlaps = np21Feats.some(f => {
            const order = parseInt(
              f.properties?.StreamOrde ?? f.properties?.STREAMORDE ?? 0, 10
            ) || 0;
            if (order < 2) return false;
            return bboxOverlaps(nhdBox, geomBbox(f.geometry));
          });
          if (overlaps) {
            nhdF.properties._streamType = 'perennial';
            upgraded++;
          }
        });
        const orderSummary = np21Feats
          .map(f => f.properties?.StreamOrde ?? f.properties?.STREAMORDE ?? '?')
          .join(',');
        console.log(`[NHD] NHDPlus V2.1: ${np21Feats.length} features (orders: ${orderSummary}), upgraded ${upgraded} intermittent→perennial`);
      } else {
        console.log('[NHD] NHDPlus V2.1: 0 features in bbox');
      }
    } catch (e) {
      console.warn('[NHD] NHDPlus V2.1 stream order lookup failed:', e.message);
    }
  }

  // Log all stream features — FCode, GNIS name, type, source
  const fcodeLog = features
    .filter(f => f.properties?._layer === 'stream')
    .map(f => {
      // NHDPlus HR = FCode, NHD National = FCODE or fcode, NC OneMap = minor1
      const fc = f.properties.FCode ?? f.properties.FCODE ?? f.properties.fcode
               ?? f.properties.FType ?? f.properties.FTYPE ?? f.properties.minor1 ?? '?';
      const name = (f.properties.GNIS_Name || f.properties.GNIS_NAME || f.properties.stream_nam || '').trim() || '(unnamed)';
      return `${fc}/${name}→${f.properties._streamType}[${f.properties._source}]`;
    })
    .join(', ');
  console.log(`[NHD] Streams: ${fcodeLog || 'none'}`);

  // ── NC DEQ supplement for NC parcels ─────────────────────────────────────────
  // NHDPlus HR frequently omits small unnamed intermittent streams in NC.
  // NC DEQ maintains a more detailed Basinwide stream classification layer.
  // Detect NC by lat/lng bounding box (33.5–36.6°N, 84.3–75.4°W).
  const midLat2 = (rawBbox[1] + rawBbox[3]) / 2;
  const midLng2 = (rawBbox[0] + rawBbox[2]) / 2;
  const isNC = midLat2 >= 33.5 && midLat2 <= 36.6 && midLng2 >= -84.3 && midLng2 <= -75.4;

  if (isNC) {
    // NC OneMap Hydrography — two layers:
    //   Layer 0: Minor Hydrography (unnamed ditches, small intermittent streams)
    //   Layer 1: Major Hydrography Streams/Rivers (statewide, 1:24,000 scale)
    // Public FeatureServer, no auth required.
    // minor1 field = USGS DLG attribute: 101 = perennial, 103 = intermittent, 104 = ephemeral
    // Expand to 500ft — small unnamed intermittent drainages sit close to parcel edge.
    const [ncMinLng, ncMinLat, ncMaxLng, ncMaxLat] = expandBboxM(rawBbox, 152); // 152m ≈ 500ft
    const ncGeomStr = encodeURIComponent(JSON.stringify({
      xmin: ncMinLng, ymin: ncMinLat, xmax: ncMaxLng, ymax: ncMaxLat,
      spatialReference: { wkid: 4326 },
    }));
    const ncQ = `geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326`
      + `&outFields=stream_nam,dwq_class,minor1,minor2,descrip_cl`
      + `&f=geojson&returnGeometry=true&where=1%3D1&geometry=${ncGeomStr}`;
    const NC_BASE = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Hydrography/FeatureServer';

    // Helper: classify an NC OneMap feature by minor1 / descrip_cl
    const classifyNCFeat = (f) => {
      const m1 = parseInt(f.properties.minor1, 10);
      const descr = (f.properties.descrip_cl || '').toLowerCase();
      if (descr.includes('intermittent') || m1 === 103) return 'intermittent';
      if (descr.includes('ephemeral') || m1 === 104) return 'ephemeral';
      return 'perennial'; // 101 = perennial; named/unclassified → perennial
    };

    // Deduplicate against already-fetched NHD features by geometry proximity
    const ncGeomSet = new Set(features.map(f => JSON.stringify(f.geometry?.coordinates)));

    let ncTotal = 0, ncIntCount = 0;

    for (const layer of [1, 0]) {  // 1 = Major, 0 = Minor
      try {
        const data = await hydroFetch(`${NC_BASE}/${layer}/query?${ncQ}`, 10000);
        const ncFeats = (data?.features || []).filter(f => f.geometry);
        const newFeats = ncFeats.filter(f => {
          // Skip if geometry is already covered by an NHD feature (rough dedup)
          const key = JSON.stringify(f.geometry?.coordinates);
          if (ncGeomSet.has(key)) return false;
          ncGeomSet.add(key);
          return true;
        });
        newFeats.forEach(f => {
          f.properties = f.properties || {};
          f.properties._layer      = 'stream';
          f.properties._source     = `nc-onemap-${layer === 1 ? 'major' : 'minor'}`;
          f.properties._streamType = classifyNCFeat(f);
          features.push(f);
          ncTotal++;
          if (f.properties._streamType === 'intermittent') ncIntCount++;
        });
      } catch (e) {
        console.warn(`[NHD] NC OneMap layer ${layer} failed:`, e.message);
      }
    }

    if (ncTotal > 0) {
      console.log(`[NHD] NC OneMap: ${ncTotal} features (${ncIntCount} intermittent, bbox +500ft)`);
    } else {
      console.log('[NHD] NC OneMap: 0 features in search area');
    }
  }

  // ── Municipal hydro registry ──────────────────────────────────────────────────
  // Many municipalities maintain higher-resolution stream and riparian buffer data
  // than NHD. The registry (config/municipal-hydro-registry.json) maps jurisdiction
  // names to their ArcGIS FeatureServer URLs. The ?municipality= query param is
  // passed by the client (derived from the parcel's administrative jurisdiction).
  //
  // geomType=polygon: pre-computed buffer polygons → tagged as stream-buffer directly
  // geomType=line:    stream centerlines → tagged as stream features, buffered in lotLayout
  const municipalityParam = (req.query.municipality || '').toLowerCase().trim();
  if (municipalityParam) {
    try {
      const registryPath = path.join(__dirname, '../config/municipal-hydro-registry.json');
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      const entry = registry.municipalities && registry.municipalities[municipalityParam];
      const sources = entry && Array.isArray(entry.sources) ? entry.sources : [];
      const activeSources = sources.filter(s => s.url && !s._disabled);

      if (activeSources.length > 0) {
        // Expand 300ft for municipal data — local datasets may have tighter features
        const [mMinLng, mMinLat, mMaxLng, mMaxLat] = expandBboxM(rawBbox, 91);
        const mGeomStr = encodeURIComponent(JSON.stringify({
          xmin: mMinLng, ymin: mMinLat, xmax: mMaxLng, ymax: mMaxLat,
          spatialReference: { wkid: 4326 },
        }));
        const mQ = `geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326`
          + `&outFields=*&f=geojson&returnGeometry=true&where=1%3D1&geometry=${mGeomStr}`;

        let munTotal = 0;
        for (const src of activeSources) {
          try {
            const data = await hydroFetch(`${src.url}/query?${mQ}`, 10000);
            const munFeats = (data?.features || []).filter(f => f.geometry);
            munFeats.forEach(f => {
              f.properties = f.properties || {};
              if (src.geomType === 'polygon') {
                // Pre-computed buffer polygon — tag as stream-buffer so lotLayout clips directly (no re-buffering)
                f.properties._layer      = src.streamType === 'wetland' ? 'wetland' : 'stream-buffer';
                f.properties._streamType = src.streamType || 'perennial';
                f.properties.bufFt       = src.bufFt || 100;
                f.properties._source     = `municipal:${municipalityParam}`;
                f.properties._label      = src.label || '';
              } else {
                // Stream centerline — tag as stream, will be buffered by lotLayout
                f.properties._layer      = 'stream';
                f.properties._streamType = src.streamType || 'perennial';
                f.properties._source     = `municipal:${municipalityParam}`;
              }
              features.push(f);
              munTotal++;
            });
          } catch (e) {
            console.warn(`[NHD] Municipal ${src.label || src.url} failed:`, e.message);
          }
        }
        if (munTotal > 0) {
          console.log(`[NHD] Municipal (${municipalityParam}): ${munTotal} features from ${activeSources.length} source(s)`);
        }
      }
    } catch (e) {
      console.warn('[NHD] Municipal registry lookup failed:', e.message);
    }
  }

  // ── NC DEQ Water Supply Watershed Streams (statewide NC supplement) ────────
  // dwq_wsws_20141126 — polygon watershed protection zones around NC water supply streams.
  // Critical Area (PCA_TYPE='C'): WS-*C zones within ~200-300ft of the stream bank.
  // These ARE regulatory exclusion zones in NC — development restricted within them.
  // Protected Area (PCA_TYPE='P') covers the full upper watershed — too large to use as exclusion.
  try {
    const [wsMinLng, wsMinLat, wsMaxLng, wsMaxLat] = expandBboxM(rawBbox, 305); // 1000ft — WSWS polys are large
    const wsGeom = encodeURIComponent(JSON.stringify({
      xmin: wsMinLng, ymin: wsMinLat, xmax: wsMaxLng, ymax: wsMaxLat,
      spatialReference: { wkid: 4326 },
    }));
    const wsUrl = 'https://services2.arcgis.com/kCu40SDxsCGcuUWO/arcgis/rest/services/dwq_wsws_20141126/FeatureServer/0/query';
    const wsParams = `geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects`
      + `&geometry=${wsGeom}&outSR=4326`
      + `&outFields=WSWS_PCA,PCA_TYPE,STREAM_NAM,class`
      + `&where=PCA_TYPE%3D%27C%27`  // Critical Area only — Protected Area covers entire watershed (too large)
      + `&returnGeometry=true&f=geojson`;
    const wsData = await hydroFetch(`${wsUrl}?${wsParams}`);
    const wsFeats = wsData?.features || [];
    for (const f of wsFeats) {
      f.properties = f.properties || {};
      const pca = (f.properties.WSWS_PCA || '').toUpperCase();
      f.properties._layer      = 'stream-buffer'; // polygon IS the buffer zone; no further buffering needed
      f.properties._source     = 'nc-wsws';
      f.properties._streamType = 'perennial';      // WSWS Critical Areas protect perennial water supply streams
      f.properties.bufFt       = 0;                // already a polygon — bufFt=0 prevents double-buffering
      f.properties._wsType     = pca;
      features.push(f);
    }
    if (wsFeats.length > 0) {
      const types = [...new Set(wsFeats.map(f => f.properties._wsType))].join(', ');
      console.log(`[NHD] NC WSWS Critical Areas: ${wsFeats.length} polygon(s) [${types}]`);
    }
  } catch (e) {
    console.warn('[NHD] NC WSWS query failed:', e.message);
  }

  console.log(`[NHD] Total: ${features.length} features`);
  res.json({ type: 'FeatureCollection', features });
});

// ── GET /api/fema/floodplain ───────────────────────────────────────────────────
// Fetches FEMA NFHL 100-year floodplain (Zone A/AE) polygons.
app.get('/api/fema/floodplain', async (req, res) => {
  const { bbox } = req.query;
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  const rawBbox = bbox.split(',').map(Number);
  const [minLng, minLat, maxLng, maxLat] = expandBboxM(rawBbox, 30); // 100ft expansion for floodplain

  const geomStr = encodeURIComponent(JSON.stringify({
    xmin: minLng, ymin: minLat, xmax: maxLng, ymax: maxLat,
    spatialReference: { wkid: 4326 },
  }));
  const url = `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query`
    + `?geometryType=esriGeometryEnvelope&inSR=4326&outSR=4326`
    + `&outFields=FLD_ZONE,ZONE_SUBTY&where=FLD_ZONE+LIKE+'A%25'`
    + `&f=geojson&returnGeometry=true&geometry=${geomStr}`;

  try {
    const data = await hydroFetch(url);
    console.log(`[FEMA] floodplain features: ${(data?.features || []).length}`);
    res.json(data || { type: 'FeatureCollection', features: [] });
  } catch (err) {
    console.error('[FEMA] fetch error:', err.message);
    res.json({ type: 'FeatureCollection', features: [] });
  }
});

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

// ─── Serve React build in production ─────────────────────────────────────────
const clientBuild = path.join(__dirname, '../client/build');
if (fs.existsSync(clientBuild)) {
  app.use(express.static(clientBuild));
  app.get('*', (req, res) => res.sendFile(path.join(clientBuild, 'index.html')));
}

app.listen(PORT, () => {
  console.log(`SUBDIVIDE server running on http://localhost:${PORT}`);
  console.log(`ArcGIS proxy → ${ARCGIS_BASE}`);
  console.log(`Projects dir: ${PROJECTS_DIR}`);
  console.log(`Library dir:  ${LIBRARY_DIR}`);
});







