/**
 * Decision Capture — instrumentation layer (does NOT change any layout logic)
 *
 * Serializes geometric decisions from a completed layout so they can be stored
 * in library entries as training data for future model quality ranking.
 *
 * Captured fields:
 *   entryPoint  — which parcel edge (north/south/east/west/corner) + fraction 0-1 along that edge
 *   spineBearing — compass bearing of the spine in degrees (0=north, 90=east)
 *   branchStreets — count of loop roads + their positions as fractions 0-1 along the spine
 *   lotClusters  — per product: which block (ranked by distance from entry) holds how many units
 *   scmLocations — each SCM as [fx, fy] fractions of the net-developable bounding box
 */
import * as turf from '@turf/turf';

// ── Entry point classification ────────────────────────────────────────────────
// Returns { edge: 'north'|'south'|'east'|'west'|'<v>-<h>-corner', fraction: 0-1 }
// fraction is measured left-to-right (west→east) on N/S edges,
// and bottom-to-top (south→north) on E/W edges.
function classifyEntryPoint(parcelFeature, entryPt) {
  if (!entryPt) return null;
  const bbox = turf.bbox(parcelFeature);
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const w = maxLng - minLng || 1, h = maxLat - minLat || 1;

  const rx = (entryPt[0] - minLng) / w;  // 0=west, 1=east
  const ry = (entryPt[1] - minLat) / h;  // 0=south, 1=north

  const dN = 1 - ry, dS = ry, dE = 1 - rx, dW = rx;
  const CORNER = 0.15;

  const nearN = dN < CORNER, nearS = dS < CORNER;
  const nearE = dE < CORNER, nearW = dW < CORNER;

  let edge, fraction;
  if ((nearN || nearS) && (nearE || nearW)) {
    edge = `${nearN ? 'north' : 'south'}-${nearE ? 'east' : 'west'}-corner`;
    fraction = rx;
  } else {
    const minD = Math.min(dN, dS, dE, dW);
    if (minD === dN)      { edge = 'north'; fraction = rx; }
    else if (minD === dS) { edge = 'south'; fraction = rx; }
    else if (minD === dE) { edge = 'east';  fraction = ry; }
    else                  { edge = 'west';  fraction = ry; }
  }

  return { edge, fraction: +fraction.toFixed(3) };
}

// ── Spine bearing ─────────────────────────────────────────────────────────────
// Compass bearing from the spine's first to last waypoint (0=north, 90=east).
function computeSpineBearing(spinePts) {
  if (!spinePts || spinePts.length < 2) return null;
  const first = spinePts[0];
  const last  = spinePts[spinePts.length - 1];
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const deg = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  return +deg.toFixed(1);
}

// ── Branch street positions along spine ──────────────────────────────────────
// Returns { count, positions: [0-1, ...] } — one fraction per unique junction.
function classifyBranchStreets(roadNetwork) {
  const spinePts = roadNetwork?.spinePts || [];
  const loops = (roadNetwork?.roads?.features || []).filter(
    r => r.properties?.type === 'loop'
  );
  if (!spinePts.length || !loops.length) return { count: loops.length, positions: [] };

  // Build cumulative spine length table
  const cumLens = [0];
  for (let i = 0; i < spinePts.length - 1; i++) {
    const dx = spinePts[i + 1][0] - spinePts[i][0];
    const dy = spinePts[i + 1][1] - spinePts[i][1];
    cumLens.push(cumLens[i] + Math.sqrt(dx * dx + dy * dy));
  }
  const spineLen = cumLens[cumLens.length - 1];
  if (spineLen === 0) return { count: loops.length, positions: [] };

  const positions = [];
  loops.forEach(road => {
    const coords = road.geometry?.coordinates;
    if (!coords?.length) return;
    const jPt = coords[0]; // loop roads start at junction with spine

    let bestFrac = 0, bestDist = Infinity;
    for (let i = 0; i < spinePts.length - 1; i++) {
      const dx = spinePts[i + 1][0] - spinePts[i][0];
      const dy = spinePts[i + 1][1] - spinePts[i][1];
      const segLen = Math.sqrt(dx * dx + dy * dy);
      if (segLen === 0) continue;
      const t = Math.max(0, Math.min(1,
        ((jPt[0] - spinePts[i][0]) * dx + (jPt[1] - spinePts[i][1]) * dy) / (segLen * segLen)
      ));
      const px = spinePts[i][0] + t * dx, py = spinePts[i][1] + t * dy;
      const d = Math.sqrt((jPt[0] - px) ** 2 + (jPt[1] - py) ** 2);
      if (d < bestDist) {
        bestDist = d;
        bestFrac = (cumLens[i] + t * segLen) / spineLen;
      }
    }

    const frac = +bestFrac.toFixed(3);
    if (!positions.some(p => Math.abs(p - frac) < 0.05)) positions.push(frac);
  });

  positions.sort((a, b) => a - b);
  return { count: positions.length, positions };
}

// ── Lot clusters by block rank ────────────────────────────────────────────────
// For each product, returns an array of { blockRank, count } where blockRank is
// the road's index when roads are sorted by distance from the entry point.
function classifyLotClusters(roadNetwork, layout, entryPt) {
  if (!layout?.lots?.length || !entryPt || !roadNetwork) return {};

  const roads = (roadNetwork.roads?.features || []).filter(
    r => r.properties?.type !== 'culdesac'
  );
  if (!roads.length) return {};

  // Rank roads by centroid distance from entry
  const ranked = roads.map((road, idx) => {
    try {
      const c = turf.centroid(road).geometry.coordinates;
      const d = Math.sqrt((c[0] - entryPt[0]) ** 2 + (c[1] - entryPt[1]) ** 2);
      return { idx, c, d };
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => a.d - b.d);

  // Assign each lot to its nearest road → block rank
  const raw = {}; // productKey → [blockRank, ...]
  layout.lots.forEach(lot => {
    const key = lot.properties?.key;
    if (!key) return;
    try {
      const lc = turf.centroid(lot).geometry.coordinates;
      let nearRank = 0, nearDist = Infinity;
      ranked.forEach((rc, rank) => {
        const d = Math.sqrt((lc[0] - rc.c[0]) ** 2 + (lc[1] - rc.c[1]) ** 2);
        if (d < nearDist) { nearDist = d; nearRank = rank; }
      });
      (raw[key] = raw[key] || []).push(nearRank);
    } catch { /* skip */ }
  });

  // Summarize into { blockRank, count } arrays
  const result = {};
  Object.entries(raw).forEach(([key, ranks]) => {
    const counts = {};
    ranks.forEach(r => { counts[r] = (counts[r] || 0) + 1; });
    result[key] = Object.entries(counts)
      .sort((a, b) => +a[0] - +b[0])
      .map(([rank, count]) => ({ blockRank: +rank, count }));
  });
  return result;
}

// ── SCM locations as bbox fractions ──────────────────────────────────────────
// Returns [{ fx, fy }, ...] where 0,0 is SW corner of the net-developable bbox.
function classifySCMLocations(layout, netDev) {
  if (!layout?.scms?.length || !netDev) return [];
  const [minLng, minLat, maxLng, maxLat] = turf.bbox(netDev);
  const w = maxLng - minLng || 1, h = maxLat - minLat || 1;
  return layout.scms.map(scm => {
    try {
      const [cx, cy] = turf.centroid(scm).geometry.coordinates;
      return {
        fx: +((cx - minLng) / w).toFixed(3),
        fy: +((cy - minLat) / h).toFixed(3),
      };
    } catch { return null; }
  }).filter(Boolean);
}

// ── Public API ────────────────────────────────────────────────────────────────
export function captureDecisions(parcelFeature, roadNetwork, layout) {
  if (!parcelFeature || !roadNetwork) return null;
  try {
    const netDev = roadNetwork.netDev || parcelFeature;
    return {
      entryPoint:    classifyEntryPoint(parcelFeature, roadNetwork.entryPoint),
      spineBearing:  computeSpineBearing(roadNetwork.spinePts),
      branchStreets: classifyBranchStreets(roadNetwork),
      lotClusters:   classifyLotClusters(roadNetwork, layout, roadNetwork.entryPoint),
      scmLocations:  classifySCMLocations(layout, netDev),
      capturedAt:    new Date().toISOString(),
    };
  } catch (e) {
    console.warn('Decision capture error:', e.message);
    return null;
  }
}
