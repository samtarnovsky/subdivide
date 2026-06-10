/**
 * Lot Layout Engine — v2 (universal algorithmic refactor)
 *
 * CE order of operations:
 *   1. TCA (perimeter setback + elevation exclusion) → obstacles
 *   2. SCMs at stream-buffer × elevation local minima
 *   3. Play lawns from road geometry (dead ends, T-junctions, bends)
 *   4. Two-pass lot placement:
 *        a) For each road face compute block depth (perp to road)
 *        b) Classify: SF if depth ≥ SF min, TH if shallower, skip if unbuildable
 *        c) Assign product by proportional deficit tracking
 *        d) Place lots perpendicular to LOCAL road bearing
 *   5. Trim to target mix
 *   6. RCA as residual: compute remaining developable area, report actual %
 *
 * CRITICAL: import path is '../data/lennar-products.json' (NOT ../../../config/)
 */
import * as turf from '@turf/turf';
import PRODUCTS from '../data/lennar-products.json';

const M_PER_FT = 0.3048;

export const TCA_COLOR = '#6c8c5a';
export const ROS_COLOR = '#45b97c';
export const SCM_COLOR = '#1f6b8e';

// ── Coordinate helpers ────────────────────────────────────────────────────────
function ftToDeg(feet, latDeg) {
  latDeg = latDeg || 35.8;
  return {
    lat: (feet * M_PER_FT) / 111320,
    lng: (feet * M_PER_FT) / (111320 * Math.cos(latDeg * Math.PI / 180)),
  };
}

// Build a rotated rectangle.
// angleDeg rotates the lot; depth extends in the +Y direction (away from road face).
function makeLotRect(oLng, oLat, wFt, dFt, angleDeg, refLat) {
  var rad = angleDeg * Math.PI / 180;
  var cosA = Math.cos(rad), sinA = Math.sin(rad);
  var rx = ftToDeg(1, refLat).lng, ry = ftToDeg(1, refLat).lat;
  var local = [[-wFt / 2, 0], [wFt / 2, 0], [wFt / 2, dFt], [-wFt / 2, dFt]];
  var coords = local.map(function (p) {
    return [oLng + (p[0] * cosA - p[1] * sinA) * rx,
            oLat + (p[0] * sinA + p[1] * cosA) * ry];
  });
  coords.push(coords[0]);
  return turf.polygon([coords]);
}

// ── Polyline helpers ──────────────────────────────────────────────────────────
function polylineLength(coords) {
  var len = 0;
  for (var i = 0; i < coords.length - 1; i++) {
    var dx = coords[i + 1][0] - coords[i][0], dy = coords[i + 1][1] - coords[i][1];
    len += Math.sqrt(dx * dx + dy * dy);
  }
  return len;
}

function pointAlongPolyline(coords, targetDist) {
  var cum = 0;
  for (var i = 0; i < coords.length - 1; i++) {
    var dx = coords[i + 1][0] - coords[i][0], dy = coords[i + 1][1] - coords[i][1];
    var segLen = Math.sqrt(dx * dx + dy * dy);
    if (cum + segLen >= targetDist || i === coords.length - 2) {
      var t = segLen > 0 ? Math.min(1, (targetDist - cum) / segLen) : 0;
      return {
        x: coords[i][0] + t * dx,
        y: coords[i][1] + t * dy,
        bearing: Math.atan2(dy, dx),
      };
    }
    cum += segLen;
  }
  var last = coords[coords.length - 1], prev = coords[coords.length - 2] || coords[0];
  return { x: last[0], y: last[1], bearing: Math.atan2(last[1] - prev[1], last[0] - prev[0]) };
}

function ptInPoly(pt, poly) {
  try { return turf.booleanPointInPolygon(turf.point(pt), poly); } catch (e) { return false; }
}

// ── Product catalog helpers ───────────────────────────────────────────────────
function getIntUnit(th, item) {
  var plans = th.plans || [];
  return plans.find(function (p) { return p.name === item.interiorUnitName; })
    || plans[0]
    || { width: 24, maxDepth: 80, name: 'Int' };
}

function getEndUnit(th, item) {
  if (item.allInterior) return null;
  var plans = th.plans || [];
  return plans.find(function (p) { return p.name === item.endUnitName; })
    || plans.find(function (p) { return p.typicalRole === 'end'; })
    || plans[plans.length - 1]
    || null;
}

// Minimum block depth required for a product (feet)
function minDepthForProduct(item) {
  var th = PRODUCTS.townhomes.find(function (t) { return t.key === item.productKey; });
  if (th) {
    var intU = getIntUnit(th, item);
    return (intU.maxDepth || 80) + 20; // TH depth + minimal setbacks
  }
  var sf = PRODUCTS.singleFamily.find(function (s) { return s.key === item.productKey; });
  if (sf) {
    var plan = (sf.plans || []).find(function (p) { return p.name === item.planName; }) || sf.plans?.[0];
    return (plan ? plan.maxDepth : (sf.maxDepth || 110)) + 40; // SF depth + front+rear setbacks
  }
  return 120;
}

function getProductColor(key) {
  var th = PRODUCTS.townhomes.find(function (t) { return t.key === key; });
  if (th) return th.color;
  var sf = PRODUCTS.singleFamily.find(function (s) { return s.key === key; });
  return sf ? sf.color : '#888';
}

// ── Two-pass product selection ────────────────────────────────────────────────
// For each road face, select the product that:
//   a) fits in the available block depth
//   b) is furthest behind its target proportion (converges to correct mix)
function selectProductForFace(blockDepthFt, activeProducts, placedUnits, totalPct) {
  // Find products that fit in this depth
  var eligible = activeProducts.filter(function (p) {
    return blockDepthFt >= minDepthForProduct(p);
  });
  if (!eligible.length) return null;

  // Among eligible, pick the one most behind its target proportion
  var totalPlaced = activeProducts.reduce(function (s, p) {
    return s + (placedUnits[p.productKey] || 0);
  }, 0);

  var best = null, bestDeficit = -Infinity;
  eligible.forEach(function (p) {
    var target = (p.pct || 0) / (totalPct || 100);
    var actual = totalPlaced > 0 ? (placedUnits[p.productKey] || 0) / totalPlaced : 0;
    var deficit = target - actual;
    if (deficit > bestDeficit) { bestDeficit = deficit; best = p; }
  });
  return best || eligible[0];
}

// ── TH building polygon ───────────────────────────────────────────────────────
function makeTHBuilding(oLng, oLat, item, perpAngle, refLat) {
  var th = PRODUCTS.townhomes.find(function (t) { return t.key === item.productKey; });
  if (!th) return null;
  var intU = getIntUnit(th, item), endU = getEndUnit(th, item);
  var endW = endU ? endU.width : intU.width;
  var bs = item._autoBS || th.defaultBuildingSize || 4;
  var totalW = endU ? endW * 2 + intU.width * (bs - 2) : intU.width * bs;
  var depth = Math.max(intU.maxDepth, endU ? endU.maxDepth : 0);
  // Lot rotation: perpendicular to road bearing
  // perpAngle is the direction FROM road centerline TO lot face
  // angleDeg = perpAngle converted to degrees, minus 90 to orient the long axis along road
  var angleDeg = perpAngle * 180 / Math.PI - 90;
  var lot = makeLotRect(oLng, oLat, totalW, depth, angleDeg, refLat);
  if (!lot) return null;

  // Unit dividers along width
  var unitWidths = [];
  if (!endU) {
    for (var i = 0; i < bs; i++) unitWidths.push(intU.width);
  } else {
    unitWidths.push(endW);
    for (var i = 0; i < bs - 2; i++) unitWidths.push(intU.width);
    unitWidths.push(endW);
  }
  var cumW = 0, dividers = [];
  unitWidths.slice(0, -1).forEach(function (w) { cumW += w; dividers.push(cumW); });

  lot.properties = {
    isBuildingGroup: true,
    productKey: item.productKey,
    collection: th.label,
    unitCount: bs,
    totalWidthFt: totalW,
    depthFt: depth,
    interiorUnit: intU.name,
    endUnit: endU ? endU.name : null,
    allInterior: item.allInterior,
    unitWidths: unitWidths,
    unitDividersFt: dividers,
    color: th.color,
    rearLoad: th.rearLoad || false,
    key: item.productKey,
    id: 'bldg_' + Math.random().toString(36).slice(2),
  };
  return lot;
}

// ── Fill road polyline with TH buildings ──────────────────────────────────────
// CRITICAL: walks FULL polyline (not per-segment) because smoothed roads have
// 80+ sub-segments each ~25ft, shorter than one building width.
function fillRoadFaceTH(coords, side, item, parcelFeature, obstacles, refLat, maxUnits) {
  var th = PRODUCTS.townhomes.find(function (t) { return t.key === item.productKey; });
  if (!th) return { units: 0, buildings: [] };
  var intU = getIntUnit(th, item), endU = getEndUnit(th, item);
  var endW = endU ? endU.width : intU.width;
  var totalLen = polylineLength(coords);

  // Auto-select building size 3–7 to maximize units in available length
  var bestBs = 3, bestCount = 0;
  for (var tryBs = 3; tryBs <= 7; tryBs++) {
    var tryW = endU ? endW * 2 + intU.width * (tryBs - 2) : intU.width * tryBs;
    var tryWDeg = ftToDeg(tryW, refLat).lng;
    if (tryWDeg <= 0) continue;
    var fits = Math.floor(totalLen / tryWDeg);
    if (fits * tryBs > bestCount) { bestCount = fits * tryBs; bestBs = tryBs; }
  }

  var bs = bestBs;
  item._autoBS = bs;
  var totalW = endU ? endW * 2 + intU.width * (bs - 2) : intU.width * bs;
  var bldgWDeg = ftToDeg(totalW, refLat).lng;
  // Half ROW (25ft) + front setback (~17ft) = 42ft from road centerline
  var sbDist = ftToDeg(42, refLat).lng;
  if (bldgWDeg <= 0 || totalLen < bldgWDeg * 1.2) return { units: 0, buildings: [] };

  var placed = 0, buildings = [];
  var pos = bldgWDeg / 2;

  while (pos + bldgWDeg / 2 <= totalLen && placed + bs <= maxUnits) {
    var pt = pointAlongPolyline(coords, pos);
    // Lot rotation: perpendicular to LOCAL road bearing at this point
    var perpAngle = pt.bearing + (side === 0 ? Math.PI / 2 : -Math.PI / 2);
    var oLng = pt.x + Math.cos(perpAngle) * sbDist;
    var oLat = pt.y + Math.sin(perpAngle) * sbDist;
    var bldg = makeTHBuilding(oLng, oLat, item, perpAngle, refLat);
    if (bldg) {
      try {
        // Use centroid-in-parcel check — diagonal parcel boundaries (like Triangle
        // Expressway) cause booleanContains to reject valid buildings with corner outside
        var bldgCen = turf.centroid(bldg).geometry.coordinates;
        if (ptInPoly(bldgCen, parcelFeature)) {
          var bldgBbox = turf.bbox(bldg);
          var ov = obstacles.some(function (o) {
            try {
              var ob = turf.bbox(o);
              if (bldgBbox[2] < ob[0] || bldgBbox[0] > ob[2] ||
                  bldgBbox[3] < ob[1] || bldgBbox[1] > ob[3]) return false;
              return turf.booleanOverlap(bldg, o) || turf.booleanContains(bldg, o) || turf.booleanContains(o, bldg);
            }
            catch (e) { return false; }
          });
          if (!ov) {
            obstacles.push(bldg);
            buildings.push(bldg);
            placed += bs;
          }
        }
      } catch (e) {}
    }
    pos += bldgWDeg;
  }
  return { units: placed, buildings };
}

// ── Fill road face with SF lots (full-polyline walk) ─────────────────────────
// CRITICAL: must walk the FULL polyline (like TH), not segment-by-segment.
// Smoothed spines have 80+ sub-segments each ~20-25ft. A 30ft lot width would
// yield floor(25/30)=0 lots on almost every segment. Full-polyline walk fixes
// this by placing lots at intervals along the parametric arc length regardless
// of individual segment boundaries.
function fillRoadFaceSF(coords, side, item, parcelFeature, obstacles, refLat, maxUnits) {
  var sf = PRODUCTS.singleFamily.find(function (s) { return s.key === item.productKey; });
  if (!sf) return { units: 0, lots: [] };
  var plan = (sf.plans || []).find(function (p) { return p.name === item.planName; }) || sf.plans?.[0];
  var w = plan ? plan.width : (sf.width || 40);
  var d = plan ? plan.maxDepth : (sf.maxDepth || 110);
  var lotWDeg = ftToDeg(w, refLat).lng;
  // Half ROW (25ft) + front setback (~17ft) = 42ft from road centerline
  var sbDist = ftToDeg(42, refLat).lng;
  var totalLen = polylineLength(coords);
  if (lotWDeg <= 0 || totalLen < lotWDeg) return { units: 0, lots: [] };

  var placed = 0, lots = [];
  // Start half a lot-width in so the lot doesn't overhang the road endpoint
  var pos = lotWDeg / 2;

  while (pos + lotWDeg / 2 <= totalLen && placed < maxUnits) {
    var pt = pointAlongPolyline(coords, pos);
    // Use LOCAL road bearing at this point for perpendicular lot orientation
    var perpAngle = pt.bearing + (side === 0 ? Math.PI / 2 : -Math.PI / 2);
    var angleDeg = perpAngle * 180 / Math.PI - 90;
    var oLng = pt.x + Math.cos(perpAngle) * sbDist;
    var oLat = pt.y + Math.sin(perpAngle) * sbDist;
    try {
      var lot = makeLotRect(oLng, oLat, w, d, angleDeg, refLat);
      // Use centroid-in-parcel check (more lenient than booleanContains for parcels
      // with diagonal boundaries like the Triangle Expressway edge at Billy Mills —
      // booleanContains rejects a lot if any corner is 1mm outside the parcel)
      var lotCen = turf.centroid(lot).geometry.coordinates;
      if (ptInPoly(lotCen, parcelFeature)) {
        var lotBbox = turf.bbox(lot);
        var ov = obstacles.some(function (o) {
          try {
            // Bbox pre-check: skip expensive polygon ops if bboxes don't overlap
            var ob = turf.bbox(o);
            if (lotBbox[2] < ob[0] || lotBbox[0] > ob[2] ||
                lotBbox[3] < ob[1] || lotBbox[1] > ob[3]) return false;
            return turf.booleanOverlap(lot, o) || turf.booleanContains(o, lot) || turf.booleanContains(lot, o);
          }
          catch (e) { return false; }
        });
        if (!ov) {
          lot.properties = {
            isBuildingGroup: false,
            productKey: item.productKey,
            collection: sf.label,
            planName: plan ? plan.name : null,
            width: w,
            depth: d,
            color: sf.color,
            key: item.productKey,
            id: 'lot_' + Math.random().toString(36).slice(2),
          };
          obstacles.push(lot);
          lots.push(lot);
          placed++;
        }
      }
    } catch (e) {}
    pos += lotWDeg;
  }
  return { units: placed, lots };
}

// ── TCA (Tree Conservation Area) ─────────────────────────────────────────────
function buildTCA(parcelFeature, elevAnalysis, udoStandards) {
  var bufFt = (udoStandards && udoStandards.perimeterBufferFt) || 30;
  var tca = null;
  try {
    var inner = turf.buffer(parcelFeature, -bufFt * M_PER_FT, { units: 'meters' });
    if (inner) tca = turf.difference(parcelFeature, inner);
  } catch (e) {}
  if (elevAnalysis && elevAnalysis.exclusionPolygon) {
    try {
      var clipped = turf.intersect(elevAnalysis.exclusionPolygon, parcelFeature);
      if (clipped) {
        tca = tca
          ? (function () { try { return turf.union(tca, clipped); } catch (e) { return tca; } })()
          : clipped;
      }
    } catch (e) {}
  }
  if (!tca) return [];
  return [{ type: 'tca', geometry: tca.geometry || tca, color: TCA_COLOR }];
}

// ── SCM placement at stream-buffer × elevation minima ────────────────────────
// Spec item (5): place SCMs at intersection of stream/wetland buffer zones
// with USGS elevation local minima (natural stormwater collection basins).
function placeSCMs(parcelFeature, elevAnalysis, hydroData, obstacles) {
  var scms = [];
  var parcelAcres = turf.area(parcelFeature) / 4046.856;
  var nSCMs = Math.max(2, Math.round(parcelAcres / 13));
  var minSpaceDeg = (250 * M_PER_FT) / 111320;

  var candidates = [];

  // Priority 1: points inside stream buffers at elevation minima
  if (hydroData && elevAnalysis && elevAnalysis.lowPoints) {
    var streamFeatures = (hydroData.features || []).filter(function (f) {
      return f.properties?._layer === 'stream' || f.properties?._layer === 'wetland';
    });
    if (streamFeatures.length > 0) {
      var bufferM = 50 * M_PER_FT; // 50ft stream buffer
      streamFeatures.forEach(function (sf) {
        try {
          var buf = turf.buffer(sf, bufferM, { units: 'meters' });
          if (!buf) return;
          elevAnalysis.lowPoints.forEach(function (pt) {
            if (candidates.length >= nSCMs * 3) return;
            var p = turf.point([pt.lng, pt.lat]);
            if (turf.booleanPointInPolygon(p, buf) && ptInPoly([pt.lng, pt.lat], parcelFeature)) {
              var tooClose = candidates.some(function (c) {
                return Math.sqrt((c[0] - pt.lng) ** 2 + (c[1] - pt.lat) ** 2) < minSpaceDeg;
              });
              if (!tooClose) candidates.push([pt.lng, pt.lat, pt.elevation || 0]);
            }
          });
        } catch (e) {}
      });
    }
  }

  // Priority 2: elevation minima alone (if no stream intersections found)
  if (candidates.length < nSCMs && elevAnalysis && elevAnalysis.lowPoints) {
    elevAnalysis.lowPoints.forEach(function (pt) {
      if (candidates.length >= nSCMs * 3) return;
      if (!ptInPoly([pt.lng, pt.lat], parcelFeature)) return;
      var tooClose = candidates.some(function (c) {
        return Math.sqrt((c[0] - pt.lng) ** 2 + (c[1] - pt.lat) ** 2) < minSpaceDeg;
      });
      if (!tooClose) candidates.push([pt.lng, pt.lat, pt.elevation || 0]);
    });
  }

  // Priority 3: fallback to ring insets if no elevation data
  if (!candidates.length) {
    var bbox = turf.bbox(parcelFeature);
    var cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
    var ring = parcelFeature.geometry.coordinates[0];
    var step = Math.max(1, Math.floor(ring.length / (nSCMs * 3)));
    for (var i = 0; i < ring.length; i += step) {
      if (candidates.length >= nSCMs * 2) break;
      var pt2 = ring[i];
      var dx = cx - pt2[0], dy = cy - pt2[1], len = Math.sqrt(dx * dx + dy * dy) || 1;
      var ins = (120 * M_PER_FT) / 111320;
      var inset = [pt2[0] + dx / len * ins, pt2[1] + dy / len * ins];
      if (ptInPoly(inset, parcelFeature)) candidates.push([inset[0], inset[1], 0]);
    }
  }

  // Place SCM ponds at candidates
  candidates.slice(0, nSCMs).forEach(function (cand, i) {
    var lng = cand[0], lat = cand[1];
    var scmAcres = 0.6 + Math.random() * 0.6;
    var scmM2 = scmAcres * 4046.856;
    var elongate = 1.8 + Math.random() * 0.6;
    var rBase = Math.sqrt(scmM2 / (Math.PI * elongate));
    var rLng = rBase * elongate / (111320 * Math.cos(lat * Math.PI / 180));
    var rLat = rBase / 111320;
    var rotate = Math.random() * Math.PI * 2;
    var indentAngle = rotate + Math.PI * 0.6, indentStr = 0.28 + Math.random() * 0.12;
    var pts = [];
    for (var k = 0; k <= 14; k++) {
      var a = (k / 14) * 2 * Math.PI + rotate;
      var rv = 0.85 + 0.20 * Math.sin(a * 1.7 + 0.8) + 0.10 * Math.cos(a * 2.9 + 1.2)
             - indentStr * Math.max(0, Math.cos(a - indentAngle));
      pts.push([lng + rLng * rv * Math.cos(a), lat + rLat * rv * Math.sin(a)]);
    }
    pts[14] = pts[0];
    try {
      var scm = turf.polygon([pts], { type: 'scm', id: 'scm_' + i, color: SCM_COLOR, elevation: cand[2] });
      var ov = obstacles.some(function (o) {
        try { return turf.booleanOverlap(scm, o); } catch (e) { return false; }
      });
      if (ov) {
        var sp = pts.map(function (p) {
          return [lng + (p[0] - lng) * 0.6, lat + (p[1] - lat) * 0.6];
        });
        sp[14] = sp[0];
        scm = turf.polygon([sp], { type: 'scm', id: 'scm_' + i, color: SCM_COLOR });
      }
      if (turf.booleanContains(parcelFeature, scm)) {
        scms.push(scm);
        obstacles.push(scm);
      }
    } catch (e) {}
  });
  return scms;
}

// ── Road geometry feature detection ──────────────────────────────────────────
// Spec item (6): find dead ends, T-junctions, and significant bends
// where play lawns should be placed.
function detectRoadFeatures(roadNetwork) {
  var features = [];
  var roads = roadNetwork.roads.features.filter(function (r) {
    return r.geometry && r.geometry.type === 'LineString' && r.properties?.type !== 'culdesac';
  });
  var junctionPts = roadNetwork.junctions || [];
  var thresh = (35 * M_PER_FT) / 111320; // 35ft proximity — matches connectivity snap in roadNetwork.js

  roads.forEach(function (road, ri) {
    var coords = road.geometry.coordinates;
    var type = road.properties?.type;

    // Dead end: endpoint of a loop road not connected to another road
    if (type === 'loop') {
      var endPt = coords[coords.length - 1];
      var isDeadEnd = true;
      roads.forEach(function (other, oi) {
        if (oi === ri || !other.geometry) return;
        var oc = other.geometry.coordinates;
        [oc[0], oc[oc.length - 1]].forEach(function (ep) {
          var d = Math.sqrt((ep[0] - endPt[0]) ** 2 + (ep[1] - endPt[1]) ** 2);
          if (d < thresh) isDeadEnd = false;
        });
      });
      if (isDeadEnd) {
        var approachBearing = Math.atan2(
          endPt[1] - coords[Math.max(0, coords.length - 5)][1],
          endPt[0] - coords[Math.max(0, coords.length - 5)][0]
        );
        features.push({ type: 'dead-end', pt: endPt, bearing: approachBearing, priority: 1 });
      }
    }

    // T-junction: start of a loop road is the exact spine junction point.
    // Place play lawn 60ft DOWN the side street from that junction (into the block corner).
    if (type === 'loop') {
      var startPt = coords[0];
      var awayBearing = Math.atan2(
        coords[Math.min(4, coords.length - 1)][1] - startPt[1],
        coords[Math.min(4, coords.length - 1)][0] - startPt[0]
      );
      // 60ft down the side street = inside the block corner, visible from both roads
      var offsetDeg = (60 * M_PER_FT) / 111320;
      var junctionPlayPt = [
        startPt[0] + Math.cos(awayBearing) * offsetDeg,
        startPt[1] + Math.sin(awayBearing) * offsetDeg,
      ];
      features.push({ type: 't-junction', pt: junctionPlayPt, bearing: awayBearing, priority: 2 });
    }

    // NOTE: spine bends are NOT used as play lawn triggers —
    // only road intersections and cul-de-sac dead ends qualify.
  });

  return features;
}

// ── Play lawn placement ───────────────────────────────────────────────────────
// Spec item (6): 0.006 × totalLots acres, min 0.3ac, max 2.0ac
// Placed at dead ends, T-junction interiors, significant road bends.
function placePlayLawns(roadFeatures, parcelFeature, obstacles, totalLots) {
  var parks = [];
  var targetAcres = Math.min(2.0, Math.max(0.3, 0.006 * (totalLots || 50)));
  var targetM2 = targetAcres * 4046.856;
  // Min 50ft dimension → radius ≥ 25ft
  var minR = (25 * M_PER_FT) / 111320;

  // Sort by priority (dead ends first, then T-junctions, then bends)
  var sorted = roadFeatures.slice().sort(function (a, b) { return a.priority - b.priority; });
  var minSpaceDeg = (150 * M_PER_FT) / 111320;

  sorted.forEach(function (feat) {
    if (parks.length >= Math.max(2, roadFeatures.length)) return;
    var ctr = feat.pt;
    if (!ptInPoly(ctr, parcelFeature)) return;
    // Don't stack play lawns too close together
    var tooClose = parks.some(function (p) {
      var pc = turf.centroid(p).geometry.coordinates;
      return Math.sqrt((pc[0] - ctr[0]) ** 2 + (pc[1] - ctr[1]) ** 2) < minSpaceDeg;
    });
    if (tooClose) return;

    // Build an organic rounded rectangle
    var r = Math.sqrt(targetM2 / (Math.PI * 1.5)) / 111320;
    r = Math.max(r, minR);
    var pts = [];
    for (var k = 0; k <= 14; k++) {
      var a = (k / 14) * 2 * Math.PI + (feat.bearing || 0);
      var rv = 0.85 + 0.18 * Math.sin(a * 2.1 + 0.3) + 0.12 * Math.cos(a * 3.3);
      pts.push([ctr[0] + r * rv * 1.4 * Math.cos(a), ctr[1] + r * rv * Math.sin(a)]);
    }
    pts[14] = pts[0];
    try {
      var park = turf.polygon([pts], {
        type: 'ros', id: 'play_' + feat.type + '_' + parks.length, color: ROS_COLOR,
      });
      if (!turf.booleanContains(parcelFeature, park)) return;
      var ov = obstacles.some(function (o) {
        try { return turf.booleanOverlap(park, o); } catch (e) { return false; }
      });
      if (!ov) { parks.push(park); obstacles.push(park); }
    } catch (e) {}
  });
  return parks;
}

// ── RCA as residual ───────────────────────────────────────────────────────────
// Spec item (4): place lots first, then compute remaining area vs required RCA%.
// Returns { residualAcres, residualPct, needsTrimming }.
function computeRCAResidual(parcelFeature, allLots, roadNetwork, scms, playLawns, requiredRcaPct) {
  var parcelAcres = turf.area(parcelFeature) / 4046.856;
  var requiredAcres = parcelAcres * (requiredRcaPct || 22) / 100;

  // Compute occupied area (lots + road buffer + SCMs + play lawns)
  var occupiedM2 = 0;
  allLots.forEach(function (l) { try { occupiedM2 += turf.area(l); } catch (e) {} });
  scms.forEach(function (s) { try { occupiedM2 += turf.area(s); } catch (e) {} });
  playLawns.forEach(function (p) { try { occupiedM2 += turf.area(p); } catch (e) {} });
  // Estimate road ROW: roads.length × avg length × ROW width
  var roadM2 = 0;
  (roadNetwork.roads.features || []).forEach(function (r) {
    try { roadM2 += turf.length(r, { units: 'meters' }) * 15; } catch (e) {} // ~50ft ROW
  });
  occupiedM2 += roadM2;

  var parcelM2 = parcelAcres * 4046.856;
  var residualM2 = Math.max(0, parcelM2 - occupiedM2);
  var residualAcres = residualM2 / 4046.856;
  var residualPct = (residualAcres / parcelAcres) * 100;

  return {
    residualAcres,
    residualPct,
    requiredAcres,
    needsTrimming: residualPct < (requiredRcaPct || 22),
    shortfallAcres: Math.max(0, requiredAcres - residualAcres),
  };
}

// ── Post-placement collision removal ─────────────────────────────────────────
// Hard constraint: no two lot polygons may have area overlap > 0.09 sq-m (~1 sq ft).
// Adjacent lots that share only an edge are allowed (turf.intersect returns null or
// a line geometry, not a polygon, for edge-only contact).
function removeCollidingLots(lots) {
  var threshM2 = 0.09; // ~1 sq ft
  var valid = lots.slice();
  for (var i = valid.length - 1; i >= 1; i--) {
    var bi = turf.bbox(valid[i]);
    for (var j = 0; j < i; j++) {
      var bj = turf.bbox(valid[j]);
      if (bi[2] < bj[0] || bi[0] > bj[2] || bi[3] < bj[1] || bi[1] > bj[3]) continue;
      try {
        var ix = turf.intersect(valid[i], valid[j]);
        if (ix && ix.geometry && ix.geometry.type !== 'LineString' &&
            ix.geometry.type !== 'MultiLineString' && ix.geometry.type !== 'Point' &&
            turf.area(ix) > threshM2) {
          valid.splice(i, 1);
          break;
        }
      } catch (e) {}
    }
  }
  return valid;
}

// ── Main layout generator ─────────────────────────────────────────────────────
export function generateLayout(parcelFeature, roadNetwork, mix, udoStandards, elevationGrid, productSelection) {
  udoStandards = udoStandards || {};
  var refLat = turf.center(parcelFeature).geometry.coordinates[1];
  var parcelAcres = turf.area(parcelFeature) / 4046.856;
  var excl = (elevationGrid && elevationGrid.exclusionPolygon) || null;

  // Active products with percentage > 0
  var activeProducts = productSelection && productSelection.length > 0
    ? productSelection.filter(function (p) { return (p.pct || 0) > 0; })
    : [
        { productKey: 'Carolina', category: 'singleFamily', pct: (mix.sf40Pct || 0) + (mix.sf50Pct || 0), planName: 'McHenry' },
        { productKey: 'Emory',    category: 'townhome',     pct: mix.thPct || 0, interiorUnitName: 'Dawson', endUnitName: 'Delaney', allInterior: false },
      ].filter(function (p) { return p.pct > 0; });

  if (!activeProducts.length) {
    activeProducts = [{ productKey: 'Carolina', category: 'singleFamily', pct: 100, planName: 'McHenry' }];
  }

  var totalPct = activeProducts.reduce(function (s, p) { return s + (p.pct || 0); }, 0) || 100;
  var obstacles = [];

  // ── Step 1: TCA ─────────────────────────────────────────────────────────────
  var elevAnalysis = (elevationGrid && elevationGrid._analyzed) ? elevationGrid : null;
  var tcaZones = buildTCA(parcelFeature, elevAnalysis, udoStandards);
  tcaZones.forEach(function (z) {
    try { obstacles.push(turf.feature(z.geometry)); } catch (e) {}
  });

  // ── Step 1b: Stream + wetland buffer exclusions ──────────────────────────────
  // CRITICAL: stream buffers must be hard obstacles for lot placement.
  // NC DEQ standards: perennial=100ft, intermittent=50ft, ephemeral/wetland=25ft.
  // These are added to obstacles BEFORE any lot is placed so no home can land
  // inside a required buffer setback.
  var hydroData = elevationGrid && elevationGrid._hydroData || null;
  var streamObstaclePolygon = null; // unified polygon for spine-crossing checks
  var streamBufs = []; // stream + wetland buffer polygons (returned for rendering)
  if (hydroData && hydroData.features && hydroData.features.length > 0) {
    console.log('[lotLayout] processing', hydroData.features.length, 'hydro features for stream buffers');
    hydroData.features.forEach(function (f) {
      var layer = f.properties && f.properties._layer;
      var sType = (f.properties && f.properties._streamType) || 'perennial';
      console.log('[lotLayout] hydro feature:', layer, f.geometry && f.geometry.type, sType, (f.properties && f.properties._source) || '');

      if (layer === 'stream-buffer') {
        // Pre-computed buffer polygon (municipal registry, NC WSWS, etc.) — clip directly, no additional buffering.
        try {
          var sbClipped = turf.intersect(f, parcelFeature);
          if (sbClipped) {
            sbClipped.properties = sbClipped.properties || {};
            sbClipped.properties.type        = 'stream-buffer';
            sbClipped.properties._layer      = 'stream-buffer';
            sbClipped.properties._streamType = sType;
            sbClipped.properties._source     = f.properties._source || '';
            sbClipped.properties._wsType     = f.properties._wsType || '';
            sbClipped.properties.bufFt       = f.properties.bufFt || 0;
            obstacles.push(sbClipped);
            streamBufs.push(sbClipped);
            console.log('[lotLayout] stream-buffer clipped OK, source:', sbClipped.properties._source);
          } else {
            console.log('[lotLayout] stream-buffer intersect returned null (no overlap with parcel)');
          }
        } catch (e) {
          console.warn('[lotLayout] stream-buffer intersect error:', e.message, 'geomType:', f.geometry && f.geometry.type);
        }
        return;
      }

      var bufFt = layer === 'stream'
        ? (sType === 'perennial' ? 100 : sType === 'intermittent' ? 50 : 25)
        : layer === 'wetland' ? 25 : 0;
      if (!bufFt) return;
      try {
        // Buffer the stream line/polygon by the required setback
        var buffered = turf.buffer(f, bufFt * M_PER_FT, { units: 'meters' });
        var clipped  = turf.intersect(buffered, parcelFeature);
        if (clipped) {
          // Tag so canvas renderer can label it correctly
          clipped.properties = clipped.properties || {};
          clipped.properties.type        = 'stream-buffer';
          clipped.properties._layer      = layer;
          clipped.properties._streamType = sType;  // 'perennial'|'intermittent'|'ephemeral'|'wetland'
          clipped.properties.bufFt       = bufFt;
          obstacles.push(clipped);
          streamBufs.push(clipped);
        }
        // Also add the raw stream/wetland feature itself (0ft setback — no building ON stream)
        var rawClipped = turf.intersect(f, parcelFeature);
        if (rawClipped) {
          rawClipped.properties = rawClipped.properties || {};
          rawClipped.properties.type   = 'stream-raw';
          rawClipped.properties._layer = layer;
          obstacles.push(rawClipped);
          streamBufs.push(rawClipped);
        }
      } catch (e) {}
    });
    console.log('[lotLayout] streamBufs total:', streamBufs.length);
    if (streamBufs.length > 0) {
      streamObstaclePolygon = streamBufs.reduce(function (acc, f) {
        try { return turf.union(acc, f); } catch (e) { return acc; }
      });
      console.log('[lotLayout] stream obstacle zones:', streamBufs.length,
        'features added to obstacles');
    }
  }

  // ── Step 2: SCMs at stream × elevation minima ───────────────────────────────
  var scms = placeSCMs(parcelFeature, elevAnalysis, hydroData, obstacles);

  // ── Steps 3–4: Lot placement with two-pass block-width classification ────────
  var allLots = [];
  var placedUnits = {}, placedBuildings = {};
  activeProducts.forEach(function (p) { placedUnits[p.productKey] = 0; placedBuildings[p.productKey] = []; });

  // Generous per-product unit budgets — trim step controls actual mix
  var estMax = Math.floor(parcelAcres * 2.0 / 0.05); // rough max units
  var budgets = {};
  activeProducts.forEach(function (p) {
    budgets[p.productKey] = Math.max(15, Math.round(estMax * (p.pct || 0) / totalPct));
  });

  // ── Two-pass lot placement: Pass 1 = all SF, Pass 2 = convert south faces to TH ──
  // This guarantees TH is a contiguous cluster at the south end of the plan.

  // Split active products into SF and TH sets
  var thProducts2 = activeProducts.filter(function(p) {
    return PRODUCTS.townhomes.some(function(t) { return t.key === p.productKey; });
  });
  var sfProducts2 = activeProducts.filter(function(p) {
    return PRODUCTS.singleFamily.some(function(s) { return s.key === p.productKey; });
  });
  var thTotalPct2  = thProducts2.reduce(function(s,p){ return s+(p.pct||0); }, 0);
  var sfActualPct2 = sfProducts2.reduce(function(s,p){ return s+(p.pct||0); }, 0) || 100;

  // Collect road faces with metadata
  var roadFaces = [];
  (roadNetwork.roads.features || []).forEach(function(road) {
    var rtype = road.properties && road.properties.type;
    if (rtype === 'culdesac') return;
    var coords = road.geometry && road.geometry.coordinates;
    if (!coords || coords.length < 2) return;
    var nSides = (rtype === 'spine' || rtype === 'loop') ? 2 : 1;
    var armType = (road.properties && road.properties.arm) || '';
    for (var side = 0; side < nSides; side++) {
      var midIdx = Math.floor(coords.length / 2);
      roadFaces.push({ road: road, side: side, coords: coords,
                        midLat: coords[midIdx][1], armType: armType });
    }
  });

  // Block depth helper — how deep is the buildable area perpendicular to this face
  function faceBlockDepthFn(face) {
    var coords = face.coords, side = face.side;
    var midIdx = Math.floor(coords.length / 2);
    var midPt  = coords[midIdx];
    var prevPt = coords[Math.max(0, midIdx - 1)];
    var nextPt = coords[Math.min(coords.length - 1, midIdx + 1)];
    var bearing     = Math.atan2(nextPt[1] - prevPt[1], nextPt[0] - prevPt[0]);
    var perpBearing = bearing + (side === 0 ? Math.PI / 2 : -Math.PI / 2);
    var blockDepthFt = 0, stepDeg = (20 * M_PER_FT) / 111320;
    var pt = midPt.slice();
    for (var j = 0; j < 150; j++) {
      var nxt = [pt[0] + Math.cos(perpBearing) * stepDeg, pt[1] + Math.sin(perpBearing) * stepDeg];
      try { if (!turf.booleanPointInPolygon(turf.point(nxt), parcelFeature)) break; } catch(e) { break; }
      if (excl) { try { if (turf.booleanPointInPolygon(turf.point(nxt), excl)) break; } catch(e) {} }
      pt = nxt; blockDepthFt += 20;
    }
    return blockDepthFt;
  }

  // ── Pass 1: fill every face with SF ─────────────────────────────────────────
  var sfPass1Units = {};
  sfProducts2.forEach(function(p) { sfPass1Units[p.productKey] = 0; });
  var sfPass1Budget = estMax * 2; // generous; trim step will correct

  var faceLotsMap = {}; // fi → array of placed lots for that face
  roadFaces.forEach(function(face, fi) {
    faceLotsMap[fi] = [];
    if (!sfProducts2.length) return;
    var blockDepthFt = faceBlockDepthFn(face);
    var item = selectProductForFace(blockDepthFt, sfProducts2, sfPass1Units, sfActualPct2);
    if (!item) return;
    if ((sfPass1Units[item.productKey] || 0) >= sfPass1Budget) return;
    var maxU = sfPass1Budget - (sfPass1Units[item.productKey] || 0);
    var sfRes = fillRoadFaceSF(face.coords, face.side, item, parcelFeature, obstacles, refLat, maxU);
    sfRes.lots.forEach(function(l) {
      l.properties._faceIdx = fi;
      allLots.push(l);
      faceLotsMap[fi].push(l);
      sfPass1Units[item.productKey] = (sfPass1Units[item.productKey] || 0) + 1;
      placedUnits[item.productKey]  = (placedUnits[item.productKey]  || 0) + 1;
    });
  });

  // ── Pass 2: convert southernmost face(s) to TH until quota met ──────────────
  if (thProducts2.length > 0 && thTotalPct2 > 0) {
    var totalSFPlaced = allLots.length;
    // TH needed: thTotalPct2 share of the combined total
    // e.g. 40% TH + 60% SF → TH = SF * (40/60)
    var thTarget2 = Math.round(totalSFPlaced * thTotalPct2 / sfActualPct2);
    var thPct2Calc = thProducts2.reduce(function(s,p){return s+(p.pct||0);},0) || thTotalPct2;
    var thPass2Units = {};
    thProducts2.forEach(function(p) { thPass2Units[p.productKey] = 0; });
    var thTotalPlaced2 = 0;

    // Sort south-first (lowest latitude = most south)
    var facesSouthFirst = roadFaces.map(function(f, i){ return {f:f, fi:i}; })
      .sort(function(a, b){ return a.f.midLat - b.f.midLat; });

    facesSouthFirst.forEach(function(item_) {
      if (thTotalPlaced2 >= thTarget2) return;
      var face = item_.f, fi = item_.fi;
      // North arms stay SF only (SF corridor along Apex Barbecue Rd side)
      if (face.armType === 'north' || face.armType === 'north-transverse') return;

      // Strategy: attempt TH placement only AFTER temporarily removing this face's SF
      // lots from obstacles. If TH fits, commit the swap. If not, restore SF so the
      // face is not left empty.
      var blockDepthFt2 = faceBlockDepthFn(face);
      var remaining2 = thTarget2 - thTotalPlaced2;
      var thItem = selectProductForFace(blockDepthFt2, thProducts2, thPass2Units, thPct2Calc);
      if (!thItem) return;

      // Collect SF lot IDs on this face and their obstacle indices
      var sfFaceLots = faceLotsMap[fi] || [];
      var sfFaceIds = new Set(sfFaceLots.map(function(l){ return l.properties && l.properties.id; }).filter(Boolean));
      // Temporarily splice face SF lots out of obstacles
      var spliced = [];
      if (sfFaceIds.size > 0) {
        for (var oi2 = obstacles.length - 1; oi2 >= 0; oi2--) {
          var oF2 = obstacles[oi2];
          if (oF2.properties && oF2.properties.id && sfFaceIds.has(oF2.properties.id)) {
            spliced.push({ idx: oi2, feat: obstacles[oi2] });
            obstacles.splice(oi2, 1);
          }
        }
      }

      // Probe TH placement with SF cleared
      var thRes = fillRoadFaceTH(face.coords, face.side, thItem, parcelFeature, obstacles, refLat, remaining2);

      if (thRes.units === 0) {
        // TH doesn't fit — restore SF lots to obstacles (order irrelevant, just presence)
        spliced.forEach(function(s) { obstacles.push(s.feat); });
        return;
      }

      // TH succeeded — permanently remove SF from allLots + placedUnits
      if (sfFaceIds.size > 0) {
        sfFaceLots.forEach(function(l) {
          var k = l.properties && l.properties.key;
          if (k) placedUnits[k] = Math.max(0, (placedUnits[k] || 0) - 1);
        });
        allLots = allLots.filter(function(l){ return !sfFaceIds.has(l.properties && l.properties.id); });
      }
      faceLotsMap[fi] = [];

      // Commit TH buildings
      thRes.buildings.forEach(function(b) {
        b.properties._faceIdx = fi;
        allLots.push(b);
        faceLotsMap[fi].push(b);
      });
      thTotalPlaced2 += thRes.units;
      thPass2Units[thItem.productKey] = (thPass2Units[thItem.productKey] || 0) + thRes.units;
      placedUnits[thItem.productKey]  = (placedUnits[thItem.productKey]  || 0) + thRes.units;
    });
  }

  // ── Step 5: Play lawns from road geometry ────────────────────────────────────
  var totalUnitsBeforePlay = Object.values(placedUnits).reduce(function (s, v) { return s + v; }, 0);
  var roadFeatureList = detectRoadFeatures(roadNetwork);
  var playLawns = placePlayLawns(roadFeatureList, parcelFeature, obstacles, totalUnitsBeforePlay);

  // ── Step 6: Trim to target mix ───────────────────────────────────────────────
  var totalPlaced = Object.values(placedUnits).reduce(function (s, v) { return s + v; }, 0);
  if (totalPlaced > 0) {
    // Find the scale factor that brings all products to their target proportions
    var minScale = Infinity;
    activeProducts.forEach(function (p) {
      if ((p.pct || 0) > 0 && (placedUnits[p.productKey] || 0) > 0) {
        var s = (placedUnits[p.productKey] || 0) / ((p.pct || 0) / totalPct);
        if (s < minScale) minScale = s;
      }
    });
    if (isFinite(minScale) && minScale > 0) {
      activeProducts.forEach(function (p) {
        var target = Math.round((p.pct || 0) / totalPct * minScale);
        var isTH = PRODUCTS.townhomes.some(function (t) { return t.key === p.productKey; });
        var unitFieldFn = isTH
          ? function (l) { return l.properties && l.properties.isBuildingGroup ? (l.properties.unitCount || 1) : 0; }
          : function (l) { return l.properties && !l.properties.isBuildingGroup ? 1 : 0; };
        var excess = (placedUnits[p.productKey] || 0) - target;
        if (excess <= 0) return;
        var removed = 0;
        for (var i = allLots.length - 1; i >= 0 && removed < excess; i--) {
          if (allLots[i].properties && allLots[i].properties.key === p.productKey) {
            var units = unitFieldFn(allLots[i]);
            if (units > 0) { allLots.splice(i, 1); removed += units; }
          }
        }
        placedUnits[p.productKey] = Math.max(0, (placedUnits[p.productKey] || 0) - removed);
      });
    }
  }

  // ── Step 7: RCA as residual ──────────────────────────────────────────────────
  var reqRcaPct = (udoStandards && udoStandards.rcaPct) || 22;
  var rcaResidual = computeRCAResidual(parcelFeature, allLots, roadNetwork, scms, playLawns, reqRcaPct);

  // If RCA is short, trim lowest-density road faces' lots to free up space
  if (rcaResidual.needsTrimming && rcaResidual.shortfallAcres > 0.5) {
    var toRemoveM2 = rcaResidual.shortfallAcres * 4046.856;
    var removedM2 = 0;
    for (var i = allLots.length - 1; i >= 0 && removedM2 < toRemoveM2; i--) {
      try {
        var lotArea = turf.area(allLots[i]);
        var units = allLots[i].properties?.isBuildingGroup ? (allLots[i].properties.unitCount || 1) : 1;
        var lotKey = allLots[i].properties && allLots[i].properties.key;
        if (lotKey) placedUnits[lotKey] = Math.max(0, (placedUnits[lotKey] || 0) - units);
        allLots.splice(i, 1);
        removedM2 += lotArea;
      } catch (e) {}
    }
  }

  // Deduplicate (defensive)
  var seen = new Set();
  allLots = allLots.filter(function (l) {
    if (!l.properties || !l.properties.id) return false;
    if (seen.has(l.properties.id)) return false;
    seen.add(l.properties.id); return true;
  });

  // Hard collision guard (Bug 1): remove any lots that still have area overlap
  allLots = removeCollidingLots(allLots);

  // ── Site data ────────────────────────────────────────────────────────────────
  var totalUnits = 0, countByProduct = {};
  allLots.forEach(function (l) {
    var units = l.properties.isBuildingGroup ? (l.properties.unitCount || 1) : 1;
    totalUnits += units;
    countByProduct[l.properties.key] = (countByProduct[l.properties.key] || 0) + units;
  });
  if (totalUnits === 0) totalUnits = allLots.length;

  var tcaM2 = tcaZones.reduce(function (s, z) {
    try { return s + turf.area(z.geometry); } catch (e) { return s; }
  }, 0);
  var rosM2 = playLawns.reduce(function (s, p) {
    try { return s + turf.area(p); } catch (e) { return s; }
  }, 0);
  var tcaAc = tcaM2 / 4046.856, rosAc = rosM2 / 4046.856;

  // Actual RCA = TCA + residual undeveloped (use residual if larger)
  var actualRcaAc = Math.max(tcaAc, rcaResidual.residualAcres);
  var actualRcaPct = (actualRcaAc / parcelAcres) * 100;

  // Legacy TH/SF unit counters for backward compat
  var thU = 0, sfU = 0;
  Object.keys(countByProduct).forEach(function (k) {
    if (PRODUCTS.townhomes.some(function (t) { return t.key === k; })) thU += countByProduct[k];
    else sfU += countByProduct[k];
  });

  var siteData = {
    acreage: parcelAcres.toFixed(2),
    totalLots: totalUnits,
    totalBuildings: allLots.length,
    density: totalUnits > 0 ? (totalUnits / parcelAcres).toFixed(2) : '0.00',
    thLots: thU, sf40Lots: sfU, sf50Lots: 0, sf60Lots: 0,
    thPct: totalUnits > 0 ? Math.round(thU / totalUnits * 100) : 0,
    sf40Pct: totalUnits > 0 ? Math.round(sfU / totalUnits * 100) : 0,
    sf50Pct: 0, sf60Pct: 0,
    countByProduct,
    tcaAcres: tcaAc.toFixed(2),
    tcaPct: (tcaAc / parcelAcres * 100).toFixed(1),
    rcaAcres: actualRcaAc.toFixed(2),
    rcaPct: actualRcaPct.toFixed(1),
    rosAcres: rosAc.toFixed(2),
    rosPct: (rosAc / parcelAcres * 100).toFixed(1),
    scmCount: scms.length,
    playLawnCount: playLawns.length,
  };

  return {
    lots: allLots,
    tcaZones,
    rosParks: playLawns,
    scms,
    siteData,
    budget: budgets,
    placedCounts: placedUnits,
    rcaResidual,
    streamBuffers: streamBufs, // buffer polygons for canvas rendering + score validation
  };
}

// Legacy export — LOT_TYPES retained for any code that imports it
export const LOT_TYPES = {
  TH24:  { key: 'TH24',  label: "TH",      width: 24, depth: 80,  color: '#e74c3c' },
  SF40:  { key: 'SF40',  label: "40' SF",   width: 40, depth: 100, color: '#f39c12' },
  SF50:  { key: 'SF50',  label: "50' SF",   width: 50, depth: 110, color: '#27ae60' },
  SF60:  { key: 'SF60',  label: "60' SF",   width: 60, depth: 120, color: '#2980b9' },
};
