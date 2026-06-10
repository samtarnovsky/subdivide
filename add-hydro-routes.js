/**
 * add-hydro-routes.js — run once with: node add-hydro-routes.js
 * Injects NHD, FEMA, and Jurisdiction endpoints into server/index.js
 */
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'server/index.js');
let src = fs.readFileSync(target, 'utf8');

const routes = `
// ══════════════════════════════════════════════════════════════════════════════
// HYDROLOGY & FLOOD DATA PROXIES
// ══════════════════════════════════════════════════════════════════════════════

// ── USGS NHD: Streams (flowlines) + Wetlands (NWI) ──────────────────────────
// Returns GeoJSON FeatureCollection of stream centerlines and wetland polygons
app.get('/api/nhd/features', async (req, res) => {
  const { bbox } = req.query; // "minLng,minLat,maxLng,maxLat"
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  const [minLng, minLat, maxLng, maxLat] = bbox.split(',').map(Number);
  const geom = encodeURIComponent(JSON.stringify({
    xmin: minLng, ymin: minLat, xmax: maxLng, ymax: maxLat,
    spatialReference: { wkid: 4326 }
  }));

  try {
    // NHD Flowlines (streams) — layer 6
    const streamUrl = \`https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/6/query?\` +
      \`geometry=\${geom}&geometryType=esriGeometryEnvelope&spatialRel=esriSpatialRelIntersects\` +
      \`&outFields=GNIS_NAME,FTYPE,LENGTHKM&returnGeometry=true&outSR=4326&f=geojson\`;

    // NWI Wetlands — layer 0
    const wetlandUrl = \`https://fwsprimary.wim.usgs.gov/server/rest/services/Wetlands/MapServer/0/query?\` +
      \`geometry=\${geom}&geometryType=esriGeometryEnvelope&spatialRel=esriSpatialRelIntersects\` +
      \`&outFields=WETLAND_TYPE,ATTRIBUTE&returnGeometry=true&outSR=4326&f=geojson\`;

    const [streamRes, wetlandRes] = await Promise.allSettled([
      fetch(streamUrl, { timeout: 15000 }),
      fetch(wetlandUrl, { timeout: 15000 }),
    ]);

    const streams  = streamRes.status === 'fulfilled' && streamRes.value.ok
      ? await streamRes.value.json() : { type:'FeatureCollection', features:[] };
    const wetlands = wetlandRes.status === 'fulfilled' && wetlandRes.value.ok
      ? await wetlandRes.value.json() : { type:'FeatureCollection', features:[] };

    // Tag features with source layer
    (streams.features  || []).forEach(f => { f.properties = f.properties||{}; f.properties._layer='stream'; });
    (wetlands.features || []).forEach(f => { f.properties = f.properties||{}; f.properties._layer='wetland'; });

    res.json({
      type: 'FeatureCollection',
      features: [...(streams.features||[]), ...(wetlands.features||[])]
    });
  } catch (err) {
    console.error('NHD proxy error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ── FEMA NFHL: 100-year floodplain (SFHA) ───────────────────────────────────
app.get('/api/fema/floodplain', async (req, res) => {
  const { bbox } = req.query;
  if (!bbox) return res.status(400).json({ error: 'bbox required' });
  const [minLng, minLat, maxLng, maxLat] = bbox.split(',').map(Number);
  const geom = encodeURIComponent(JSON.stringify({
    xmin: minLng, ymin: minLat, xmax: maxLng, ymax: maxLat,
    spatialReference: { wkid: 4326 }
  }));

  try {
    // NFHL layer 28 = Special Flood Hazard Areas (100-year)
    const url = \`https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query?\` +
      \`geometry=\${geom}&geometryType=esriGeometryEnvelope&spatialRel=esriSpatialRelIntersects\` +
      \`&outFields=ZONE_SUBTY,SFHA_TF,STATIC_BFE&returnGeometry=true&outSR=4326&f=geojson\`;

    const response = await fetch(url, { timeout: 20000 });
    if (!response.ok) throw new Error(\`FEMA HTTP \${response.status}\`);
    const data = await response.json();
    (data.features||[]).forEach(f => { f.properties = f.properties||{}; f.properties._layer='floodplain'; });
    res.json(data);
  } catch (err) {
    console.error('FEMA proxy error:', err.message);
    res.status(500).json({ error: err.message, features: [] });
  }
});

`;

// Insert before static file serving
const marker = '// ─── Serve React build in production';
if (src.includes(marker)) {
  src = src.replace(marker, routes + marker);
} else {
  src = src.replace('app.listen(PORT', routes + 'app.listen(PORT');
}
fs.writeFileSync(target, src);
console.log('✓ NHD + FEMA routes added to server/index.js');
