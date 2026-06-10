/**
 * Elevation Analysis Utilities
 *
 * Analyzes the USGS 6×6 elevation grid to produce:
 *   - streamCorridor   : array of [lng,lat] points following low-elevation path
 *   - steepPoints      : grid cells with above-average slope
 *   - lowPoints        : bottom-quartile elevation cells (SCM candidates)
 *   - exclusionZones   : GeoJSON polygon of combined stream+steep TCA territory
 *   - entryPoint       : [lng,lat] on parcel boundary closest to public road frontage
 */
import * as turf from '@turf/turf';

const M_PER_FT = 0.3048;

// ── Gradient computation ────────────────────────────────────────────────────
function computeGradients(pts) {
  return pts.map(function(p) {
    var neighbors = pts.filter(function(n) {
      return Math.abs(n.r - p.r) <= 1 && Math.abs(n.c - p.c) <= 1 &&
             (n.r !== p.r || n.c !== p.c);
    });
    if (neighbors.length === 0) return Object.assign({}, p, { gradient: 0 });
    var maxG = 0;
    neighbors.forEach(function(n) {
      var de = Math.abs(n.elevation - p.elevation);
      var dd = Math.sqrt((n.lat - p.lat) ** 2 + (n.lng - p.lng) ** 2) * 111320;
      var g = dd > 0 ? de / dd : 0;
      if (g > maxG) maxG = g;
    });
    return Object.assign({}, p, { gradient: maxG });
  });
}

// ── Stream corridor: greedy chain of lowest connected cells ──────────────────
function traceStreamCorridor(pts, gridSize) {
  if (pts.length === 0) return [];
  var sorted = pts.slice().sort(function(a, b) { return a.elevation - b.elevation; });
  var visited = new Set();
  var corridor = [];

  // Start from lowest point
  var start = sorted[0];
  corridor.push([start.lng, start.lat]);
  visited.add(start.r + ',' + start.c);

  // Walk uphill to next-lowest unvisited neighbor
  var current = start;
  var maxSteps = gridSize * gridSize;
  for (var step = 0; step < maxSteps; step++) {
    var neighbors = pts.filter(function(n) {
      var key = n.r + ',' + n.c;
      return !visited.has(key) &&
             Math.abs(n.r - current.r) <= 1 &&
             Math.abs(n.c - current.c) <= 1 &&
             (n.r !== current.r || n.c !== current.c);
    });
    if (neighbors.length === 0) break;
    neighbors.sort(function(a, b) { return a.elevation - b.elevation; });
    current = neighbors[0];
    visited.add(current.r + ',' + current.c);
    corridor.push([current.lng, current.lat]);
  }
  return corridor;
}

// ── Build exclusion polygon around stream corridor + steep areas ─────────────
function buildExclusionPolygon(corridorPts, steepPts, parcelFeature, streamBufFt) {
  streamBufFt = streamBufFt || 50;
  var excluded = null;

  // Buffer the stream corridor
  if (corridorPts.length >= 2) {
    try {
      var line = turf.lineString(corridorPts);
      var bufM = streamBufFt * M_PER_FT;
      var buf = turf.buffer(line, bufM, { units: 'meters' });
      excluded = buf;
    } catch(e) {}
  }

  // Add circles around very steep points
  steepPts.forEach(function(p) {
    try {
      var r = (80 * M_PER_FT) / 111320;
      var pts = [];
      for (var k = 0; k <= 8; k++) {
        var a = (k / 8) * 2 * Math.PI;
        pts.push([p.lng + r * Math.cos(a), p.lat + r * Math.sin(a)]);
      }
      var circle = turf.polygon([pts]);
      excluded = excluded
        ? (function() { try { return turf.union(excluded, circle); } catch(e) { return excluded; } })()
        : circle;
    } catch(e) {}
  });

  // Clip to parcel
  if (excluded) {
    try {
      var clipped = turf.intersect(excluded, parcelFeature);
      return clipped || excluded;
    } catch(e) {}
  }
  return excluded;
}

// ── Find entry point on parcel boundary (road frontage side) ─────────────────
// For a N-S elongated parcel, road frontage is typically the northernmost edge.
// For E-W, it's the westernmost. We pick based on which bbox edge is longest.
export function findEntryPoint(parcelFeature) {
  var bbox = turf.bbox(parcelFeature);
  var ring = parcelFeature.geometry.coordinates[0];
  var w = bbox[2] - bbox[0];
  var h = bbox[3] - bbox[1];
  var isWide = w * Math.cos(((bbox[1] + bbox[3]) / 2) * Math.PI / 180) > h;

  // Points on the "front" edge (north for tall, west for wide)
  var frontPts;
  if (!isWide) {
    // Top 8% of parcel = road frontage
    var threshold = bbox[3] - h * 0.08;
    frontPts = ring.filter(function(p) { return p[1] >= threshold; });
  } else {
    var threshold2 = bbox[0] + w * 0.08;
    frontPts = ring.filter(function(p) { return p[0] <= threshold2; });
  }

  if (frontPts.length === 0) frontPts = [ring[0]];

  // Midpoint of front edge
  var lng = frontPts.reduce(function(s, p) { return s + p[0]; }, 0) / frontPts.length;
  var lat = frontPts.reduce(function(s, p) { return s + p[1]; }, 0) / frontPts.length;
  return [lng, lat];
}

// ── Main export ──────────────────────────────────────────────────────────────
export function analyzeElevation(elevationGrid, parcelFeature) {
  if (!elevationGrid || !elevationGrid.grid) return null;

  var rawPts = elevationGrid.grid.filter(function(p) {
    return p.elevation !== null && !isNaN(p.elevation);
  });
  if (rawPts.length === 0) return null;

  var gridSize = elevationGrid.gridSize || 6;
  var sorted = rawPts.slice().sort(function(a, b) { return a.elevation - b.elevation; });
  var minElev = sorted[0].elevation;
  var maxElev = sorted[sorted.length - 1].elevation;
  var elevRange = maxElev - minElev || 1;

  // Normalize
  var pts = rawPts.map(function(p) {
    return Object.assign({}, p, { elevNorm: (p.elevation - minElev) / elevRange });
  });

  // Gradient
  var withGrad = computeGradients(pts);
  var avgGrad = withGrad.reduce(function(s, p) { return s + p.gradient; }, 0) / withGrad.length;

  // Low points (bottom 30%)
  var lowThresh = minElev + elevRange * 0.30;
  var lowPoints = withGrad
    .filter(function(p) { return p.elevation <= lowThresh; })
    .sort(function(a, b) { return a.elevation - b.elevation; });

  // Steep points (above 1.4× average gradient)
  var steepPoints = withGrad.filter(function(p) { return p.gradient > avgGrad * 1.4; });

  // Stream corridor
  var streamCorridor = traceStreamCorridor(lowPoints.length > 0 ? lowPoints : pts, gridSize);

  // Exclusion polygon
  var exclusionPolygon = parcelFeature
    ? buildExclusionPolygon(streamCorridor, steepPoints, parcelFeature, 50)
    : null;

  // Entry point
  var entryPoint = parcelFeature ? findEntryPoint(parcelFeature) : null;

  return {
    lowPoints,
    steepPoints,
    streamCorridor,
    exclusionPolygon,
    entryPoint,
    minElev, maxElev, elevRange,
    allPoints: withGrad,
  };
}
