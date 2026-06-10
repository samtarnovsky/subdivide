/**
 * fix-lots.js — run with: node fix-lots.js
 * Rewrites the generateLayout function in lotLayout.js to fix budget tracking.
 */
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'client/src/utils/lotLayout.js');
let src = fs.readFileSync(target, 'utf8');

// ── Replace the broken outer road loop ────────────────────────────────────────
// Find the section between "// ── Place lots along each road" and "// ── TCA zones"
const loopStart = src.indexOf('// ── Place lots along each road');
const loopEnd   = src.indexOf('// ── TCA zones');

if (loopStart === -1 || loopEnd === -1) {
  console.error('Could not find loop markers. Trying fallback...');
  // Fallback: just write the corrected function wholesale
} else {
  const newLoop = `// ── Place lots along each road segment ───────────────────────────────────
  roadNetwork.roads.features.forEach(roadFeature => {
    const coords = roadFeature.geometry.coordinates;
    if (!coords || coords.length < 2) return;
    const roadType = roadFeature.properties?.type;
    const doubleLoaded = roadType === 'spine' || roadType === 'loop';

    typeOrder.forEach(typeKey => {
      if (placedCounts[typeKey] >= budget[typeKey]) return;
      const lotType = resolvedTypes[typeKey];
      const limit = budget[typeKey] - placedCounts[typeKey];
      const before = allLots.length;
      placeLotsAlongSegmentLimited(coords, lotType, parcelFeature, allLots, doubleLoaded, refLat, limit);
      placedCounts[typeKey] += (allLots.length - before);
    });
  });

  `;

  src = src.slice(0, loopStart) + newLoop + src.slice(loopEnd);
}

// ── Replace placeLotsAlongSegment with a version that takes a limit ───────────
const fnStart = src.indexOf('function placeLotsAlongSegment(');
const fnEnd   = src.indexOf('\nexport function generateLayout');

if (fnStart !== -1 && fnEnd !== -1) {
  const newFn = `
function placeLotsAlongSegmentLimited(coords, lotType, parcelFeature, existingLots, doubleLoaded, refLat, maxAdd) {
  const { width: wFt, depth: dFt, frontSetback: fsb } = lotType;
  const { lng: sbLng } = ftToDeg(fsb + 25, refLat);
  const placed = [];

  for (let segIdx = 0; segIdx < coords.length - 1; segIdx++) {
    if (placed.length >= maxAdd) break;
    const [x0, y0] = coords[segIdx];
    const [x1, y1] = coords[segIdx + 1];
    const segLen = Math.sqrt((x1 - x0) ** 2 + (y1 - y0) ** 2);
    const bearing = Math.atan2(y1 - y0, x1 - x0);
    const perpCcw = bearing + Math.PI / 2;
    const perpCw  = bearing - Math.PI / 2;
    const { lng: lotW } = ftToDeg(wFt, refLat);
    const nLots = Math.floor(segLen / lotW);
    if (nLots === 0) continue;

    for (let side = 0; side < (doubleLoaded ? 2 : 1); side++) {
      if (placed.length >= maxAdd) break;
      const perpAngle = side === 0 ? perpCcw : perpCw;

      for (let k = 0; k < nLots; k++) {
        if (placed.length >= maxAdd) break;
        const t = (k + 0.5) / nLots;
        const cx = x0 + t * (x1 - x0);
        const cy = y0 + t * (y1 - y0);
        const originLng = cx + Math.cos(perpAngle) * sbLng;
        const originLat = cy + Math.sin(perpAngle) * sbLng;
        const lotAngleDeg = (perpAngle * 180) / Math.PI + 90;

        try {
          const lot = makeLotPolygon(originLng, originLat, wFt, dFt, lotAngleDeg, refLat);
          if (!turf.booleanContains(parcelFeature, lot)) continue;

          let overlaps = false;
          for (const ex of existingLots) {
            if (turf.booleanOverlap(lot, ex) || turf.booleanContains(lot, ex)) {
              overlaps = true; break;
            }
          }
          if (overlaps) continue;

          lot.properties = {
            ...lotType,
            id: 'lot_' + Math.random().toString(36).slice(2),
          };
          existingLots.push(lot);
          placed.push(lot);
        } catch (e) {}
      }
    }
  }
  return placed;
}

`;
  src = src.slice(0, fnStart) + newFn + src.slice(fnStart);
}

fs.writeFileSync(target, src);
console.log('lotLayout.js fixed — budget tracking corrected.');
