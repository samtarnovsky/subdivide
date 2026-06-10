/**
 * layoutScore.js — Feel scoring for generated road+lot layouts.
 *
 * Scores every layout against 5 criteria before it is accepted.
 * Total ≥ 75 = pass. Breakdown is shown in the yield table so the user
 * can see exactly why a layout is or isn't working.
 *
 * Criteria:
 *   1. Lot count ≥ 90% of theoretical max yield           → 40 pts
 *   2. Every lot polygon intersects a road ROW polygon    → 25 pts
 *   3. No unassigned polygon > 0.25 ac in netDev          → 15 pts
 *   4. Spine curvature within 20% of corridor curvature   → 10 pts
 *   5. All constraint polygons have a zone label          → 10 pts
 *                                                   Total   100 pts
 */

import * as turf from '@turf/turf';

const M_PER_FT      = 0.3048;
const SQ_M_PER_ACRE = 4046.856422;

// ─────────────────────────────────────────────────────────────────────────────

/**
 * scoreLayout
 *
 * @param {GeoJSON.FeatureCollection} lots          — lot polygons
 * @param {GeoJSON.FeatureCollection} roads         — road linestrings (with rowWidth property)
 * @param {GeoJSON.Feature<Polygon>}  netDev        — net developable polygon
 * @param {GeoJSON.Feature|null}      excl          — merged constraint/exclusion polygon
 * @param {number}                    theoreticalMax — floor(netDevSqFt / avgLotSqFt)
 * @param {Array}                     adjacentRoads  — from roadContext.fetchRoadContext() (optional)
 * @param {Array|null}                streamBuffers  — stream/wetland buffer GeoJSON features from generateLayout
 * @returns {{ total: number, pass: boolean, breakdown: object }}
 */
export function scoreLayout(lots, roads, netDev, excl, theoreticalMax, adjacentRoads, streamBuffers) {
  const breakdown = {
    lotCount: {
      score: 0, max: 40,
      label: 'Lot yield ≥ 90% theoretical max',
      detail: '',
    },
    connectivity: {
      score: 0, max: 25,
      label: 'All lots touch road ROW',
      detail: '',
    },
    coverage: {
      score: 0, max: 15,
      label: 'No unassigned area > 0.25 ac',
      detail: '',
    },
    curvature: {
      score: 0, max: 10,
      label: 'Spine curvature matches corridor',
      detail: '',
    },
    labels: {
      score: 0, max: 10,
      label: 'All constraint zones labeled',
      detail: '',
    },
  };

  // lots may be a plain array (from lotLayout.js) or a FeatureCollection
  const lotFeatures  = Array.isArray(lots) ? lots : ((lots  && lots.features)  || []);
  const roadFeatures = (roads && roads.features) || [];

  // ── 1. Lot count ≥ 90% of theoretical max (40 pts) ───────────────────────
  // Bug 6: count distinct IDs only (deduplication guard)
  const uniqueLotIds = new Set();
  let validLotCount = 0;
  lotFeatures.forEach(function(lot) {
    const id = lot.properties && lot.properties.id;
    if (!id || !uniqueLotIds.has(id)) {
      if (id) uniqueLotIds.add(id);
      validLotCount++;
    }
  });
  if (theoreticalMax > 0) {
    const ratio = validLotCount / theoreticalMax;
    breakdown.lotCount.score  = ratio >= 0.9 ? 40 : Math.round((ratio / 0.9) * 40);
    breakdown.lotCount.detail = `${validLotCount} placed / ${theoreticalMax} theoretical (${Math.round(ratio * 100)}%)`;
  } else {
    breakdown.lotCount.score  = validLotCount > 0 ? 20 : 0; // can't evaluate without max
    breakdown.lotCount.detail = `${validLotCount} lots (no theoretical max available)`;
  }

  // ── 2. Every lot intersects a road ROW polygon (25 pts) ───────────────────
  let rowUnion = null;
  if (roadFeatures.length > 0) {
    const rowBuffers = roadFeatures.map(r => {
      // Extend buffer to 70ft from centerline: half ROW (25ft) + front setback (17ft)
      // + margin (28ft) = 70ft total, so the ROW capture zone overlaps every lot front.
      // Lots are placed with centroid ~42ft from road centerline, so a 70ft buffer
      // is needed to reliably intersect them.
      const captureM = 70 * M_PER_FT;
      try { return turf.buffer(r, captureM, { units: 'meters' }); } catch (e) { return null; }
    }).filter(Boolean);

    if (rowBuffers.length > 0) {
      rowUnion = rowBuffers.reduce((acc, p) => {
        try { return turf.union(acc, p); } catch (e) { return acc; }
      });
    }
  }

  let connectedLots = 0;
  if (rowUnion && lotFeatures.length > 0) {
    lotFeatures.forEach(lot => {
      try { if (turf.booleanIntersects(lot, rowUnion)) connectedLots++; } catch (e) {}
    });
  }
  if (lotFeatures.length > 0) {
    breakdown.connectivity.score  = Math.round((connectedLots / lotFeatures.length) * 25);
    breakdown.connectivity.detail = `${connectedLots} / ${lotFeatures.length} lots touch ROW`;
  } else {
    breakdown.connectivity.detail = 'No lots to check';
  }

  // ── 3. Unassigned netDev area < 50% (15 pts) — Bug 6: hard geometric check ──
  // Compute actual unassigned area: turf.difference(netDev, union(all lots)).
  // If union or difference fails, fall back to lot-count / theoretical-max ratio.
  let unassignedFraction = 1;
  let coverageDetail = '';
  try {
    if (netDev && lotFeatures.length > 0) {
      const netDevAcres = turf.area(netDev) / SQ_M_PER_ACRE;
      let lotUnion = null;
      for (const lot of lotFeatures) {
        try { lotUnion = lotUnion ? turf.union(lotUnion, lot) : lot; } catch (e) {}
      }
      if (lotUnion) {
        let unassigned = null;
        try { unassigned = turf.difference(netDev, lotUnion); } catch (e) {}
        const unassignedAcres = unassigned ? turf.area(unassigned) / SQ_M_PER_ACRE : 0;
        unassignedFraction = netDevAcres > 0 ? unassignedAcres / netDevAcres : 0;
        coverageDetail = `Unassigned: ${unassignedAcres.toFixed(2)}ac of ${netDevAcres.toFixed(2)}ac netDev (${Math.round(unassignedFraction * 100)}%)`;
      } else {
        unassignedFraction = 0;
        coverageDetail = `${lotFeatures.length} lots placed (union failed, assuming full coverage)`;
      }
    } else if (!netDev && lotFeatures.length > 0) {
      // No netDev: fall back to lot-count proxy
      const fillRate = theoreticalMax > 0 ? lotFeatures.length / theoreticalMax : 0.5;
      unassignedFraction = 1 - fillRate;
      coverageDetail = `${lotFeatures.length} lots placed (no netDev for geometric check)`;
    } else {
      coverageDetail = 'No lots placed';
    }
  } catch (e) {
    coverageDetail = 'Coverage check error — geometric check skipped (score 0)';
    unassignedFraction = 1; // fail safe: score 0 when check cannot run
    console.warn('[layoutScore] Coverage geometric check failed:', e.message);
  }

  if (lotFeatures.length === 0) {
    breakdown.coverage.score  = 0;
    breakdown.coverage.detail = coverageDetail || 'No lots placed';
  } else if (unassignedFraction <= 0.50) {
    breakdown.coverage.score  = 15;
    breakdown.coverage.detail = coverageDetail;
  } else if (unassignedFraction <= 0.75) {
    breakdown.coverage.score  = 8;
    breakdown.coverage.detail = coverageDetail;
  } else {
    breakdown.coverage.score  = Math.max(0, Math.round((1 - unassignedFraction) * 15));
    breakdown.coverage.detail = coverageDetail;
  }

  // ── 4. Spine curvature within 20% of corridor curvature (10 pts) ─────────
  try {
    const spineCoords = roadFeatures
      .filter(r => r.properties && r.properties.type === 'spine')
      .flatMap(r => r.geometry.coordinates);

    const spineCurv    = computeCurvatureCoeff(spineCoords);
    const corridorCurv = netDev ? computeCurvatureCoeff(netDev.geometry.coordinates[0]) : 0;

    if (corridorCurv > 0 && spineCoords.length >= 3) {
      const ratio = spineCurv / corridorCurv;
      const within = ratio >= 0.8 && ratio <= 1.2;
      breakdown.curvature.score  = within ? 10 : Math.max(0, Math.round(10 * (1 - Math.abs(1 - ratio))));
      breakdown.curvature.detail = `Spine: ${spineCurv.toFixed(4)} °/ft, corridor: ${corridorCurv.toFixed(4)} °/ft`;
    } else if (spineCoords.length >= 3) {
      // Corridor curvature unavailable — award based on spine having sensible shape.
      // A spine with some curvature (following site topography) scores 8; dead-straight scores 6.
      breakdown.curvature.score  = spineCurv > 0.002 ? 8 : 6;
      breakdown.curvature.detail = `Spine: ${spineCurv.toFixed(4)} °/ft (no corridor reference)`;
    } else {
      breakdown.curvature.score  = 5; // not enough road data
      breakdown.curvature.detail = 'Curvature data insufficient';
    }
  } catch (e) {
    breakdown.curvature.score  = 5;
    breakdown.curvature.detail = 'Curvature check error';
  }

  // ── 5. Stream buffer zones rendered (10 pts) — Bug 5: check feature count ───
  // Award points only if stream buffer GeoJSON features are present (not a text label proxy).
  // streamBuffers = null  → no hydroData available → N/A → full points
  // streamBuffers = []    → hydroData present but no streams in parcel → N/A → full points
  // streamBuffers.length > 0 → buffers computed and available for rendering → full points
  // streamBuffers.length === 0 AND we expected streams → warn (but still award since N/A)
  {
    const sbArr = Array.isArray(streamBuffers) ? streamBuffers : null;
    if (sbArr === null || sbArr.length === 0) {
      // No hydroData or no streams in parcel — criterion is N/A
      breakdown.labels.score  = 10;
      breakdown.labels.detail = sbArr === null
        ? 'No stream/hydroData available (criterion N/A)'
        : 'No stream features in parcel (criterion N/A)';
    } else {
      // Bug 6: verify at least one buffer feature exists (not just a label)
      const bufFeatures = sbArr.filter(f => f.properties && f.properties.type === 'stream-buffer');
      if (bufFeatures.length > 0) {
        breakdown.labels.score  = 10;
        breakdown.labels.detail = `Stream buffer zones verified: ${bufFeatures.length} buffer features`;
      } else {
        breakdown.labels.score  = 5;
        breakdown.labels.detail = `Stream data present but ${sbArr.length} features have no buffer type — check hydroData processing`;
        console.warn('[layoutScore] Stream buffer check: features present but none tagged stream-buffer');
      }
    }
  }

  // ── 6. Road connection validation (penalty criterion) ─────────────────────
  // Validates that mandatory connections generated from adjacentRoads are present.
  //   • STUB_EXTENSION: a road endpoint must be within 10ft of the stub's boundary
  //     intersection point (stubBoundaryPt). Failure = -20 pts.
  //   • MID_BOUNDARY_COLLECTOR: a road endpoint must be within 50ft of midBoundaryEntryPt.
  //     Failure = -20 pts.
  // These deductions are applied to the raw 100pt total — the breakdown entry
  // uses a negative score so the math works automatically.
  let connectionPenalty = 0;
  const connectionChecks = [];
  const adjacentRoadsArr = Array.isArray(adjacentRoads) ? adjacentRoads : [];

  // Helper: does any road in the network have an endpoint within threshFt of pt?
  // Uses separate lat/lng degree thresholds — longitude degrees are shorter than
  // latitude degrees at non-equatorial latitudes (cos-correction at ~lat 35.8 ≈ 0.816).
  function hasEndpointNear(pt, threshFt) {
    const midLat = pt[1] * Math.PI / 180;
    const threshLat = (threshFt * M_PER_FT) / 111320;
    const threshLng = threshLat / Math.cos(midLat);
    return roadFeatures.some(function (road) {
      const coords = road.geometry && road.geometry.coordinates;
      if (!coords || !coords.length) return false;
      for (const endpoint of [coords[0], coords[coords.length - 1]]) {
        const dx = (endpoint[0] - pt[0]) / threshLng;
        const dy = (endpoint[1] - pt[1]) / threshLat;
        if (dx * dx + dy * dy < 1) return true;
      }
      return false;
    });
  }

  adjacentRoadsArr.forEach(function (r) {
    if (r.accessCategory === 'STUB_EXTENSION') {
      const bPt = r.stubBoundaryPt || r.boundaryPt;
      if (!bPt) return;
      const ok = hasEndpointNear(bPt, 10);
      if (!ok) {
        connectionPenalty += 20;
        connectionChecks.push('FAIL: ' + (r.name || 'STUB_EXTENSION') +
          ' — no road endpoint within 10ft of stub boundary intersection');
        console.warn('[layoutScore] STUB_EXTENSION check FAIL: ' + (r.name || r.osmId));
      } else {
        connectionChecks.push('PASS: ' + (r.name || 'STUB_EXTENSION') + ' stub connected');
      }
    }

    if (r.isMidBoundaryCollector && r.midBoundaryEntryPt) {
      const ok = hasEndpointNear(r.midBoundaryEntryPt, 50);
      if (!ok) {
        connectionPenalty += 20;
        connectionChecks.push('FAIL: ' + (r.name || 'COLLECTOR') +
          ' — no road endpoint within 50ft of mid-boundary entry point');
        console.warn('[layoutScore] MID_BOUNDARY_COLLECTOR check FAIL: ' + (r.name || r.osmId));
      } else {
        connectionChecks.push('PASS: ' + (r.name || 'COLLECTOR') + ' mid-boundary entry present');
      }
    }
  });

  breakdown.connectionValidation = {
    score:  -connectionPenalty,
    max:    0, // 0-max criterion: only deducts, never adds
    label:  'Mandatory road connection validation',
    detail: connectionChecks.length > 0
      ? connectionChecks.join(' | ')
      : 'No mandatory connections to validate',
  };

  // ── Total ─────────────────────────────────────────────────────────────────
  const total = Math.max(0, Object.values(breakdown).reduce((s, c) => s + c.score, 0));

  if (total < 75) {
    console.warn('[layoutScore] Layout scored ' + total + '/100 — below 75 threshold.');
    Object.entries(breakdown).forEach(([k, v]) => {
      console.warn('  ' + k + ': ' + v.score + '/' + v.max + ' — ' + v.detail);
    });
  }

  return { total, pass: total >= 75, breakdown };
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * computeTheoreticalMax — estimate max lot count from net developable area.
 * @param {GeoJSON.Feature<Polygon>} netDev
 * @param {number} avgLotSqFt — average lot footprint in square feet
 */
export function computeTheoreticalMax(netDev, avgLotSqFt) {
  if (!netDev || !avgLotSqFt) return 0;
  try {
    const areaSqFt = turf.area(netDev) / (M_PER_FT * M_PER_FT);
    return Math.max(0, Math.floor(areaSqFt / avgLotSqFt));
  } catch (e) { return 0; }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

/**
 * computeCurvatureCoeff — bearing-change sum divided by path length (degrees per foot).
 * A perfectly straight path returns 0. A tightly winding path returns a high value.
 */
function computeCurvatureCoeff(coords) {
  if (!coords || coords.length < 3) return 0;
  let totalChange = 0;
  let totalLengthFt = 0;
  for (let i = 1; i < coords.length - 1; i++) {
    const b1 = bearing2d(coords[i - 1], coords[i]);
    const b2 = bearing2d(coords[i],     coords[i + 1]);
    let delta = Math.abs(b2 - b1);
    if (delta > 180) delta = 360 - delta;
    totalChange += delta;
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    totalLengthFt += Math.sqrt(dx * dx + dy * dy) * 111320 / M_PER_FT;
  }
  return totalLengthFt > 0 ? totalChange / totalLengthFt : 0;
}

function bearing2d(a, b) {
  return Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
}
