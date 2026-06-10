/**
 * add-elevation.js — run once with: node add-elevation.js
 * Injects the /api/elevation endpoint into server/index.js
 */
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'server/index.js');
let src = fs.readFileSync(target, 'utf8');

const newRoute = `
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
      const url = \`https://epqs.nationalmap.gov/v1/json?x=\${pt.lng}&y=\${pt.lat}&units=Feet&includeDate=false\`;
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

`;

// Inject before the static file serving block
const insertBefore = '// ─── Serve React build in production';
if (src.includes(insertBefore)) {
  src = src.replace(insertBefore, newRoute + insertBefore);
  fs.writeFileSync(target, src);
  console.log('✓ Elevation endpoint added to server/index.js');
} else {
  // Fallback: append before app.listen
  src = src.replace('app.listen(PORT', newRoute + 'app.listen(PORT');
  fs.writeFileSync(target, src);
  console.log('✓ Elevation endpoint added (fallback position)');
}
