/**
 * HydroLayers — fetches and renders NHD streams/wetlands + FEMA floodplain.
 * Sits inside MapContainer so it can use useMap().
 * Renders directly to the sketch canvas overlay (passed as prop).
 */
import { useEffect } from 'react';
import { useMap } from 'react-leaflet';
import axios from 'axios';
import * as turf from '@turf/turf';

export const HYDRO_COLORS = {
  stream:     { stroke: '#2471a3', fill: 'rgba(36,113,163,0.25)', lineWidth: 2 },
  wetland:    { stroke: '#1e8449', fill: 'rgba(30,132,73,0.30)',  lineWidth: 1 },
  floodplain: { stroke: '#c0392b', fill: 'rgba(192,57,43,0.15)',  lineWidth: 1.5, dash: [6,3] },
};

function projectPt(map, lngLat) {
  const pt = map.latLngToContainerPoint({ lat: lngLat[1], lng: lngLat[0] });
  return [pt.x, pt.y];
}

function drawGeoJSON(ctx, map, feature, style) {
  const geom = feature.geometry;
  if (!geom) return;

  const drawRing = (ring) => {
    ctx.beginPath();
    ring.forEach((pt, i) => {
      const [x, y] = projectPt(map, pt);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
  };

  ctx.save();
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = style.lineWidth || 1;
  if (style.dash) ctx.setLineDash(style.dash);

  if (geom.type === 'LineString') {
    drawRing(geom.coordinates);
    ctx.stroke();
  } else if (geom.type === 'MultiLineString') {
    geom.coordinates.forEach(line => { drawRing(line); ctx.stroke(); });
  } else if (geom.type === 'Polygon') {
    drawRing(geom.coordinates[0]);
    ctx.closePath();
    if (style.fill) { ctx.fillStyle = style.fill; ctx.fill(); }
    ctx.stroke();
  } else if (geom.type === 'MultiPolygon') {
    geom.coordinates.forEach(poly => {
      drawRing(poly[0]);
      ctx.closePath();
      if (style.fill) { ctx.fillStyle = style.fill; ctx.fill(); }
      ctx.stroke();
    });
  }
  ctx.setLineDash([]);
  ctx.restore();
}

export function renderHydroLayers(canvas, map, hydroData) {
  if (!canvas || !map || !hydroData) return;
  const ctx = canvas.getContext('2d');
  (hydroData.features || []).forEach(feature => {
    const layer = feature.properties?._layer;
    const style = HYDRO_COLORS[layer];
    if (style) drawGeoJSON(ctx, map, feature, style);
  });
}

export function renderFloodplain(canvas, map, floodData) {
  if (!canvas || !map || !floodData) return;
  const ctx = canvas.getContext('2d');
  (floodData.features || []).forEach(feature => {
    drawGeoJSON(ctx, map, feature, HYDRO_COLORS.floodplain);
  });
}

// ── Hook that fetches hydro data when bbox changes ───────────────────────────
export default function HydroLayers({ parcelFeature, onHydroLoaded, onFloodLoaded }) {
  const map = useMap();

  useEffect(() => {
    if (!parcelFeature || !map) return;

    const bbox = turf.bbox(parcelFeature);
    const bboxStr = bbox.join(',');

    // Fetch NHD and FEMA in parallel
    Promise.allSettled([
      axios.get(`/api/nhd/features?bbox=${bboxStr}`),
      axios.get(`/api/fema/floodplain?bbox=${bboxStr}`),
    ]).then(([nhdResult, femaResult]) => {
      if (nhdResult.status === 'fulfilled' && onHydroLoaded) {
        onHydroLoaded(nhdResult.value.data);
      }
      if (femaResult.status === 'fulfilled' && onFloodLoaded) {
        onFloodLoaded(femaResult.value.data);
      }
    }).catch(err => console.warn('Hydro fetch error:', err.message));
  }, [parcelFeature]); // eslint-disable-line

  return null;
}

// ── Extract exclusion polygons from hydro data for layout engine ─────────────
export function hydroToExclusionZones(hydroData, floodData, parcelFeature) {
  const exclusions = [];

  const bufferFeature = (feature, bufferFt) => {
    try {
      const buffered = turf.buffer(feature, bufferFt * 0.3048, { units: 'meters' });
      if (buffered && parcelFeature) {
        const clipped = turf.intersect(buffered, parcelFeature);
        if (clipped) exclusions.push(clipped);
      }
    } catch(e) {}
  };

  // NC buffer rules (matching NCDEQ requirements visible in McAdams sketches):
  //   Perennial streams  → 100ft buffer
  //   Intermittent streams → 50ft buffer
  //   Ephemeral streams  → 25ft buffer
  //   Wetlands/waterbodies → 25ft buffer
  (hydroData?.features || []).forEach(f => {
    const layer = f.properties?._layer;
    const streamType = f.properties?._streamType || 'perennial';
    if (layer === 'stream') {
      const bufFt = streamType === 'perennial' ? 100 : streamType === 'intermittent' ? 50 : 25;
      bufferFeature(f, bufFt);
    }
    if (layer === 'wetland') bufferFeature(f, 25);
  });

  // Add floodplain polygons directly (no additional buffer)
  (floodData?.features || []).forEach(f => {
    try {
      if (parcelFeature) {
        const clipped = turf.intersect(f, parcelFeature);
        if (clipped) exclusions.push(clipped);
      } else {
        exclusions.push(f);
      }
    } catch(e) {}
  });

  // Union all exclusions into one polygon
  if (exclusions.length === 0) return null;
  let merged = exclusions.length === 1 ? exclusions[0] : null;
  if (!merged) {
    try {
      merged = exclusions.reduce((acc, f) => {
        try { return turf.union(acc, f); } catch(e) { return acc; }
      });
    } catch(e) { merged = exclusions[0]; }
  }
  // Ensure the merged polygon carries label properties so scoring can verify it
  if (merged) {
    merged.properties = merged.properties || {};
    merged.properties._layer = 'stream-wetland-buffer';
    merged.properties.label  = 'Stream / Wetland RCA Buffer';
    merged.properties.type   = 'exclusion';
  }
  return merged;
}
