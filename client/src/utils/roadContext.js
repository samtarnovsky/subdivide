/**
 * roadContext.js — OSM-driven adjacent road detection and access classification
 *
 * Pipeline:
 *   fetchRoadContext(parcelFeature)
 *     → queries Overpass for highway=* within 300ft of parcel bbox
 *     → tests each OSM way for adjacency to parcel boundary (within 30ft)
 *     → classifies each adjacent road: ARTERIAL | COLLECTOR | LOCAL | STUB
 *     → returns adjacentRoads[]  (sorted best→worst for access scoring)
 *
 * Each adjacentRoad object:
 *   {
 *     osmId,           // OSM way id
 *     name,            // road name (tags.name or tags['name:en'])
 *     osmClass,        // raw OSM highway value (e.g. 'secondary')
 *     accessCategory,  // 'ARTERIAL' | 'COLLECTOR' | 'LOCAL' | 'STUB'
 *     edge,            // 'north' | 'south' | 'east' | 'west' | 'corner'
 *     edgePosition,    // 0-1 fraction along that edge
 *     closestDist,     // distance to parcel boundary in feet
 *     score,           // numeric: higher = better entry candidate
 *   }
 *
 * Access decision (exported separately):
 *   resolveAccess(adjacentRoads)
 *     → { primaryEntry, secondaryEntry, arterialEdges[], bufferEdges[] }
 */

import * as turf from '@turf/turf';
import axios from 'axios';

const M_PER_FT = 0.3048;
const FT_300   = 300 * M_PER_FT; // metres
const FT_75    = 75  * M_PER_FT; // adjacency threshold — handles roads up to ~150' ROW
const FT_100   = 100 * M_PER_FT;
const FT_30    = 30  * M_PER_FT; // STUB_EXTENSION threshold — terminal node right at parcel edge

/**
 * Fast approximate distance in feet between two [lng, lat] points.
 * Uses equirectangular projection — accurate enough for <1km distances.
 */
function ptDistFt(a, b) {
  const cosLat = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  const dx = (a[0] - b[0]) * 111320 * cosLat; // metres
  const dy = (a[1] - b[1]) * 111320;           // metres
  return Math.sqrt(dx * dx + dy * dy) / M_PER_FT;
}

// ── Pedestrian/cycling infrastructure — excluded entirely ────────────────────
// These are not vehicle roads and must never be treated as subdivision entries.
const HIGHWAY_EXCLUDE = new Set([
  'footway', 'path', 'cycleway', 'steps', 'pedestrian',
  'track', 'bridleway', 'corridor', 'elevator', 'escalator',
]);

// ── OSM highway → access category ────────────────────────────────────────────
const HIGHWAY_CATEGORY = {
  motorway:       'ARTERIAL',
  motorway_link:  'ARTERIAL',
  trunk:          'ARTERIAL',
  trunk_link:     'ARTERIAL',
  primary:        'ARTERIAL',
  primary_link:   'ARTERIAL',
  secondary:      'COLLECTOR',
  secondary_link: 'COLLECTOR',
  tertiary:       'COLLECTOR',
  tertiary_link:  'COLLECTOR',
  residential:    'LOCAL',
  living_street:  'LOCAL',
  unclassified:   'LOCAL',
  service:        'LOCAL',
  road:           'LOCAL',
};

// Score for access priority (higher = preferred)
const CATEGORY_SCORE = {
  COLLECTOR:       30,
  LOCAL:           20,
  STUB_EXTENSION:  15, // mandatory through-connection — scores above regular stub
  STUB:            10,
  ARTERIAL:         0, // ARTERIAL = buffer only, not a scored entry candidate
};

// Extra score added when a road is on the west edge (Kelly Rd heuristic boost —
// lateral entry on a long edge scores slightly higher than a shorter north edge).
// This is *not* a hardcoded override; it just nudges the length-weighted score.
const LATERAL_EDGE_BONUS = 5;

/**
 * Expands a [minLng, minLat, maxLng, maxLat] bbox by metres in every direction.
 */
function expandBbox(bbox, metres) {
  const latDeg = metres / 111320;
  const midLat = (bbox[1] + bbox[3]) / 2;
  const lngDeg = metres / (111320 * Math.cos(midLat * Math.PI / 180));
  return [bbox[0] - lngDeg, bbox[1] - latDeg, bbox[2] + lngDeg, bbox[3] + latDeg];
}

/**
 * Detect which parcel boundary edge a lat/lng point is closest to.
 * Returns { edge, edgePosition } where edge is 'north'|'south'|'east'|'west'|'corner'
 * and edgePosition is 0-1 fraction along that edge.
 */
function detectEdge(pt, parcelBbox) {
  const [minLng, minLat, maxLng, maxLat] = parcelBbox;
  const bw = maxLng - minLng || 1e-9;
  const bh = maxLat - minLat || 1e-9;
  const [lng, lat] = pt;

  const dN = Math.abs(lat - maxLat);
  const dS = Math.abs(lat - minLat);
  const dE = Math.abs(lng - maxLng);
  const dW = Math.abs(lng - minLng);
  const dMin = Math.min(dN, dS, dE, dW);

  // "corner" if two edges tie within 10% of bbox dimension
  const threshold = Math.min(bw, bh) * 0.10;
  const matches = [
    dN <= dMin + threshold,
    dS <= dMin + threshold,
    dE <= dMin + threshold,
    dW <= dMin + threshold,
  ];
  if (matches.filter(Boolean).length >= 2) {
    return { edge: 'corner', edgePosition: 0.5 };
  }

  if (dN === dMin) return { edge: 'north', edgePosition: (lng - minLng) / bw };
  if (dS === dMin) return { edge: 'south', edgePosition: (lng - minLng) / bw };
  if (dE === dMin) return { edge: 'east',  edgePosition: (lat - minLat) / bh };
  return                 { edge: 'west',   edgePosition: (lat - minLat) / bh };
}

/**
 * Main function — fetches OSM road context for a parcel.
 *
 * @param {GeoJSON.Feature<Polygon>} parcelFeature
 * @returns {Promise<{ adjacentRoads: Array, raw: object }>}
 */
export async function fetchRoadContext(parcelFeature) {
  const bbox = turf.bbox(parcelFeature);
  const expanded = expandBbox(bbox, FT_300);
  const [s, w, n, e] = [expanded[1], expanded[0], expanded[3], expanded[2]];

  // out geom; embeds coordinates directly on each way — no separate node fetch needed,
  // simpler query, avoids the 406 that the old >;out skel qt; two-step triggered.
  const overpassQuery =
    `[out:json][timeout:25];way["highway"](${s},${w},${n},${e});out geom;`;

  // Try calling Overpass directly from the browser first (CORS is enabled on overpass-api.de).
  // Fall back to the server proxy if the direct call fails (e.g. corporate firewall).
  let osmData;
  const fetchDirect = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 28000);
    try {
      const res = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Subdivide/1.0 (Lennar land development tool)',
        },
        body: `data=${encodeURIComponent(overpassQuery)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`Overpass direct HTTP ${res.status}`);
      return res.json();
    } finally {
      clearTimeout(timer);
    }
  };

  const fetchViaProxy = async () => {
    const res = await axios.post('/api/overpass',
      { query: overpassQuery },
      { timeout: 32000 },
    );
    if (res.data && res.data.error) throw new Error('Overpass proxy: ' + res.data.error);
    return res.data;
  };

  try {
    osmData = await fetchDirect();
    console.log('[roadContext] Overpass direct OK —', (osmData.elements || []).length, 'elements');
  } catch (directErr) {
    console.warn('[roadContext] Direct Overpass failed:', directErr.message, '— trying server proxy');
    try {
      osmData = await fetchViaProxy();
      console.log('[roadContext] Overpass proxy OK —', (osmData.elements || []).length, 'elements');
    } catch (proxyErr) {
      const msg = proxyErr.response
        ? `HTTP ${proxyErr.response.status}: ${JSON.stringify(proxyErr.response.data)}`
        : proxyErr.message;
      console.warn('[roadContext] Both Overpass paths failed:', msg);
      return { adjacentRoads: [], raw: null, error: `direct: ${directErr.message} | proxy: ${msg}` };
    }
  }

  if (!osmData || !osmData.elements) {
    return { adjacentRoads: [], raw: osmData };
  }

  // out geom; format: each way has way.geometry = [{lat, lon}, ...] directly.
  // Convert to [lng, lat] arrays for turf.
  // Exclude pedestrian/cycling infrastructure — footway, cycleway, path, etc.
  const ways = osmData.elements.filter(
    el =>
      el.type === 'way' &&
      el.tags &&
      el.tags.highway &&
      !HIGHWAY_EXCLUDE.has(el.tags.highway) &&
      el.geometry &&
      el.geometry.length >= 2,
  );

  // For stub detection: a dead-end is an endpoint that (a) no other way
  // connects to AND (b) is NOT near the query bbox edge.
  // Condition (b) is critical — most roads in our 300ft search window exit
  // the bbox, so their endpoints appear in only one way even though the road
  // continues. We only treat an endpoint as a true dead-end when it sits well
  // inside the bbox (>15% from each edge), meaning the road genuinely stops there.
  const [qS, qW, qN, qE] = [expanded[1], expanded[0], expanded[3], expanded[2]];
  const bboxMarginLat = (qN - qS) * 0.15;
  const bboxMarginLng = (qE - qW) * 0.15;
  const isInsideBbox = (pt) =>
    pt.lat > qS + bboxMarginLat && pt.lat < qN - bboxMarginLat &&
    pt.lon > qW + bboxMarginLng && pt.lon < qE - bboxMarginLng;

  const endpointKey = (pt) => `${pt.lat.toFixed(6)},${pt.lon.toFixed(6)}`;
  const endpointCounts = {};
  ways.forEach(way => {
    const first = way.geometry[0];
    const last  = way.geometry[way.geometry.length - 1];
    // Only count endpoints that are genuinely inside the search area
    if (isInsideBbox(first)) {
      const k = endpointKey(first);
      endpointCounts[k] = (endpointCounts[k] || 0) + 1;
    }
    if (isInsideBbox(last)) {
      const k = endpointKey(last);
      endpointCounts[k] = (endpointCounts[k] || 0) + 1;
    }
  });

  // ── Freeway-adjacency upgrade ─────────────────────────────────────────────
  // A secondary/tertiary that physically connects to or runs within 150ft of a
  // motorway/trunk is serving the freeway, not the neighborhood.  Flag those
  // way ids so the main loop can upgrade them to ARTERIAL regardless of their
  // own OSM class.  This handles roads like Apex Barbecue Rd (feeds I-540
  // interchange) without hardcoding any names or classes.
  const fwyCoords = []; // sampled [lng,lat] points from all base-ARTERIAL ways
  ways.forEach(w => {
    if ((HIGHWAY_CATEGORY[w.tags.highway] || '') === 'ARTERIAL') {
      w.geometry.forEach(pt => fwyCoords.push([pt.lon, pt.lat]));
    }
  });

  const freewayAdjacentIds = new Set();
  if (fwyCoords.length > 0) {
    ways.forEach(w => {
      if ((HIGHWAY_CATEGORY[w.tags.highway] || '') === 'ARTERIAL') return;
      const wCoords = w.geometry.map(pt => [pt.lon, pt.lat]);
      const endpoints = [wCoords[0], wCoords[wCoords.length - 1]];

      // Rule A: endpoint connects to arterial (node-level junction, within 100ft)
      for (const ep of endpoints) {
        for (const fp of fwyCoords) {
          if (ptDistFt(ep, fp) <= 100) {
            freewayAdjacentIds.add(w.id);
            return;
          }
        }
      }

      // Rule B: any vertex of this way is within 150ft of any arterial vertex
      // (parallel frontage road running alongside a freeway)
      for (const wPt of wCoords) {
        for (const fp of fwyCoords) {
          if (ptDistFt(wPt, fp) <= 150) {
            freewayAdjacentIds.add(w.id);
            return;
          }
        }
      }
    });
    if (freewayAdjacentIds.size > 0) {
      console.log('[roadContext] Freeway-adjacent upgrade →', [...freewayAdjacentIds]);
    }
  }

  // Build parcel boundary as a linestring for nearestPointOnLine tests
  const parcelRing = parcelFeature.geometry.coordinates[0];
  const parcelBoundary = turf.lineString(parcelRing);
  const parcelBbox = bbox;

  const adjacentRoads = [];

  for (const way of ways) {
    // Convert {lat,lon} → [lng,lat] for turf
    const coords = way.geometry.map(pt => [pt.lon, pt.lat]);

    // Find closest approach between this way and the parcel boundary
    let minDistFt = Infinity;
    let closestWayPt = null;
    let closestBoundaryPt = null;

    // Sample each vertex + segment midpoints
    const samples = [];
    for (let i = 0; i < coords.length; i++) {
      samples.push(coords[i]);
      if (i < coords.length - 1) {
        samples.push([
          (coords[i][0] + coords[i + 1][0]) / 2,
          (coords[i][1] + coords[i + 1][1]) / 2,
        ]);
      }
    }

    for (const sample of samples) {
      try {
        const snap = turf.nearestPointOnLine(parcelBoundary, turf.point(sample));
        const distFt = (snap.properties.dist * 1000) / M_PER_FT;
        if (distFt < minDistFt) {
          minDistFt = distFt;
          closestWayPt = sample;
          closestBoundaryPt = snap.geometry.coordinates;
        }
      } catch (e) {}
    }

    if (minDistFt > 75) continue; // not adjacent — 75ft handles roads up to ~150' ROW

    const osmClass = way.tags.highway;
    const name = way.tags.name || way.tags['name:en'] || way.tags['ref'] || `OSM way ${way.id}`;

    // Base category from OSM class
    let accessCategory = HIGHWAY_CATEGORY[osmClass] || 'LOCAL';

    // Freeway-adjacency override: secondary/tertiary that feeds into a motorway
    // gets upgraded to ARTERIAL (buffer only — no direct subdivision entry).
    if (accessCategory !== 'ARTERIAL' && freewayAdjacentIds.has(way.id)) {
      accessCategory = 'ARTERIAL';
      console.log(`[roadContext] ${name} upgraded to ARTERIAL (freeway-adjacent)`);
    }

    // Stub detection: endpoint is inside the search bbox AND unshared with
    // any other way → genuine dead-end terminating near the parcel.
    // Endpoints near the bbox edge are ignored — the road continues past our view.
    //
    // STUB_EXTENSION (≤30ft): terminal node right at the parcel boundary — this road
    //   is meant to continue through the parcel. Mandatory internal connection required.
    //   Captures incomingBearing (penultimate→terminal bearing) so roadNetwork.js can
    //   originate the internal road at the same heading.
    //
    // STUB (30–100ft): dead-end near the parcel but not touching the boundary —
    //   secondary/future road, treated as optional entry candidate.
    let incomingBearing = null;
    let stubBoundaryPt  = null;
    if (accessCategory !== 'ARTERIAL') {
      const geomFirst = way.geometry[0];
      const geomLast  = way.geometry[way.geometry.length - 1];
      for (const [geomPt, coord, endIdx] of [
        [geomFirst, coords[0],                     0],
        [geomLast,  coords[coords.length - 1],     coords.length - 1],
      ]) {
        if (!isInsideBbox(geomPt)) continue;              // exits bbox → not a stub
        const k = endpointKey(geomPt);
        if ((endpointCounts[k] || 0) > 1) continue;       // shared with another way → not a stub
        try {
          const snap = turf.nearestPointOnLine(parcelBoundary, turf.point(coord));
          const distFt = (snap.properties.dist * 1000) / M_PER_FT;
          if (distFt <= 30) {
            // STUB_EXTENSION: terminal node touches the parcel boundary
            accessCategory  = 'STUB_EXTENSION';
            stubBoundaryPt  = snap.geometry.coordinates;
            // Bearing from penultimate→terminal node = direction road was traveling into parcel
            const penultimate = (endIdx === 0) ? coords[1] : coords[coords.length - 2];
            incomingBearing = Math.atan2(
              coord[1] - penultimate[1],
              coord[0] - penultimate[0],
            );
            break;
          } else if (distFt <= 100) {
            accessCategory = 'STUB';
            break;
          }
        } catch (e) {}
      }
    }

    // Determine which parcel edge this road touches
    const { edge, edgePosition } = detectEdge(closestBoundaryPt, parcelBbox);

    // ── MID_BOUNDARY_COLLECTOR detection ───────────────────────────────────────
    // A COLLECTOR (secondary/tertiary/primary) that runs alongside >30% of a
    // parcel edge qualifies as a "mid-boundary collector".  The entry point should
    // be the centroid-projection onto that edge (not the geometrically closest
    // corner), and the internal spine should depart perpendicular to the edge.
    let isMidBoundaryCollector = false;
    let midBoundaryEntryPt     = null;
    if (accessCategory === 'COLLECTOR') {
      const ring = parcelRing;
      const [pMinLng, pMinLat, pMaxLng, pMaxLat] = parcelBbox;
      const bw = pMaxLng - pMinLng || 1e-9;
      const bh = pMaxLat - pMinLat || 1e-9;
      const wayLine = coords.length >= 2 ? turf.lineString(coords) : null;

      if (wayLine) {
        let edgeTotalFt = 0, edgeAdjacentFt = 0;
        for (let ri = 0; ri < ring.length - 1; ri++) {
          const ra = ring[ri], rb = ring[ri + 1];
          const midMx = ((ra[0] + rb[0]) / 2 - pMinLng) / bw;
          const midMy = ((ra[1] + rb[1]) / 2 - pMinLat) / bh;
          // Segment must be on the same edge as this road's closest boundary point
          const onEdge = (edge === 'west'  && midMx < 0.2) ||
                         (edge === 'east'  && midMx > 0.8) ||
                         (edge === 'north' && midMy > 0.8) ||
                         (edge === 'south' && midMy < 0.2);
          if (!onEdge) continue;

          const segLenFt = ptDistFt(ra, rb);
          edgeTotalFt += segLenFt;

          // Check if segment midpoint is within 30ft of this road
          const midPt = [(ra[0] + rb[0]) / 2, (ra[1] + rb[1]) / 2];
          try {
            const snapToRoad = turf.nearestPointOnLine(wayLine, turf.point(midPt));
            if ((snapToRoad.properties.dist * 1000) / M_PER_FT <= 30) {
              edgeAdjacentFt += segLenFt;
            }
          } catch (e) {}
        }

        if (edgeTotalFt > 0 && edgeAdjacentFt / edgeTotalFt > 0.30) {
          isMidBoundaryCollector = true;
          console.log(`[roadContext] ${name} → MID_BOUNDARY_COLLECTOR on ${edge} edge ` +
            `(${Math.round(edgeAdjacentFt)}ft / ${Math.round(edgeTotalFt)}ft = ` +
            `${Math.round(edgeAdjacentFt / edgeTotalFt * 100)}%)`);

          // midBoundaryEntryPt = projection of parcel centroid onto the adjacent boundary edge
          // This gives the optimal entry point (NOT a corner) on the collector-adjacent edge.
          try {
            const parcelCentroid = turf.centroid(parcelFeature).geometry.coordinates;
            let bestDist = Infinity;
            for (let ri = 0; ri < ring.length - 1; ri++) {
              const ra = ring[ri], rb = ring[ri + 1];
              const midMx = ((ra[0] + rb[0]) / 2 - pMinLng) / bw;
              const midMy = ((ra[1] + rb[1]) / 2 - pMinLat) / bh;
              const onEdge = (edge === 'west'  && midMx < 0.2) ||
                             (edge === 'east'  && midMx > 0.8) ||
                             (edge === 'north' && midMy > 0.8) ||
                             (edge === 'south' && midMy < 0.2);
              if (!onEdge) continue;
              try {
                const segLine = turf.lineString([ra, rb]);
                const snap    = turf.nearestPointOnLine(segLine, turf.point(parcelCentroid));
                if (snap.properties.dist < bestDist) {
                  bestDist = snap.properties.dist;
                  midBoundaryEntryPt = snap.geometry.coordinates;
                }
              } catch (e) {}
            }
          } catch (e) {}
        }
      }
    }

    // Score = category base + length bonus (longer road segment = more confident reading)
    let score = CATEGORY_SCORE[accessCategory] || 0;
    // Lateral (east/west) edge bonus
    if (edge === 'west' || edge === 'east') score += LATERAL_EDGE_BONUS;
    // Proximity bonus: closer roads score slightly higher
    score += Math.max(0, (30 - minDistFt) * 0.2);

    adjacentRoads.push({
      osmId:          way.id,
      name,
      osmClass,
      accessCategory,
      edge,
      edgePosition,
      closestDist:    Math.round(minDistFt * 10) / 10,
      // Exact parcel boundary coordinate nearest to this road — used by generateRoadNetwork
      // as the entry/terminus point for spine arms.
      boundaryPt:     closestBoundaryPt,
      // STUB_EXTENSION fields (only set when accessCategory === 'STUB_EXTENSION')
      ...(accessCategory === 'STUB_EXTENSION' && {
        isStubExtension: true,
        incomingBearing,                             // radians, atan2(y,x) convention (0=east, π/2=north)
        stubBoundaryPt:  stubBoundaryPt || closestBoundaryPt,
      }),
      // MID_BOUNDARY_COLLECTOR fields (only set when isMidBoundaryCollector)
      ...(isMidBoundaryCollector && {
        isMidBoundaryCollector: true,
        midBoundaryEntryPt,                          // projection of centroid onto collector edge
      }),
      score,
    });
  }

  // De-duplicate by name+edge (keep highest-scoring entry per road per edge)
  const deduped = [];
  const seen = new Set();
  adjacentRoads.sort((a, b) => b.score - a.score);
  for (const r of adjacentRoads) {
    const key = `${r.name.toLowerCase()}::${r.edge}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(r);
    }
  }

  console.log('[roadContext] Adjacent roads:', deduped.map(r =>
    `${r.name} (${r.osmClass}/${r.accessCategory}) @ ${r.edge}`
  ));

  return { adjacentRoads: deduped, raw: osmData };
}

/**
 * resolveAccess — derives entry points and buffer edges from adjacentRoads[].
 *
 * Rules:
 *   1. primaryEntry   = highest-scoring COLLECTOR or LOCAL road
 *   2. secondaryEntry = second-highest COLLECTOR/LOCAL, or highest STUB
 *   3. arterialEdges  = edges where the closest road is ARTERIAL
 *                       (these edges get a perimeter buffer, no entry point)
 *   4. Topology hint  = 'T-spine' if primaryEntry is on east/west edge,
 *                       'straight' otherwise
 *
 * @param {Array} adjacentRoads — from fetchRoadContext()
 * @returns {{ primaryEntry, secondaryEntry, arterialEdges, topologyHint }}
 */
export function resolveAccess(adjacentRoads) {
  if (!adjacentRoads || adjacentRoads.length === 0) {
    return { primaryEntry: null, secondaryEntry: null, arterialEdges: [], topologyHint: 'straight' };
  }

  const entryable  = adjacentRoads.filter(r => r.accessCategory === 'COLLECTOR' || r.accessCategory === 'LOCAL');
  const stubs      = adjacentRoads.filter(r => r.accessCategory === 'STUB' || r.accessCategory === 'STUB_EXTENSION');
  const arterials  = adjacentRoads.filter(r => r.accessCategory === 'ARTERIAL');

  const primaryEntry   = entryable[0] || stubs[0] || null;
  const secondaryEntry = entryable.find(r => r !== primaryEntry)
                      || stubs.find(r => r !== primaryEntry)
                      || null;

  const arterialEdges = [...new Set(arterials.map(r => r.edge))];

  const topologyHint = (primaryEntry?.edge === 'west' || primaryEntry?.edge === 'east')
    ? 'T-spine'
    : 'straight';

  return { primaryEntry, secondaryEntry, arterialEdges, topologyHint };
}
