/**
 * Road Network Generator — v3 (T-spine + medial axis)
 *
 * Topology detection:
 *   – Lateral entry (E/W boundary, e.g. Kelly Rd 110' ROW arterial on west):
 *       T-spine — arms go N (with terminal cul-de-sac) and S (to Fahey Dr),
 *       Kelly Rd stub connector shows the physical connection.
 *   – North/South entry (e.g. Apex Barbecue Rd):
 *       Standard medial-axis spine with forced far-boundary terminus.
 *
 * Entry point scoring weights longest boundary segment, so a long west-boundary
 * arterial (Kelly Rd) naturally outscores shorter north/south segments.
 *
 * Exports:
 *   generateRoadNetwork(parcel, options, elevAnalysis) →
 *     { roads, junctions, spinePts, entryPoint, secondaryEntry, netDev }
 *   computeBlockDepth(roadPt, roadBearing, parcel, excl, refLat) → feet
 *   estimateRoadLengthFt(network) → number
 */
import * as turf from '@turf/turf';

const M_PER_FT = 0.3048;

// ── Catmull-Rom smoothing ─────────────────────────────────────────────────────
function smooth(pts, tension, segs) {
  tension = tension || 0.4;
  segs = segs || 16;
  if (pts.length < 3) return pts;
  var out = [pts[0]];
  for (var i = 0; i < pts.length - 1; i++) {
    var p0 = pts[Math.max(0, i - 1)];
    var p1 = pts[i];
    var p2 = pts[i + 1];
    var p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (var t = 1; t <= segs; t++) {
      var s = t / segs, s2 = s * s, s3 = s2 * s;
      out.push([
        0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * tension * s +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * tension * s2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * tension * s3),
        0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * tension * s +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * tension * s2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * tension * s3),
      ]);
    }
  }
  return out;
}

// ── Point-in-polygon helpers ──────────────────────────────────────────────────
function ptInParcel(pt, parcel) {
  try { return turf.booleanPointInPolygon(turf.point(pt), parcel); } catch (e) { return false; }
}

function ptInExclusion(pt, excl) {
  if (!excl) return false;
  try { return turf.booleanPointInPolygon(turf.point(pt), excl); } catch (e) { return false; }
}

function lerp(a, b, t) {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

// Push a waypoint away from the exclusion zone centroid
function pushAwayFromExclusion(pt, excl, parcel, pushDist) {
  if (!excl || !ptInExclusion(pt, excl)) return pt;
  try {
    var ctr = turf.centroid(excl).geometry.coordinates;
    var dx = pt[0] - ctr[0], dy = pt[1] - ctr[1];
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var d = pushDist || (turf.bbox(parcel)[2] - turf.bbox(parcel)[0]) * 0.06;
    var c = [pt[0] + dx / len * d, pt[1] + dy / len * d];
    if (!ptInParcel(c, parcel)) c = [pt[0] - dx / len * d, pt[1] - dy / len * d];
    return ptInParcel(c, parcel) ? c : pt;
  } catch (e) { return pt; }
}

// Walk from start in bearing direction until parcel edge or exclusion
function walkToEdgeSafe(start, bearing, parcel, excl, stepDeg) {
  var pt = start.slice();
  for (var i = 0; i < 400; i++) {
    var next = [pt[0] + Math.cos(bearing) * stepDeg, pt[1] + Math.sin(bearing) * stepDeg];
    if (!ptInParcel(next, parcel)) return pt;
    if (excl && ptInExclusion(next, excl)) return pt;
    pt = next;
  }
  return pt;
}

// ── Net developable polygon ───────────────────────────────────────────────────
function computeNetDev(parcel, excl, perimBufFt) {
  perimBufFt = perimBufFt || 50;
  try {
    var inner = turf.buffer(parcel, -perimBufFt * M_PER_FT, { units: 'meters' });
    if (!inner || turf.area(inner) < 500) return parcel;
    if (excl) {
      try {
        var diff = turf.difference(inner, excl);
        if (diff && turf.area(diff) > 100) return diff;
      } catch (e) {}
    }
    return inner;
  } catch (e) { return parcel; }
}

// ── Entry point scoring ───────────────────────────────────────────────────────
// Longest boundary segment = primary road frontage proxy.
// A 110' ROW arterial running the full west edge (Kelly Rd) will naturally
// outscore shorter north/south segments and be correctly identified as the
// primary spine anchor → triggers T-spine topology.
function scoreEntryPoint(parcel, elevAnalysis) {
  if (elevAnalysis && elevAnalysis.entryPoint) return elevAnalysis.entryPoint;

  var ring = parcel.geometry.coordinates[0];
  var bbox = turf.bbox(parcel);
  var bestScore = -Infinity, bestMid = null;

  for (var i = 0; i < ring.length - 1; i++) {
    var a = ring[i], b = ring[i + 1];
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len = Math.sqrt(dx * dx + dy * dy);
    var midX = (a[0] + b[0]) / 2, midY = (a[1] + b[1]) / 2;
    var relX = (midX - bbox[0]) / ((bbox[2] - bbox[0]) || 1);
    var relY = (midY - bbox[1]) / ((bbox[3] - bbox[1]) || 1);
    var edgeProx = Math.min(relX, 1 - relX, relY, 1 - relY);
    var score = len * (1 + (0.5 - edgeProx) * 0.8);
    if (score > bestScore) { bestScore = score; bestMid = [midX, midY]; }
  }

  if (bestMid) {
    try {
      var snapped = turf.nearestPointOnLine(turf.lineString(ring), turf.point(bestMid));
      return snapped.geometry.coordinates;
    } catch (e) {}
  }
  return bestMid || [(bbox[0] + bbox[2]) / 2, bbox[3]];
}

// ── Far-boundary entry (second access, straight-spine only) ──────────────────
function scoreFarEntry(parcel, primaryEntry) {
  var ring = parcel.geometry.coordinates[0];
  var bbox = turf.bbox(parcel);
  var bw = bbox[2] - bbox[0] || 1, bh = bbox[3] - bbox[1] || 1;

  var relX = (primaryEntry[0] - bbox[0]) / bw;
  var relY = (primaryEntry[1] - bbox[1]) / bh;
  var dTop = 1 - relY, dBot = relY, dLeft = relX, dRight = 1 - relX;
  var nearSide = Math.min(dTop, dBot, dLeft, dRight);

  function onFar(mx, my) {
    if (nearSide === dBot)  return my > 0.70;
    if (nearSide === dTop)  return my < 0.30;
    if (nearSide === dLeft) return mx > 0.70;
    /* dRight */             return mx < 0.30;
  }

  var bestLen = -1, bestMid = null;
  for (var i = 0; i < ring.length - 1; i++) {
    var a = ring[i], b = ring[i + 1];
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len = Math.sqrt(dx * dx + dy * dy);
    var midX = (a[0] + b[0]) / 2, midY = (a[1] + b[1]) / 2;
    var mx = (midX - bbox[0]) / bw, my = (midY - bbox[1]) / bh;
    if (!onFar(mx, my)) continue;
    if (len > bestLen) { bestLen = len; bestMid = [midX, midY]; }
  }

  if (!bestMid) return null;
  try {
    var snapped = turf.nearestPointOnLine(turf.lineString(ring), turf.point(bestMid));
    return snapped.geometry.coordinates;
  } catch (e) { return bestMid; }
}

// ── Boundary entry by cardinal side (T-spine arms) ───────────────────────────
// Finds the longest parcel-boundary segment in the specified 30% of the parcel.
// side: 'north' | 'south' | 'east' | 'west'
function scoreBoundaryEntry(parcel, side) {
  var ring = parcel.geometry.coordinates[0];
  var bbox = turf.bbox(parcel);
  var bw = bbox[2] - bbox[0] || 1, bh = bbox[3] - bbox[1] || 1;

  var bestLen = -1, bestMid = null;
  for (var i = 0; i < ring.length - 1; i++) {
    var a = ring[i], b = ring[i + 1];
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len = Math.sqrt(dx * dx + dy * dy);
    var midX = (a[0] + b[0]) / 2, midY = (a[1] + b[1]) / 2;
    var mx = (midX - bbox[0]) / bw, my = (midY - bbox[1]) / bh;

    var on = (side === 'north' && my > 0.70) ||
             (side === 'south' && my < 0.30) ||
             (side === 'east'  && mx > 0.70) ||
             (side === 'west'  && mx < 0.30);
    if (on && len > bestLen) { bestLen = len; bestMid = [midX, midY]; }
  }

  if (!bestMid) return null;
  try {
    var snapped = turf.nearestPointOnLine(turf.lineString(ring), turf.point(bestMid));
    return snapped.geometry.coordinates;
  } catch (e) { return bestMid; }
}

// ── netDev boundary snap ──────────────────────────────────────────────────────
function snapToNetDevBoundary(pt, netDev) {
  if (!pt || !netDev) return pt;
  try {
    var ring = netDev.geometry.type === 'MultiPolygon'
      ? netDev.geometry.coordinates.reduce(function (best, coords) {
          var a = turf.area(turf.polygon(coords));
          return (!best || a > best.a) ? { ring: coords[0], a: a } : best;
        }, null).ring
      : netDev.geometry.coordinates[0];
    var snapped = turf.nearestPointOnLine(turf.lineString(ring), turf.point(pt));
    return snapped.geometry.coordinates;
  } catch (e) { return pt; }
}

// ── Internal T-spine junction ─────────────────────────────────────────────────
// Projects the lateral-boundary entry point inward toward the parcel centroid
// by inwardFt, giving the junction where the N and S arms split.
function computeInternalJunction(anchorPt, parcelFeature, inwardFt) {
  try {
    var ctr = turf.centroid(parcelFeature).geometry.coordinates;
    var dx = ctr[0] - anchorPt[0], dy = ctr[1] - anchorPt[1];
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    var distDeg = (inwardFt * M_PER_FT) / 111320;
    var pt = [anchorPt[0] + (dx / len) * distDeg, anchorPt[1] + (dy / len) * distDeg];
    return ptInParcel(pt, parcelFeature) ? pt : anchorPt;
  } catch (e) { return anchorPt; }
}

// ── Arm waypoints for T-spine ─────────────────────────────────────────────────
// Generates 3 waypoints: [fromPt, midSliceCentroid, toPt].
// The slice centroid at the midpoint latitude provides slight medial-axis
// correction so the arm follows the widest path rather than a bare diagonal.
// Using only 3 waypoints gives clean curves with no waypoint-jumping zig-zags.
function computeArmWaypoints(netDev, fromPt, toPt) {
  var waypoints = [fromPt.slice()];

  if (!toPt) {
    waypoints.push(fromPt.slice()); // degenerate, caller will trim
    return waypoints;
  }

  var midLat = (fromPt[1] + toPt[1]) / 2;
  var midLng = (fromPt[0] + toPt[0]) / 2;
  var bbox = turf.bbox(netDev);
  var sliceH = (bbox[3] - bbox[1]) / 8; // thin slice at mid-latitude

  try {
    var slicePoly = turf.polygon([[
      [bbox[0] - 0.001, midLat - sliceH],
      [bbox[2] + 0.001, midLat - sliceH],
      [bbox[2] + 0.001, midLat + sliceH],
      [bbox[0] - 0.001, midLat + sliceH],
      [bbox[0] - 0.001, midLat - sliceH],
    ]]);
    var inter = turf.intersect(netDev, slicePoly);
    if (inter) {
      // For MultiPolygon intersections use the largest piece
      var pieces = inter.geometry.type === 'MultiPolygon'
        ? inter.geometry.coordinates.map(function (c) { return turf.polygon(c); })
        : [inter];
      var largest = pieces.reduce(function (best, p) {
        var a = turf.area(p);
        return (!best || a > best.a) ? { p: p, a: a } : best;
      }, null);
      if (largest) {
        var ctr = turf.centroid(largest.p).geometry.coordinates;
        waypoints.push(ctr);
      } else {
        waypoints.push([midLng, midLat]);
      }
    } else {
      waypoints.push([midLng, midLat]);
    }
  } catch (e) {
    waypoints.push([midLng, midLat]);
  }

  waypoints.push(toPt.slice());
  return waypoints;
}

// ── Parcel-constrained walk toward target ─────────────────────────────────────
// Steps from fromPt toward toPt in stepFt increments, staying inside parcel.
// When a direct step exits the parcel, rotates ±15° up to 150° to find a valid
// next step (hugs boundary to navigate concave sections).
// Returns a dense array of [lon,lat] points guaranteed inside the parcel.
function walkInsideToTarget(fromPt, toPt, parcelFeature, stepFt) {
  var step = ((stepFt || 80) * M_PER_FT) / 111320;
  var pts = [fromPt.slice()];
  var pt = fromPt.slice();

  for (var iter = 0; iter < 600; iter++) {
    var dx = toPt[0] - pt[0], dy = toPt[1] - pt[1];
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist <= step * 0.6) { pts.push(toPt.slice()); break; }

    var ux = dx / dist, uy = dy / dist;

    // Direct step toward target
    var direct = [pt[0] + ux * step, pt[1] + uy * step];
    if (ptInParcel(direct, parcelFeature)) { pt = direct; pts.push(pt.slice()); continue; }

    // Rotate ±15° … ±150° to find a valid step (hug boundary)
    var found = false;
    for (var deg = 15; deg <= 150; deg += 15) {
      for (var sign = 1; sign >= -1; sign -= 2) {
        var r = deg * sign * Math.PI / 180;
        var ca = Math.cos(r), sa = Math.sin(r);
        var nx = ux * ca - uy * sa, ny = ux * sa + uy * ca;
        var cand = [pt[0] + nx * step, pt[1] + ny * step];
        if (ptInParcel(cand, parcelFeature)) {
          pt = cand; pts.push(pt.slice()); found = true; break;
        }
      }
      if (found) break;
    }
    if (!found) { pts.push(toPt.slice()); break; } // stuck — force terminus
  }
  return pts;
}

// ── Robust arm waypoints (T-spine) ────────────────────────────────────────────
// Uses multiple slice centroids along the actual arm direction instead of a
// single midpoint, so the smoothed curve stays inside irregular parcels.
function computeArmWaypointsRobust(netDev, fromPt, toPt, nInterp) {
  nInterp = nInterp || 4;
  var waypoints = [fromPt.slice()];
  if (!toPt) { waypoints.push(fromPt.slice()); return waypoints; }

  var bbox = turf.bbox(netDev);
  var dLat = toPt[1] - fromPt[1];
  var dLng = toPt[0] - fromPt[0];
  var nsArm = Math.abs(dLat) >= Math.abs(dLng); // true = arm runs primarily N/S

  for (var i = 1; i < nInterp; i++) {
    var t = i / nInterp;
    var midLat = fromPt[1] + t * dLat;
    var midLng = fromPt[0] + t * dLng;
    var sliceH = Math.abs(dLat) / (nInterp * 2.5) + 0.00005;
    var sliceW = Math.abs(dLng) / (nInterp * 2.5) + 0.00005;

    try {
      var slicePoly = nsArm
        ? turf.polygon([[
            [bbox[0]-0.001, midLat-sliceH], [bbox[2]+0.001, midLat-sliceH],
            [bbox[2]+0.001, midLat+sliceH], [bbox[0]-0.001, midLat+sliceH],
            [bbox[0]-0.001, midLat-sliceH],
          ]])
        : turf.polygon([[
            [midLng-sliceW, bbox[1]-0.001], [midLng+sliceW, bbox[1]-0.001],
            [midLng+sliceW, bbox[3]+0.001], [midLng-sliceW, bbox[3]+0.001],
            [midLng-sliceW, bbox[1]-0.001],
          ]]);

      var inter = turf.intersect(netDev, slicePoly);
      if (!inter) { waypoints.push([midLng, midLat]); continue; }

      var pieces = inter.geometry.type === 'MultiPolygon'
        ? inter.geometry.coordinates.map(function (c) { return turf.polygon(c); })
        : [inter];
      var largest = pieces.reduce(function (best, p) {
        var a = turf.area(p); return (!best || a > best.a) ? { p: p, a: a } : best;
      }, null);

      if (largest) {
        waypoints.push(turf.centroid(largest.p).geometry.coordinates);
      } else {
        waypoints.push([midLng, midLat]);
      }
    } catch (e) {
      waypoints.push([midLng, midLat]);
    }
  }

  waypoints.push(toPt.slice());
  return waypoints;
}

// ── Side-street generator ─────────────────────────────────────────────────────
// Adds perpendicular loop roads at nSide evenly-spaced junctions along armCoords.
// drift=0 for T-spine arms; original formula for straight-spine.
function addSideStreetsToRoad(roads, junctions, armCoords, nSide, parcelFeature, excl,
                               step30ft, tension, driftScale, addCuldesacs) {
  var totalLen = polylineLength(armCoords);
  var minLenDeg = (200 * M_PER_FT) / 111320;
  var pullback   = (40  * M_PER_FT) / 111320;

  for (var si = 1; si <= nSide; si++) {
    var jResult = pointAlongPolyline(armCoords, totalLen * si / (nSide + 1));
    var spPt    = [jResult.x, jResult.y];
    var bearing = jResult.bearing;
    junctions.push(spPt.slice());

    for (var side = 0; side < 2; side++) {
      var perpBear = bearing + (side === 0 ? Math.PI / 2 : -Math.PI / 2);
      var endPt    = walkToEdgeSafe(spPt, perpBear, parcelFeature, excl, step30ft);

      var streetLen = Math.sqrt((endPt[0] - spPt[0]) ** 2 + (endPt[1] - spPt[1]) ** 2);
      if (streetLen < minLenDeg) continue;

      var t        = streetLen > pullback ? (streetLen - pullback) / streetLen : 0.5;
      var streetEnd = lerp(spPt, endPt, t);

      var sidePts;
      if (driftScale > 0) {
        // Organic curve — capped at 40ft to prevent zig-zags on wide parcels
        var maxDrift = (40 * M_PER_FT) / 111320;
        var drift = Math.min(driftScale, maxDrift) * (si % 2 === 0 ? 1 : -1) * (side === 0 ? 1 : -1);
        var mid  = lerp(spPt, streetEnd, 0.5);
        var midC = [mid[0] + drift, mid[1] + drift * 0.3];
        sidePts  = smooth([spPt, midC, streetEnd], tension, 12);
      } else {
        // Zero drift — straight street, no zig-zag
        sidePts = smooth([spPt, streetEnd], tension, 12);
      }

      roads.push(turf.lineString(sidePts, { type: 'loop', rowWidth: 50 * M_PER_FT }));

      if (addCuldesacs) {
        var r    = (15 * M_PER_FT) / 111320;
        var bulb = Array.from({ length: 33 }, function (_, k) {
          var a = (k / 32) * 2 * Math.PI;
          return [streetEnd[0] + r * Math.cos(a), streetEnd[1] + r * Math.sin(a)];
        });
        roads.push(turf.lineString(bulb, { type: 'culdesac', rowWidth: 50 * M_PER_FT }));
      }
    }
  }
}

// ── Medial axis via cross-section centroids (straight-spine) ──────────────────
// forcedTerminus: forces final waypoint to second-access boundary point.
function computeMedialAxisWaypoints(netDev, entryPt, nSlices, forcedTerminus) {
  nSlices = nSlices || 5;
  if (!netDev) return [entryPt];

  var bbox = turf.bbox(netDev);
  var wDeg = bbox[2] - bbox[0], hDeg = bbox[3] - bbox[1];
  var cosLat = Math.cos(((bbox[1] + bbox[3]) / 2) * Math.PI / 180);
  var wM = wDeg * 111320 * cosLat, hM = hDeg * 111320;

  var relX = (entryPt[0] - bbox[0]) / (wDeg || 1);
  var relY = (entryPt[1] - bbox[1]) / (hDeg || 1);
  var dTop = 1 - relY, dBot = relY, dLeft = relX, dRight = 1 - relX;
  var nearSide = Math.min(dTop, dBot, dLeft, dRight);
  var spineNS = (nearSide === dTop || nearSide === dBot);
  if (hM > wM * 1.8) spineNS = true;
  if (wM > hM * 1.8) spineNS = false;

  var waypoints = [entryPt.slice()];

  for (var i = 1; i <= nSlices; i++) {
    var t = i / nSlices;
    try {
      var slicePoly;
      if (spineNS) {
        var lat = (nearSide === dTop) ? bbox[3] - t * hDeg : bbox[1] + t * hDeg;
        var sliceH = hDeg / (nSlices * 1.2);
        slicePoly = turf.polygon([[
          [bbox[0] - 0.001, lat - sliceH], [bbox[2] + 0.001, lat - sliceH],
          [bbox[2] + 0.001, lat + sliceH], [bbox[0] - 0.001, lat + sliceH],
          [bbox[0] - 0.001, lat - sliceH],
        ]]);
      } else {
        var lng = (nearSide === dLeft) ? bbox[0] + t * wDeg : bbox[2] - t * wDeg;
        var sliceW = wDeg / (nSlices * 1.2);
        slicePoly = turf.polygon([[
          [lng - sliceW, bbox[1] - 0.001], [lng + sliceW, bbox[1] - 0.001],
          [lng + sliceW, bbox[3] + 0.001], [lng - sliceW, bbox[3] + 0.001],
          [lng - sliceW, bbox[1] - 0.001],
        ]]);
      }

      var inter = turf.intersect(netDev, slicePoly);
      if (!inter) continue;

      var pieces = inter.geometry.type === 'MultiPolygon'
        ? inter.geometry.coordinates.map(function (c) { return turf.polygon(c); })
        : [inter];
      var largest = pieces.reduce(function (best, p) {
        var a = turf.area(p); return (!best || a > best.a) ? { p: p, a: a } : best;
      }, null);

      if (largest) {
        var ctr = turf.centroid(largest.p).geometry.coordinates;
        if (ptInParcel(ctr, netDev)) waypoints.push(ctr);
      }
    } catch (e) {}
  }

  if (waypoints.length < 2) {
    var far = (entryPt[1] > (bbox[1] + bbox[3]) / 2)
      ? [(bbox[0] + bbox[2]) / 2, bbox[1] + (bbox[3] - bbox[1]) * 0.1]
      : [(bbox[0] + bbox[2]) / 2, bbox[1] + (bbox[3] - bbox[1]) * 0.9];
    waypoints.push(far);
  }

  if (forcedTerminus) {
    var thresh = (150 * M_PER_FT) / 111320;
    var last = waypoints[waypoints.length - 1];
    var dLast = Math.sqrt(
      (last[0] - forcedTerminus[0]) ** 2 + (last[1] - forcedTerminus[1]) ** 2
    );
    if (dLast < thresh) {
      waypoints[waypoints.length - 1] = forcedTerminus.slice();
    } else {
      waypoints.push(forcedTerminus.slice());
    }
  }

  return waypoints;
}

// ── Polyline parameterization ─────────────────────────────────────────────────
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
        x: coords[i][0] + t * dx, y: coords[i][1] + t * dy,
        bearing: Math.atan2(dy, dx),
      };
    }
    cum += segLen;
  }
  var last = coords[coords.length - 1], prev = coords[coords.length - 2] || coords[0];
  return { x: last[0], y: last[1], bearing: Math.atan2(last[1] - prev[1], last[0] - prev[0]) };
}

// ── Connectivity validation (BFS prune) ──────────────────────────────────────
function pruneDisconnected(roads, snapDeg) {
  if (roads.length <= 1) return roads;

  var endpoints = [];
  roads.forEach(function (road, ri) {
    var c = road.geometry.coordinates;
    if (!c || !c.length) return;
    endpoints.push({ ri: ri, coord: c[0] });
    endpoints.push({ ri: ri, coord: c[c.length - 1] });
  });

  var adj = roads.map(function () { return []; });
  for (var a = 0; a < endpoints.length; a++) {
    for (var b = a + 1; b < endpoints.length; b++) {
      if (endpoints[a].ri === endpoints[b].ri) continue;
      var ca = endpoints[a].coord, cb = endpoints[b].coord;
      var d = Math.sqrt((ca[0] - cb[0]) ** 2 + (ca[1] - cb[1]) ** 2);
      if (d < snapDeg) {
        adj[endpoints[a].ri].push(endpoints[b].ri);
        adj[endpoints[b].ri].push(endpoints[a].ri);
      }
    }
  }

  var visited = {}; visited[0] = true;
  var queue = [0];
  while (queue.length) {
    var curr = queue.shift();
    adj[curr].forEach(function (next) {
      if (!visited[next]) { visited[next] = true; queue.push(next); }
    });
  }

  return roads.filter(function (r, i) {
    // required=true roads (e.g. STUB_EXTENSION connectors) are never pruned
    return visited[i] || (r.properties && r.properties.required);
  });
}

// ── Road boundary setback enforcement ─────────────────────────────────────────
// Bug 2: push any road node within setbackFt of the parcel boundary 25ft inward,
// EXCEPT nodes listed in entryPts (designated entry/exit points).
function enforceRoadSetback(roads, parcelFeature, entryPts, setbackFt) {
  setbackFt = setbackFt || 25;
  var setbackDeg = (setbackFt * M_PER_FT) / 111320;
  var ring = parcelFeature.geometry.coordinates[0];
  var parcelBoundary = turf.lineString(ring);

  // Build an exempt set from entry point coordinates (round to ~10cm)
  var entrySet = {};
  (entryPts || []).filter(Boolean).forEach(function(p) {
    var key = Math.round(p[0] * 1e5) + ',' + Math.round(p[1] * 1e5);
    entrySet[key] = true;
  });

  roads.forEach(function(road) {
    if (!road.geometry || !road.geometry.coordinates) return;
    var coords = road.geometry.coordinates;
    for (var i = 0; i < coords.length; i++) {
      var pt = coords[i];
      var ptKey = Math.round(pt[0] * 1e5) + ',' + Math.round(pt[1] * 1e5);
      if (entrySet[ptKey]) continue; // exempt entry points
      try {
        var snap = turf.nearestPointOnLine(parcelBoundary, turf.point(pt));
        var distFt = (snap.properties.dist * 1000) / M_PER_FT;
        if (distFt < setbackFt && distFt > 0.05) {
          var bPt = snap.geometry.coordinates;
          var dx = pt[0] - bPt[0], dy = pt[1] - bPt[1];
          var len = Math.sqrt(dx * dx + dy * dy);
          if (len < 1e-10) {
            // Node is exactly ON the boundary — push toward parcel centroid
            var ctr = turf.centroid(parcelFeature).geometry.coordinates;
            dx = ctr[0] - bPt[0]; dy = ctr[1] - bPt[1];
            len = Math.sqrt(dx * dx + dy * dy) || 1;
          }
          coords[i] = [
            bPt[0] + (dx / len) * setbackDeg,
            bPt[1] + (dy / len) * setbackDeg,
          ];
        }
      } catch (e) {}
    }
  });
}

// ── Block depth computation ───────────────────────────────────────────────────
export function computeBlockDepth(roadPt, roadBearing, parcel, excl, refLat) {
  var stepDeg = (20 * M_PER_FT) / 111320;
  var maxSteps = 200, maxDepth = 0;
  for (var s = 0; s < 2; s++) {
    var perp = roadBearing + (s === 0 ? Math.PI / 2 : -Math.PI / 2);
    var pt = roadPt.slice(), depth = 0;
    for (var j = 0; j < maxSteps; j++) {
      var next = [pt[0] + Math.cos(perp) * stepDeg, pt[1] + Math.sin(perp) * stepDeg];
      if (!ptInParcel(next, parcel)) break;
      if (excl && ptInExclusion(next, excl)) break;
      pt = next; depth += 20;
    }
    if (depth > maxDepth) maxDepth = depth;
  }
  return maxDepth;
}

// ── Topology decision tree ────────────────────────────────────────────────────
// Evaluates (in order): road count/category → aspect ratio → constraint position.
// Returns a topology string that drives all subsequent road-generation branching.
//
// Topology values:
//   'spine-culdesac'          — single spine + terminal cul-de-sac (one access road)
//   'through-spine'           — spine connects two roads on opposite ends
//   'y-t-shape'               — T or Y branch, entry at highest-classification road
//   'arterial-buffer-culdesac'— arterial-only frontage; entry must come from another side
//   'spine-fingers'           — spine with short perpendicular finger branches (2:1–3:1 AR)
//   'loop'                    — loop street viable (< 2:1 AR, two access roads)
//
// Aspect ratio is computed from the NET DEVELOPABLE polygon (excl already removed),
// so a heavily-constrained parcel won't be misclassified as wide when its usable
// corridor is narrow.
//
// Constraint position:
//   'none'       — no exclusion zones
//   'edge'       — constraint centroid within 30% of a netDev edge → spine offsets away
//   'center'     — constraint near centre but not bisecting
//   'bisecting'  — constraint area > 15% of netDev area → spine bridges, SCM at centroid
//   'terminus'   — constraint at north or south end → RCA there, develop clean end
export function selectTopology(adjacentRoads, netDev, excl) {
  var roads_     = adjacentRoads || [];
  var collectors = roads_.filter(function (r) { return r.accessCategory === 'COLLECTOR'; });
  var locals     = roads_.filter(function (r) { return r.accessCategory === 'LOCAL'; });
  var arterials  = roads_.filter(function (r) { return r.accessCategory === 'ARTERIAL'; });
  var usable     = collectors.concat(locals);

  // ── Step 1: Road count / category ────────────────────────────────────────
  var topology;
  if (usable.length === 0 && arterials.length > 0) {
    // Only arterial frontage — buffer that side, find entry elsewhere
    topology = 'arterial-buffer-culdesac';
  } else if (usable.length <= 1) {
    // One collector or local → spine + cul-de-sac
    topology = 'spine-culdesac';
  } else {
    // Two+ usable roads: check if they're on opposite ends
    var edges = usable.map(function (r) { return r.edge; });
    var oppositeNS = edges.indexOf('north') !== -1 && edges.indexOf('south') !== -1;
    var oppositeEW = edges.indexOf('east')  !== -1 && edges.indexOf('west')  !== -1;
    if (oppositeNS || oppositeEW) {
      topology = 'through-spine';
    } else {
      // Same side or angled → Y/T, entry at highest classification
      topology = 'y-t-shape';
    }
  }

  // ── Step 2: Aspect ratio of net developable polygon ──────────────────────
  var ndBbox = turf.bbox(netDev);
  var ndW    = (ndBbox[2] - ndBbox[0]) * 111320; // approx metres
  var ndH    = (ndBbox[3] - ndBbox[1]) * 111320;
  var longAxis   = Math.max(ndW, ndH);
  var shortAxis  = Math.min(ndW, ndH);
  var aspectRatio = shortAxis > 10 ? longAxis / shortAxis : 3; // guard div-by-zero

  if (aspectRatio >= 3) {
    // Very elongated → single spine only, no loops or fingers
    if (topology === 'through-spine') topology = 'spine-culdesac';
    if (topology === 'y-t-shape')     topology = 'spine-culdesac';
    // spine-culdesac stays as-is
  } else if (aspectRatio >= 2) {
    // Moderately elongated → fingers viable for spine-culdesac
    if (topology === 'spine-culdesac') topology = 'spine-fingers';
  } else {
    // Square-ish → loop viable when two through-roads exist
    if (topology === 'through-spine') topology = 'loop';
  }

  // ── Step 3: Constraint position ──────────────────────────────────────────
  var constraintPos = 'none';
  if (excl) {
    try {
      var exclCen   = turf.centroid(excl).geometry.coordinates;
      var exclArea  = turf.area(excl);
      var ndArea    = turf.area(netDev);
      var relX      = (exclCen[0] - ndBbox[0]) / ((ndBbox[2] - ndBbox[0]) || 1);
      var relY      = (exclCen[1] - ndBbox[1]) / ((ndBbox[3] - ndBbox[1]) || 1);

      if (exclArea > ndArea * 0.15) {
        // Large relative to netDev → bisects parcel
        constraintPos = 'bisecting';
      } else {
        // Check if centroid is at a terminus (top/bottom 20%)
        if (relY > 0.8 || relY < 0.2) {
          constraintPos = 'terminus';
        } else {
          var dEdge = Math.min(relX, 1 - relX, relY, 1 - relY);
          constraintPos = dEdge < 0.3 ? 'edge' : 'center';
        }
      }
    } catch (e) { constraintPos = 'center'; }
  }

  var result = {
    topology:         topology,
    aspectRatio:      Math.round(aspectRatio * 10) / 10,
    constraintPos:    constraintPos,
    usableRoadCount:  usable.length,
  };
  console.log('[selectTopology] topology=' + topology +
    ' AR=' + result.aspectRatio +
    ' constraint=' + constraintPos +
    ' usableRoads=' + usable.length);
  return result;
}

// ── Road network generator ────────────────────────────────────────────────────
// adjacentRoads: output of roadContext.fetchRoadContext().adjacentRoads
//   When provided, entry point + topology are data-driven.
//   When absent/empty, falls back to geometry heuristics.
// hydroData: GeoJSON FeatureCollection from /api/nhd/features.
//   Stream buffer exclusions are merged into excl so the spine walks around them.
export function generateRoadNetwork(parcelFeature, options, elevAnalysis, adjacentRoads, hydroData) {
  options = options || {};
  var loopCount    = options.loopCount !== undefined ? options.loopCount : 2;
  var addCulDeSacs = options.addCulDeSacs !== false;
  var tension      = options.tension || 0.35;
  var perimBufFt   = options.perimBufFt || 50;

  var bbox    = turf.bbox(parcelFeature);
  var bw      = bbox[2] - bbox[0] || 1;
  var bh      = bbox[3] - bbox[1] || 1;
  var step30ft = (30 * M_PER_FT) / 111320;
  var excl    = (elevAnalysis && elevAnalysis.exclusionPolygon) || null;

  // Merge NHD stream buffers into exclusion zones for spine routing.
  // Perennial = 100ft, Intermittent = 50ft, Wetland = 25ft.
  if (hydroData && hydroData.features && hydroData.features.length > 0) {
    var streamExcls = [];
    hydroData.features.forEach(function (f) {
      var layer = f.properties && f.properties._layer;
      var sType = (f.properties && f.properties._streamType) || 'perennial';
      var bufFt = layer === 'stream'
        ? (sType === 'perennial' ? 100 : sType === 'intermittent' ? 50 : 25)
        : layer === 'wetland' ? 25 : 0;
      if (!bufFt) return;
      try {
        var buffered = turf.buffer(f, bufFt * M_PER_FT, { units: 'meters' });
        var clipped  = turf.intersect(buffered, parcelFeature);
        if (clipped) streamExcls.push(clipped);
      } catch (e) {}
    });
    if (streamExcls.length > 0) {
      var streamUnion = streamExcls.reduce(function (acc, f) {
        try { return turf.union(acc, f); } catch (e) { return acc; }
      });
      excl = excl
        ? (function () { try { return turf.union(excl, streamUnion); } catch (e) { return excl; } })()
        : streamUnion;
      console.log('[roadNetwork] stream exclusion zones merged:', streamExcls.length, 'buffers');
    }
  }

  var roads   = [], junctions = [];

  // 1. Net developable polygon (perimeter setback + all exclusions including streams)
  //    Used for: lot placement boundary, feel scoring
  var netDev = computeNetDev(parcelFeature, excl, perimBufFt);

  // 1b. Routing polygon (perimeter setback ONLY — no stream subtraction)
  //    Roads bridge/culvert streams — they should not be deflected by stream buffers.
  //    The spine centroid tracking must use the full developable corridor width,
  //    not a polygon with holes where streams cross, which would cause lateral jumps.
  var routingPoly = (function () {
    try {
      var inner = turf.buffer(parcelFeature, -perimBufFt * M_PER_FT, { units: 'meters' });
      return (inner && turf.area(inner) > 500) ? inner : parcelFeature;
    } catch (e) { return parcelFeature; }
  })();

  // 2. Entry point + topology from OSM road context (preferred) or geometry heuristic (fallback)
  var entryPoint, isLateralEntry, contextSecondary, arterialEdges;

  var roads_ = adjacentRoads || [];
  var entryable  = roads_.filter(function(r) { return r.accessCategory === 'COLLECTOR' || r.accessCategory === 'LOCAL'; });
  var stubs      = roads_.filter(function(r) { return r.accessCategory === 'STUB' || r.accessCategory === 'STUB_EXTENSION'; });
  var arterials_ = roads_.filter(function(r) { return r.accessCategory === 'ARTERIAL'; });

  if (entryable.length > 0 || stubs.length > 0) {
    // DATA-DRIVEN: use OSM road context
    var primary   = entryable[0] || stubs[0];
    var secondary = entryable.find(function(r) { return r !== primary; }) || stubs.find(function(r) { return r !== primary; }) || null;

    arterialEdges = arterials_.map(function(r) { return r.edge; });

    // ── Optimal entry point selection ─────────────────────────────────────────
    // When a collector road runs along the full parcel edge (e.g. Kelly Rd on
    // west), its geometrically closest boundary point is often at a corner, which
    // leaves almost no room for the north arm. Choose the entry point that
    // MAXIMISES the minimum arm length, considering all same-edge candidates.
    //
    // Decision: for each candidate entry point on the primary edge, estimate:
    //   • north arm space  = distance from proposed junction to north boundary
    //   • south arm space  = distance from proposed junction to south boundary
    //   Score = min(north, south) — we want balanced arms.
    // Pick the candidate with the highest score. Generalises to any parcel.
    var northTarget = scoreBoundaryEntry(parcelFeature, 'north');
    var southTarget = scoreBoundaryEntry(parcelFeature, 'south');
    var sameEdgeCandidates = roads_.filter(function(r) {
      return r.boundaryPt &&
        (r.accessCategory === 'COLLECTOR' || r.accessCategory === 'LOCAL' || r.accessCategory === 'STUB') &&
        r.edge === primary.edge;
    });
    if (sameEdgeCandidates.length < 1) sameEdgeCandidates = [primary];

    var bestCandidate = sameEdgeCandidates.reduce(function (best, r) {
      var proposedJunction = computeInternalJunction(r.boundaryPt, parcelFeature, 250);
      function armDistFt(target) {
        if (!target) return 0;
        var dx = proposedJunction[0] - target[0], dy = proposedJunction[1] - target[1];
        return Math.sqrt(dx * dx + dy * dy) * 111320 / M_PER_FT;
      }
      var score = Math.min(armDistFt(northTarget), armDistFt(southTarget));
      return (!best || score > best.score) ? { r: r, score: score } : best;
    }, null);

    // For mid-boundary collectors: use the centroid-projection entry point instead
    // of the geometrically closest boundary point (which may be at a corner).
    entryPoint       = (bestCandidate.r.isMidBoundaryCollector && bestCandidate.r.midBoundaryEntryPt)
                         ? bestCandidate.r.midBoundaryEntryPt
                         : bestCandidate.r.boundaryPt;
    contextSecondary = secondary ? secondary.boundaryPt : null;
    console.log('[roadNetwork] optimal entry: ' + (bestCandidate.r.name || bestCandidate.r.edge) +
      (bestCandidate.r.isMidBoundaryCollector ? ' [mid-boundary]' : '') +
      ' score=' + Math.round(bestCandidate.score) + 'ft min-arm');

    // Resolve 'corner' to the dominant lateral or longitudinal edge.
    // detectEdge returns 'corner' when the boundary point sits near two edges
    // (e.g. Kelly Rd's closest parcel point is at the NW notch — equidistant
    // from north and west bbox lines).  Use the entry point's relative X
    // position to break the tie: left half → 'west', right half → 'east'.
    var resolvedEdge = primary.edge;
    if (resolvedEdge === 'corner') {
      var entryRelX_ = (entryPoint[0] - bbox[0]) / bw;
      var entryRelY_ = (entryPoint[1] - bbox[1]) / bh;
      // Pick the axis the entry sits closer to the extreme on
      var distLateral     = Math.min(entryRelX_, 1 - entryRelX_);
      var distLongitudinal = Math.min(entryRelY_, 1 - entryRelY_);
      if (distLateral <= distLongitudinal) {
        resolvedEdge = entryRelX_ < 0.5 ? 'west' : 'east';
      } else {
        resolvedEdge = entryRelY_ < 0.5 ? 'south' : 'north';
      }
      console.log('[roadNetwork] corner → resolved to ' + resolvedEdge);
    }

    // ── Topology decision tree ─────────────────────────────────────────────
    // selectTopology() evaluates road count → aspect ratio → constraint position
    // and returns the canonical topology string.  isLateralEntry is derived from
    // it, ensuring the same decision logic applies to every parcel.
    var topoResult = selectTopology(adjacentRoads, netDev, excl);

    // Map topology + entry edge → isLateralEntry.
    // 'spine-culdesac' or 'spine-fingers' with a lateral entry = T-spine.
    // 'through-spine' or 'loop' = longitudinal, not lateral.
    // 'y-t-shape' = lateral when the primary entry is on east/west.
    // 'arterial-buffer-culdesac' = find a non-arterial entry edge (handled below).
    var lateralTopologies = { 'spine-culdesac': true, 'spine-fingers': true, 'y-t-shape': true };
    isLateralEntry = (resolvedEdge === 'west' || resolvedEdge === 'east') &&
                     !!lateralTopologies[topoResult.topology];

    // For through-spine and loop: override to longitudinal even if entry edge happens to be lateral
    if (topoResult.topology === 'through-spine' || topoResult.topology === 'loop') {
      isLateralEntry = false;
    }

    console.log('[roadNetwork] OSM-driven: primary=' + primary.name +
      ' (' + primary.accessCategory + '/' + primary.edge + ')' +
      (secondary ? ' secondary=' + secondary.name : '') +
      (arterialEdges.length ? ' arterial edges=' + arterialEdges.join(',') : '') +
      ' → topology=' + topoResult.topology + ' isLateral=' + isLateralEntry);
  } else {
    // HEURISTIC FALLBACK: longest boundary segment
    entryPoint     = scoreEntryPoint(parcelFeature, elevAnalysis);
    var entryRelX_ = (entryPoint[0] - bbox[0]) / bw;
    // Still run topology decision tree with empty road list + geometry-derived aspect ratio
    var topoResult = selectTopology([], netDev, excl);
    isLateralEntry = (entryRelX_ < 0.25 || entryRelX_ > 0.75) &&
                     topoResult.topology !== 'through-spine' &&
                     topoResult.topology !== 'loop';
    contextSecondary = null;
    arterialEdges    = [];
    console.log('[roadNetwork] Heuristic fallback: topology=' + topoResult.topology +
      ' isLateral=' + isLateralEntry);
  }

  // 3. Helper: get terminus for an arm.
  //    For ARTERIAL edges: arm ends in cul-de-sac at netDev boundary (no through connection).
  //    For all other edges: use the actual geometric boundary as terminus.
  //    OSM-matched secondary roads (e.g. Fahey Dr on the south arm) become intermediate
  //    T-junction connectors added after the arm is built — NOT the terminus.
  function armTerminus(targetEdge) {
    // ARTERIAL → no through connection, cul-de-sac at netDev boundary
    if (arterialEdges.indexOf(targetEdge) !== -1) {
      return snapToNetDevBoundary(scoreBoundaryEntry(parcelFeature, targetEdge), netDev)
          || scoreBoundaryEntry(parcelFeature, targetEdge);
    }
    // Always use the actual geometric boundary extent as terminus.
    // Any adjacent road on this edge becomes an intermediate T-junction (built separately).
    return scoreBoundaryEntry(parcelFeature, targetEdge);
  }

  var spinePts, secondaryEntry;

  if (isLateralEntry) {
    // ── T-SPINE (lateral entry — e.g. Kelly Rd on west boundary) ─────────────
    // Structure:
    //   Primary road stub → junction (250ft inward)
    //   junction → [north arm] → north boundary
    //     if north is ARTERIAL: arm ends in cul-de-sac (no through connection)
    //   junction → [south arm] → south boundary
    //     if south is STUB/LOCAL: arm connects through to road
    // Side streets are straight (drift=0) to eliminate zig-zag connectors.

    // Junction: 250ft inward from entry toward parcel centroid
    var junctionPt = computeInternalJunction(entryPoint, parcelFeature, 250);

    // Determine north and south arm termini using OSM data
    var northRaw = armTerminus('north');
    // For the south arm: target a point DIRECTLY SOUTH of the junction (same longitude).
    // Using the south boundary's midpoint as target would pull the arm diagonally
    // toward that midpoint (dLng ≠ 0), making the spine look like it hugs the diagonal
    // boundary. A pure-south march keeps dLng ≈ 0 so the centroid adjustment produces
    // only a gentle curve, not a diagonal drive.
    var southRaw = (function () {
      var geomSouth = armTerminus('south');
      // Use the south boundary's latitude but the junction's longitude
      return [junctionPt[0], geomSouth[1]];
    })();
    // Verify that directly-south terminus is inside the parcel; fall back to geom south if not
    if (!ptInParcel(southRaw, parcelFeature)) {
      southRaw = armTerminus('south');
    }
    // secondaryEntry for canvas marker = the south road (Fahey Dr) if it's a real road
    secondaryEntry = contextSecondary || southRaw;

    // ── Medial-axis march ─────────────────────────────────────────────────────
    // Build an arm by marching step-by-step in the arm direction (N or S / E or W)
    // and at each step adjusting the lateral coordinate to the cross-section
    // centroid of the net-developable polygon.
    //
    // This mirrors what engineers do when they sketch a spine: advance along the
    // parcel's long axis and stay centered between both boundary sides.
    //
    // Why this doesn't zigzag:
    //   • We always advance in ONE direction (lat decreasing/increasing per step).
    //   • Lateral position tracks a slowly-changing centroid — smooth because
    //     the parcel cross-section shape changes gradually.
    //   • No rotation, no target-chasing, no Catmull-Rom overshoot.
    function buildArmPts(fromPt, toRaw) {
      var toSnapped = (netDev && snapToNetDevBoundary(toRaw, netDev)) || toRaw;
      var dLat = toSnapped[1] - fromPt[1];
      var dLng = toSnapped[0] - fromPt[0];
      var nsArm = Math.abs(dLat) >= Math.abs(dLng);
      var stepDeg = (80 * M_PER_FT) / 111320;  // 80ft steps
      var totalDeg = Math.sqrt(dLat * dLat + dLng * dLng);
      var nSteps = Math.max(2, Math.ceil(totalDeg / stepDeg));
      var sliceH = (Math.abs(dLat) / nSteps) * 2.0 + 0.00008; // wider slice = more robust intersection
      var sliceW = (Math.abs(dLng) / nSteps) * 2.0 + 0.00008;

      // ── Pass 1: collect raw centroid lateral positions ────────────────────
      // We do this separately so we can smooth them before building the path.
      var rawLaterals = [];
      for (var si = 0; si <= nSteps; si++) {
        var tRaw = si / nSteps;
        var aLat = fromPt[1] + tRaw * dLat;
        var aLng = fromPt[0] + tRaw * dLng;
        var lateral = nsArm ? aLng : aLat; // default = straight-line lateral
        try {
          var slicePoly = nsArm
            ? turf.polygon([[
                [bbox[0]-0.002, aLat - sliceH], [bbox[2]+0.002, aLat - sliceH],
                [bbox[2]+0.002, aLat + sliceH], [bbox[0]-0.002, aLat + sliceH],
                [bbox[0]-0.002, aLat - sliceH]
              ]])
            : turf.polygon([[
                [aLng - sliceW, bbox[1]-0.002], [aLng + sliceW, bbox[1]-0.002],
                [aLng + sliceW, bbox[3]+0.002], [aLng - sliceW, bbox[3]+0.002],
                [aLng - sliceW, bbox[1]-0.002]
              ]]);
          // Use routingPoly (perimeter setback only, no stream holes) so the
          // centroid stays smooth even where a stream bisects the parcel.
          var inter = turf.intersect(routingPoly, slicePoly);
          if (inter) {
            var pieces = inter.geometry.type === 'MultiPolygon'
              ? inter.geometry.coordinates.map(function (c) { return turf.polygon(c); })
              : [inter];
            var largest = pieces.reduce(function (best, p) {
              var a = turf.area(p); return (!best || a > best.a) ? { p: p, a: a } : best;
            }, null);
            if (largest) {
              var cen = turf.centroid(largest.p).geometry.coordinates;
              lateral = nsArm ? cen[0] : cen[1];
            }
          }
        } catch (e) { /* keep straight-line lateral */ }
        rawLaterals.push(lateral);
      }

      // ── Pass 2: smooth laterals with a moving average (window = 5) ───────
      // This turns sharp centroid jumps (caused by parcel notches) into
      // gradual curves — exactly how a civil engineer would draw a spine by hand.
      var smoothLaterals = rawLaterals.map(function (lat, i) {
        var w = 2; // half-window
        var sum = 0, count = 0;
        for (var k = Math.max(0, i - w); k <= Math.min(rawLaterals.length - 1, i + w); k++) {
          sum += rawLaterals[k]; count++;
        }
        return sum / count;
      });

      // ── Pass 3: march forward applying smoothed laterals ─────────────────
      var pts = [fromPt.slice()];
      var pt = fromPt.slice();

      for (var mi = 1; mi <= nSteps; mi++) {
        var tStep = mi / nSteps;
        var advLat = fromPt[1] + tStep * dLat;
        var advLng = fromPt[0] + tStep * dLng;
        // For N/S arm: lateral = longitude → smoothLaterals[mi] is the longitude
        // For E/W arm: lateral = latitude  → smoothLaterals[mi] is the latitude
        var candidate = nsArm
          ? [smoothLaterals[mi], advLat]
          : [advLng, smoothLaterals[mi]];

        // Roads bridge/culvert streams — no pushback from stream exclusions here.
        // Exclusion pushback is for LOT placement only (handled in lotLayout.js).
        // Only stop if we've left the raw parcel polygon entirely.
        if (!ptInParcel(candidate, parcelFeature)) break;
        pts.push(candidate.slice());
        pt = candidate;

        var dtEnd = Math.sqrt(
          Math.pow(toSnapped[0] - pt[0], 2) + Math.pow(toSnapped[1] - pt[1], 2)
        );
        if (dtEnd < stepDeg * 0.6) { pts.push(toSnapped.slice()); break; }
      }

      // Ensure terminus is appended
      var lastPt = pts[pts.length - 1];
      var dEnd = Math.sqrt(
        Math.pow(toSnapped[0] - lastPt[0], 2) + Math.pow(toSnapped[1] - lastPt[1], 2)
      );
      if (dEnd > stepDeg * 0.3 && ptInParcel(toSnapped, parcelFeature)) {
        pts.push(toSnapped.slice());
      }

      return pts.length >= 2 ? pts : [fromPt, toSnapped];
    }

    // North arm: junction → north boundary
    var northArmPts = buildArmPts(junctionPt, northRaw);
    // South arm: junction → south boundary (full parcel extent, more waypoints for long arms)
    var southArmPts = buildArmPts(junctionPt, southRaw);

    // ── North arm length decision ─────────────────────────────────────────────
    // Measure north arm length in feet.
    var northArmLenFt = (function () {
      var total = 0;
      for (var i = 1; i < northArmPts.length; i++) {
        var _dx = northArmPts[i][0] - northArmPts[i-1][0];
        var _dy = northArmPts[i][1] - northArmPts[i-1][1];
        total += Math.sqrt(_dx*_dx + _dy*_dy) * 111320 / M_PER_FT;
      }
      return total;
    })();

    // ── Bug 3: truncate north arm at 80ft-width terminus ─────────────────────
    // Walk from the tip back toward the junction to find the last point where
    // the netDev cross-section is still ≥ 80ft wide. Place the cul-de-sac there
    // instead of at the parcel boundary.
    var minWidthDeg80 = (80 * M_PER_FT) / 111320;
    var northTermIdx = northArmPts.length - 1; // default: full arm
    for (var nbi = northArmPts.length - 1; nbi >= 0; nbi--) {
      var nCandPt  = northArmPts[nbi];
      var nPtLat   = nCandPt[1];
      var nSliceH2 = (8 * M_PER_FT) / 111320;
      try {
        var nSlicePoly = turf.polygon([[
          [bbox[0]-0.002, nPtLat-nSliceH2], [bbox[2]+0.002, nPtLat-nSliceH2],
          [bbox[2]+0.002, nPtLat+nSliceH2], [bbox[0]-0.002, nPtLat+nSliceH2],
          [bbox[0]-0.002, nPtLat-nSliceH2]
        ]]);
        var nInterPoly = turf.intersect(netDev, nSlicePoly);
        if (nInterPoly) {
          var nBboxP = turf.bbox(nInterPoly);
          if ((nBboxP[2] - nBboxP[0]) >= minWidthDeg80) {
            northTermIdx = nbi; // last point still ≥ 80ft wide
            break;
          }
        }
      } catch (e) {}
    }
    if (northTermIdx < northArmPts.length - 1) {
      northArmPts = northArmPts.slice(0, northTermIdx + 1);
      // Recompute arm length after truncation
      northArmLenFt = (function () {
        var total = 0;
        for (var i2 = 1; i2 < northArmPts.length; i2++) {
          var _dx = northArmPts[i2][0] - northArmPts[i2-1][0];
          var _dy = northArmPts[i2][1] - northArmPts[i2-1][1];
          total += Math.sqrt(_dx*_dx + _dy*_dy) * 111320 / M_PER_FT;
        }
        return total;
      })();
    }

    // Decision: if the north arm is shorter than 300ft there isn't enough room
    // for a useful arm + cul-de-sac. Place the cul-de-sac at the junction itself
    // (turning apron at the entry approach — matches McAdams when entry is near
    // the north boundary). The entry stub becomes the sole approach to it.
    var northArmShort = northArmLenFt < 300;

    // Full spine for decision-capture = north (reversed) + south, junction deduplicated
    spinePts = northArmPts.slice().reverse().concat(southArmPts.slice(1));

    // Road segments — skip north arm if it's too short
    if (!northArmShort && northArmPts.length >= 2) {
      roads.push(turf.lineString(northArmPts,
        { type: 'spine', rowWidth: 50 * M_PER_FT, arm: 'north' }));
    }
    if (southArmPts.length >= 2) {
      roads.push(turf.lineString(southArmPts,
        { type: 'spine', rowWidth: 50 * M_PER_FT, arm: 'south' }));
    }

    // ── South transverse arm (E/W single arm + cul-de-sac) ───────────────────
    // At the south terminus the spine pivots 90° into a single E/W arm.
    // Direction chosen by which side has more net-developable width from the
    // spine terminus, matching the McAdams sketch's southern TH cluster layout.
    //
    // Attachment point: walk back from the tip toward the junction to find the
    // first point where the parcel cross-section width ≥ 300ft (enough for TH
    // buildings on both sides). Using the absolute tip in a triangular parcel
    // leaves only 50-100ft of width — no room for TH.
    var southTip = (function () {
      var minWidthDeg = (300 * M_PER_FT) / 111320;
      for (var bi = southArmPts.length - 1; bi >= 0; bi--) {
        var candidateTip = southArmPts[bi];
        var tipLat_ = candidateTip[1];
        var sliceH_ = (8 * M_PER_FT) / 111320;
        try {
          var sSlice_ = turf.polygon([[
            [bbox[0]-0.002, tipLat_-sliceH_], [bbox[2]+0.002, tipLat_-sliceH_],
            [bbox[2]+0.002, tipLat_+sliceH_], [bbox[0]-0.002, tipLat_+sliceH_],
            [bbox[0]-0.002, tipLat_-sliceH_]
          ]]);
          var sInter_ = turf.intersect(netDev, sSlice_);
          if (sInter_) {
            var sBbox_ = turf.bbox(sInter_);
            if ((sBbox_[2] - sBbox_[0]) >= minWidthDeg) return candidateTip;
          }
        } catch (e) {}
      }
      return southArmPts[southArmPts.length - 1]; // fallback: absolute tip
    })();
    var southTransArm  = [];
    var southCulTip    = null;
    (function () {
      var tipLat  = southTip[1];
      // Thin horizontal slice at the south terminus latitude
      var sliceH2 = (6 * M_PER_FT) / 111320;
      var sSlice  = turf.polygon([[
        [bbox[0] - 0.002, tipLat - sliceH2], [bbox[2] + 0.002, tipLat - sliceH2],
        [bbox[2] + 0.002, tipLat + sliceH2], [bbox[0] - 0.002, tipLat + sliceH2],
        [bbox[0] - 0.002, tipLat - sliceH2]
      ]]);
      var eastExt = bbox[2], westExt = bbox[0];
      try {
        var sInter = turf.intersect(netDev, sSlice);
        if (sInter) {
          var sPieces = sInter.geometry.type === 'MultiPolygon'
            ? sInter.geometry.coordinates.map(function (c) { return turf.polygon(c); })
            : [sInter];
          var sLargest = sPieces.reduce(function (best, p) {
            var a = turf.area(p); return (!best || a > best.a) ? { p: p, a: a } : best;
          }, null);
          if (sLargest) {
            var sBbox = turf.bbox(sLargest.p);
            eastExt = sBbox[2]; westExt = sBbox[0];
          }
        }
      } catch (e) { /* use bbox fallback */ }

      var distE = (eastExt - southTip[0]) * 111320 / M_PER_FT;
      var distW = (southTip[0] - westExt) * 111320 / M_PER_FT;
      var goEast = distE >= distW;
      var setbackDeg = (40 * M_PER_FT) / 111320;
      // Raw endpoint = boundary minus 40ft setback
      var rawEndLng = goEast ? eastExt - setbackDeg : westExt + setbackDeg;
      // Cap the arm at 500ft
      var maxDeg   = (500 * M_PER_FT) / 111320;
      var actualLng = goEast
        ? Math.min(rawEndLng, southTip[0] + maxDeg)
        : Math.max(rawEndLng, southTip[0] - maxDeg);
      var armEnd = [actualLng, southTip[1]];

      // Only build if the arm is at least 150ft (otherwise no room for TH)
      var armFt = Math.abs(armEnd[0] - southTip[0]) * 111320 / M_PER_FT;
      if (armFt < 150) return;

      southTransArm = [southTip.slice(), armEnd];
      southCulTip   = armEnd;
    })();

    if (southTransArm.length >= 2) {
      roads.push(turf.lineString(southTransArm,
        { type: 'spine', rowWidth: 50 * M_PER_FT, arm: 'south-transverse' }));
    }
    // Cul-de-sac at the E/W transverse arm tip
    if (southCulTip) {
      var sCulApproach = Math.atan2(
        southCulTip[1] - southTip[1],
        southCulTip[0] - southTip[0]
      );
      var sCulR   = (50 * M_PER_FT) / 111320;
      var sCulCtr = [
        southCulTip[0] + sCulR * Math.cos(sCulApproach),
        southCulTip[1] + sCulR * Math.sin(sCulApproach)
      ];
      var sCulPts = Array.from({ length: 33 }, function (_, k) {
        var a = (sCulApproach + Math.PI) + (k / 32) * 2 * Math.PI;
        return [sCulCtr[0] + sCulR * Math.cos(a), sCulCtr[1] + sCulR * Math.sin(a)];
      });
      roads.push(turf.lineString(sCulPts, { type: 'culdesac', rowWidth: 50 * M_PER_FT, arm: 'south' }));
    }

    // ── North transverse arm (E/W arm at north terminus — "T at top") ──────────
    // At the NORTH TIP of the north arm, extend an E/W road going east.
    // This is the main SF lot section in the McAdams sketch — the north spine
    // pivots into a transverse road parallel to Apex Barbecue Rd.
    // Skipped if north arm is too short.
    var northTransArmCoords = [];
    var northTransCulTip    = null;
    if (!northArmShort && northArmPts.length >= 2) {
      (function () {
        var northTip = northArmPts[northArmPts.length - 1];
        var tipLat   = northTip[1];
        var sliceH2  = (6 * M_PER_FT) / 111320;
        var nSlice   = turf.polygon([[
          [bbox[0]-0.002, tipLat-sliceH2], [bbox[2]+0.002, tipLat-sliceH2],
          [bbox[2]+0.002, tipLat+sliceH2], [bbox[0]-0.002, tipLat+sliceH2],
          [bbox[0]-0.002, tipLat-sliceH2]
        ]]);
        // Find eastward extent of netDev at this latitude
        var eastExt = bbox[2];
        try {
          var nInter = turf.intersect(netDev, nSlice);
          if (nInter) {
            var nBbox = turf.bbox(nInter instanceof Array ? nInter : (nInter.geometry.type === 'MultiPolygon'
              ? nInter : nInter));
            eastExt = nBbox[2];
          }
        } catch (e) {}

        // Extend east; 40ft setback from netDev boundary.
        // No hard cap — arm length is fully geometry-driven (netDev east extent),
        // so it works correctly on both narrow and wide parcels.
        var setbackDeg = (40 * M_PER_FT) / 111320;
        var rawEndLng  = eastExt - setbackDeg;
        var actualLng  = rawEndLng;
        var armEnd     = [actualLng, northTip[1]];
        var armFt      = (armEnd[0] - northTip[0]) * 111320 / M_PER_FT;
        if (armFt < 150) return;

        northTransArmCoords = [northTip.slice(), armEnd];
        northTransCulTip    = armEnd;
      })();
    }

    if (northTransArmCoords.length >= 2) {
      roads.push(turf.lineString(northTransArmCoords,
        { type: 'spine', rowWidth: 50 * M_PER_FT, arm: 'north-transverse' }));
    }
    if (northTransCulTip) {
      var ntApproach = Math.atan2(
        northTransCulTip[1] - northTransArmCoords[0][1],
        northTransCulTip[0] - northTransArmCoords[0][0]
      );
      var ntCulR   = (50 * M_PER_FT) / 111320;
      var ntCulCtr = [
        northTransCulTip[0] + ntCulR * Math.cos(ntApproach),
        northTransCulTip[1] + ntCulR * Math.sin(ntApproach)
      ];
      var ntCulPts = Array.from({ length: 33 }, function (_, k) {
        var a = (ntApproach + Math.PI) + (k / 32) * 2 * Math.PI;
        return [ntCulCtr[0] + ntCulR * Math.cos(a), ntCulCtr[1] + ntCulR * Math.sin(a)];
      });
      roads.push(turf.lineString(ntCulPts,
        { type: 'culdesac', rowWidth: 50 * M_PER_FT, arm: 'north-transverse' }));
    }

    // Primary entry stub connector (boundary → junction)
    var stubStart = (function () {
      if (ptInParcel(entryPoint, parcelFeature)) return entryPoint;
      var dx = junctionPt[0] - entryPoint[0], dy = junctionPt[1] - entryPoint[1];
      var ln = Math.sqrt(dx * dx + dy * dy) || 1;
      var nudge = (10 * M_PER_FT) / 111320;
      return [entryPoint[0] + (dx / ln) * nudge, entryPoint[1] + (dy / ln) * nudge];
    })();
    roads.push(turf.lineString([stubStart, junctionPt],
      { type: 'stub', rowWidth: 60 * M_PER_FT }));

    // ── Secondary access connectors ───────────────────────────────────────────
    // Decision rules (generalisable — not Billy-Mills-specific):
    //   1. Skip ARTERIAL roads (buffer only, no connection)
    //   2. Skip roads on the SAME parcel edge as the primary entry — the entry
    //      stub already serves that side; a separate connector back to the same
    //      edge just creates a V/asterisk mess at the junction.
    //   3. Skip roads within 600ft of the primary entry — they're in the same
    //      entry zone and don't need a separate spine connector.
    //   4. For qualifying roads (different edge, far enough away): add a short
    //      stub from the nearest spine point to the boundary — creating a proper
    //      T-intersection on the spine.
    (function () {
      var spineForConnectors = northArmPts.slice().reverse().concat(southArmPts.slice(1));
      roads_.forEach(function (r) {
        if (!r.boundaryPt) return;
        if (r.accessCategory === 'ARTERIAL') return;
        // Skip primary entry
        if (r.boundaryPt[0] === entryPoint[0] && r.boundaryPt[1] === entryPoint[1]) return;

        var isStubExt = r.accessCategory === 'STUB_EXTENSION';

        // Rules 2 & 3 do NOT apply to STUB_EXTENSION — those connections are mandatory.
        if (!isStubExt) {
          // Rule 2: skip if same edge as primary
          if (r.edge === resolvedEdge) {
            console.log('[roadNetwork] skip connector for ' + (r.name || r.edge) + ' — same edge as primary (' + resolvedEdge + ')');
            return;
          }
          // Rule 3: skip if within 600ft of primary entry
          var distToEntry = Math.sqrt(
            Math.pow(r.boundaryPt[0] - entryPoint[0], 2) +
            Math.pow(r.boundaryPt[1] - entryPoint[1], 2)
          ) * 111320 / M_PER_FT;
          if (distToEntry < 600) {
            console.log('[roadNetwork] skip connector for ' + (r.name || r.edge) + ' — within 600ft of primary entry (' + Math.round(distToEntry) + 'ft)');
            return;
          }
        }

        // Find closest spine point to this road's boundary point
        var connBoundaryPt = (isStubExt && r.stubBoundaryPt) ? r.stubBoundaryPt : r.boundaryPt;
        var bestIdx = 0, bestDist = Infinity;
        spineForConnectors.forEach(function (pt, i) {
          var dx = pt[0] - connBoundaryPt[0], dy = pt[1] - connBoundaryPt[1];
          var d = dx * dx + dy * dy;
          if (d < bestDist) { bestDist = d; bestIdx = i; }
        });
        var spineAnchor = spineForConnectors[bestIdx];

        if (isStubExt && r.incomingBearing != null) {
          // ── STUB_EXTENSION connector ──────────────────────────────────────────
          // Originate at the boundary intersection, walk 50ft in the incoming bearing
          // direction (same heading as the external road), then connect to the spine.
          // Marked required=true so pruneDisconnected never removes it.
          var departureDeg = (50 * M_PER_FT) / 111320;
          var departurePt = [
            connBoundaryPt[0] + Math.cos(r.incomingBearing) * departureDeg,
            connBoundaryPt[1] + Math.sin(r.incomingBearing) * departureDeg,
          ];
          var connCoords = ptInParcel(departurePt, parcelFeature)
            ? [connBoundaryPt, departurePt, spineAnchor]
            : [connBoundaryPt, spineAnchor];
          roads.push(turf.lineString(connCoords,
            { type: 'connector', rowWidth: 50 * M_PER_FT,
              connectedRoad: r.name || '', required: true, isStubExtension: true }));
          console.log('[roadNetwork] STUB_EXTENSION connector to ' + (r.name || r.edge) +
            ' bearing=' + Math.round(r.incomingBearing * 180 / Math.PI) + '°');
        } else {
          // Standard connector
          var dx2 = spineAnchor[0] - connBoundaryPt[0], dy2 = spineAnchor[1] - connBoundaryPt[1];
          var distFt = Math.sqrt(dx2 * dx2 + dy2 * dy2) * 111320 / M_PER_FT;
          if (distFt < 50) return;
          roads.push(turf.lineString([spineAnchor, connBoundaryPt],
            { type: 'connector', rowWidth: 50 * M_PER_FT, connectedRoad: r.name || '' }));
          console.log('[roadNetwork] connector to ' + (r.name || r.edge) + ': ' + Math.round(distFt) + 'ft');
        }
      });
    })();

    // ── Terminal cul-de-sac ───────────────────────────────────────────────────
    // Decision: where to place the cul-de-sac depends on north arm length.
    //   Short north arm (< 300ft): place at junction (turning apron at entry).
    //   Long north arm: place at the tip of the arm.
    // Always built for arterial / no-road north edges or when addCulDeSacs is set.
    var northIsArterial = arterialEdges.indexOf('north') !== -1;
    var northHasNoRoad  = roads_.filter(function(r) { return r.edge === 'north'; }).length === 0;
    // Skip the normal north cul-de-sac if the north transverse arm was built —
    // the T-junction at the north tip already serves as a turning apron.
    var buildNorthCul   = northTransArmCoords.length === 0 &&
                          (northIsArterial || northHasNoRoad || addCulDeSacs);

    if (buildNorthCul) {
      var culTip, culApproach;
      if (northArmShort) {
        // Junction-based cul-de-sac: approach direction = entry stub direction reversed
        culTip      = junctionPt;
        var entryDx = junctionPt[0] - stubStart[0], entryDy = junctionPt[1] - stubStart[1];
        var entryLen = Math.sqrt(entryDx*entryDx + entryDy*entryDy) || 1;
        culApproach = Math.atan2(entryDy / entryLen, entryDx / entryLen);
      } else {
        // Normal: cul-de-sac at the end of the north arm
        culTip      = northArmPts[northArmPts.length - 1];
        var prevN   = northArmPts[northArmPts.length - 2];
        culApproach = Math.atan2(culTip[1] - prevN[1], culTip[0] - prevN[0]);
      }
      var culR   = (50 * M_PER_FT) / 111320;
      var culCtr = [culTip[0] + culR * Math.cos(culApproach), culTip[1] + culR * Math.sin(culApproach)];
      var entryA = culApproach + Math.PI;
      var culPts = Array.from({ length: 33 }, function (_, k) {
        var a = entryA + (k / 32) * 2 * Math.PI;
        return [culCtr[0] + culR * Math.cos(a), culCtr[1] + culR * Math.sin(a)];
      });
      roads.push(turf.lineString(culPts, { type: 'culdesac', rowWidth: 50 * M_PER_FT }));
    }

    // T-spine topology: no cross streets — lots sit directly on the spine arms.
    // (McAdams Option 2 style: pure spine, no perpendicular connectors.)

  } else {
    // ── STRAIGHT SPINE (N/S entry) ────────────────────────────────────────────
    // Use contextSecondary from OSM data if available, otherwise geometric far entry
    var farEntry = contextSecondary || scoreFarEntry(parcelFeature, entryPoint);
    secondaryEntry = farEntry;
    var secondarySnapped = snapToNetDevBoundary(farEntry, netDev) || farEntry;

    var nSlices = loopCount + 3;
    var rawWpts = computeMedialAxisWaypoints(netDev, entryPoint, nSlices, secondarySnapped);
    var adjWpts = rawWpts.map(function (pt, idx) {
      if (idx === 0) return pt;
      var pushed = pushAwayFromExclusion(pt, excl, parcelFeature);
      return ptInParcel(pushed, parcelFeature) ? pushed : pt;
    });

    spinePts = smooth(adjWpts, tension, 20);
    spinePts = spinePts.filter(function (pt) { return ptInParcel(pt, parcelFeature); });
    if (spinePts.length < 2) spinePts = adjWpts;

    roads.push(turf.lineString(spinePts, { type: 'spine', rowWidth: 50 * M_PER_FT }));

    var nSideStraight = Math.max(2, loopCount * 2);
    var driftScale = (bbox[2] - bbox[0]) * 0.012;
    addSideStreetsToRoad(roads, junctions, spinePts, nSideStraight,
      parcelFeature, excl, step30ft, tension, driftScale, addCulDeSacs);
  }

  // 3b. Bug 2: push road nodes within 25ft of parcel boundary 25ft inward,
  //     exempting designated entry/exit boundary points.
  var entryExemptPts = [entryPoint, secondaryEntry];
  // Also exempt stub boundary points from STUB_EXTENSION connectors
  roads_.forEach(function(r) {
    if (r.accessCategory === 'STUB_EXTENSION' && r.stubBoundaryPt) {
      entryExemptPts.push(r.stubBoundaryPt);
    }
    if (r.boundaryPt) entryExemptPts.push(r.boundaryPt);
  });
  enforceRoadSetback(roads, parcelFeature, entryExemptPts, 25);

  // 4. Connectivity prune with 15% yield guard
  var snapDeg = (35 * M_PER_FT) / 111320;
  var lenBefore = roads.reduce(function (sum, r) {
    try { return sum + turf.length(r, { units: 'meters' }); } catch (e) { return sum; }
  }, 0);
  var pruned = pruneDisconnected(roads, snapDeg);
  var lenAfter = pruned.reduce(function (sum, r) {
    try { return sum + turf.length(r, { units: 'meters' }); } catch (e) { return sum; }
  }, 0);
  if (lenBefore > 0 && lenAfter < lenBefore * 0.85) {
    console.warn('[roadNetwork] Connectivity prune rejected — would remove ' +
      Math.round((1 - lenAfter / lenBefore) * 100) + '% of road length; keeping full network');
  } else {
    roads = pruned;
  }

  return {
    roads: turf.featureCollection(roads),
    junctions,
    spinePts,
    entryPoint,      // Kelly Rd / primary access — canvas marker ①
    secondaryEntry,  // Apex Barbecue Rd (T-spine) or far boundary — canvas marker ②
    netDev,
  };
}

export function estimateRoadLengthFt(roadNetwork) {
  var totalM = 0;
  roadNetwork.roads.features.forEach(function (f) {
    try { totalM += turf.length(f, { units: 'meters' }); } catch (e) {}
  });
  return Math.round(totalM / M_PER_FT);
}
