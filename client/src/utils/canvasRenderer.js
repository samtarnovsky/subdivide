/**
 * Canvas Renderer — McAdams concept sketch style
 *
 * Roads: white filled strip between two edge lines
 * TH buildings: solid colored rectangle + thin white unit dividers
 * SF lots: individual colored rectangles, subtle outline
 * TCA: green stippled overlay with tree triangles
 * SCMs: blue kidney shapes labeled
 * ROS/Play Lawns: green shapes labeled
 */
import { TCA_COLOR, ROS_COLOR, SCM_COLOR } from './lotLayout';
import PRODUCTS from '../data/lennar-products.json';

function project(map, lngLat) {
  const pt = map.latLngToContainerPoint({ lat: lngLat[1], lng: lngLat[0] });
  return [pt.x, pt.y];
}

function hexToRgba(hex, alpha) {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return r
    ? `rgba(${parseInt(r[1],16)},${parseInt(r[2],16)},${parseInt(r[3],16)},${alpha})`
    : `rgba(128,128,128,${alpha})`;
}

function drawPolygonRing(ctx, map, ring, style) {
  if (!ring || ring.length < 3) return;
  ctx.save();
  ctx.beginPath();
  ring.forEach((pt, i) => {
    const [x, y] = project(map, pt);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.closePath();
  if (style.fill) { ctx.fillStyle = style.fill; ctx.fill(); }
  if (style.stroke) {
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = style.lineWidth || 1;
    if (style.dash) ctx.setLineDash(style.dash);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function drawGeoJSONFeature(ctx, map, feature, style) {
  const geom = feature && feature.geometry;
  if (!geom) return;
  const drawLine = (coords) => {
    ctx.beginPath();
    coords.forEach((pt, i) => { const [x,y]=project(map,pt); i===0?ctx.moveTo(x,y):ctx.lineTo(x,y); });
  };
  ctx.save();
  ctx.strokeStyle = style.stroke||'#666';
  ctx.lineWidth = style.lineWidth||1;
  if (style.dash) ctx.setLineDash(style.dash);
  if (geom.type==='LineString') { drawLine(geom.coordinates); ctx.stroke(); }
  else if (geom.type==='MultiLineString') geom.coordinates.forEach(l=>{drawLine(l);ctx.stroke();});
  else if (geom.type==='Polygon') {
    drawLine(geom.coordinates[0]); ctx.closePath();
    if(style.fill){ctx.fillStyle=style.fill;ctx.fill();}
    ctx.stroke();
  } else if (geom.type==='MultiPolygon') {
    geom.coordinates.forEach(poly=>{drawLine(poly[0]);ctx.closePath();if(style.fill){ctx.fillStyle=style.fill;ctx.fill();}ctx.stroke();});
  }
  ctx.setLineDash([]);
  ctx.restore();
}

// ── Road rendering: white filled strip ───────────────────────────────────────
function drawRoad(ctx, map, road) {
  const coords = road.geometry.coordinates;
  const type = road.properties?.type || 'loop';
  if (type === 'culdesac') {
    // Cul-de-sac: white filled circle
    ctx.save();
    ctx.beginPath();
    coords.forEach((pt, i) => { const [x,y]=project(map,pt); i===0?ctx.moveTo(x,y):ctx.lineTo(x,y); });
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#888888';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Project all points
  const projected = coords.map(pt => project(map, pt));
  if (projected.length < 2) return;

  // Road width in pixels — fixed at a readable size
  const roadPx = type === 'spine' ? 14 : 10;
  const edgePx = 1.5;

  ctx.save();

  // Draw road fill (white)
  ctx.beginPath();
  projected.forEach(([x,y], i) => i===0 ? ctx.moveTo(x,y) : ctx.lineTo(x,y));
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = roadPx;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Draw road edges (grey lines)
  ctx.strokeStyle = '#aaaaaa';
  ctx.lineWidth = edgePx;
  ctx.stroke(); // Slightly smaller — creates edge effect

  // Centerline dashes (for collectors/spine only)
  if (type === 'spine') {
    ctx.beginPath();
    projected.forEach(([x,y], i) => i===0 ? ctx.moveTo(x,y) : ctx.lineTo(x,y));
    ctx.strokeStyle = '#cccccc';
    ctx.lineWidth = 0.6;
    ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

// ── TH Building rendering ────────────────────────────────────────────────────
function drawTHBuilding(ctx, map, feature) {
  const ring = feature.geometry.coordinates[0];
  const props = feature.properties;
  const color = props.color || '#e74c3c';

  // Solid fill
  drawPolygonRing(ctx, map, ring, {
    fill: hexToRgba(color, 0.85),
    stroke: color,
    lineWidth: 1.5,
  });

  // Unit dividers — interpolate along the building width
  if (props.unitDividersFt && props.totalWidthFt && ring.length >= 5) {
    const fractions = props.unitDividersFt.map(d => d / props.totalWidthFt);

    // The building runs from corner[0] to corner[1] (front face width)
    // and corner[3] to corner[2] (rear face width)
    // ring = [frontLeft, frontRight, rearRight, rearLeft, frontLeft]
    const frontL = ring[0], frontR = ring[1];
    const rearR = ring[2], rearL = ring[3];

    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 0.8;

    fractions.forEach(frac => {
      const frontX = frontL[0] + frac * (frontR[0] - frontL[0]);
      const frontY = frontL[1] + frac * (frontR[1] - frontL[1]);
      const rearX = rearL[0] + frac * (rearR[0] - rearL[0]);
      const rearY = rearL[1] + frac * (rearR[1] - rearL[1]);
      const [fx, fy] = project(map, [frontX, frontY]);
      const [rx, ry] = project(map, [rearX, rearY]);
      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(rx, ry);
      ctx.stroke();
    });

    ctx.restore();
  }

  // No per-building labels — legend and site data table are sufficient
}

// ── SF Lot rendering ─────────────────────────────────────────────────────────
function drawSFLot(ctx, map, feature) {
  const ring = feature.geometry.coordinates[0];
  const color = feature.properties.color || '#f39c12';

  // Solid fill with slight transparency
  drawPolygonRing(ctx, map, ring, {
    fill: hexToRgba(color, 0.75),
    stroke: hexToRgba(color, 0.9),
    lineWidth: 1,
  });

  // Subtle hatching (diagonal lines)
  const [ax, ay] = project(map, ring[0]);
  const [bx, by] = project(map, ring[1]);
  const [cx2, cy2] = project(map, ring[2]);
  const [dx, dy] = project(map, ring[3]);
  const width = Math.sqrt((bx-ax)**2+(by-ay)**2);
  const height = Math.sqrt((cx2-bx)**2+(cy2-by)**2);

  if (width > 8 && height > 8) {
    ctx.save();
    ctx.beginPath();
    ring.forEach((pt, i) => { const [x,y]=project(map,pt); i===0?ctx.moveTo(x,y):ctx.lineTo(x,y); });
    ctx.closePath();
    ctx.clip();
    ctx.strokeStyle = hexToRgba(color, 0.3);
    ctx.lineWidth = 0.5;
    const step = Math.max(4, Math.min(width, height) / 3);
    for (let i = -height; i < width + height; i += step) {
      ctx.beginPath();
      ctx.moveTo(ax + i, ay);
      ctx.lineTo(ax + i - height, ay + height);
      ctx.stroke();
    }
    ctx.restore();
  }
}

// ── TCA: green stippled overlay with tree triangles ───────────────────────────
function drawTCA(ctx, map, zone) {
  const geom = zone.geometry;
  if (!geom) return;

  // Get the ring(s)
  const rings = geom.type === 'Polygon' ? geom.coordinates
    : geom.type === 'MultiPolygon' ? geom.coordinates.flat()
    : [];

  rings.forEach(ring => {
    if (!ring || ring.length < 3) return;

    // Green fill
    drawPolygonRing(ctx, map, ring, {
      fill: 'rgba(108,140,90,0.35)',
      stroke: '#6c8c5a',
      lineWidth: 1,
    });

    // Tree symbols (triangles) scattered inside
    const bounds = ring.reduce((b, pt) => ({
      minX: Math.min(b.minX, pt[0]), maxX: Math.max(b.maxX, pt[0]),
      minY: Math.min(b.minY, pt[1]), maxY: Math.max(b.maxY, pt[1]),
    }), { minX:Infinity, maxX:-Infinity, minY:Infinity, maxY:-Infinity });

    const step = (bounds.maxX - bounds.minX) / 3;
    const stepY = (bounds.maxY - bounds.minY) / 5;
    ctx.save();
    ctx.fillStyle = 'rgba(60,100,40,0.5)';
    for (let gx = bounds.minX + step/2; gx < bounds.maxX; gx += step) {
      for (let gy = bounds.minY + stepY/2; gy < bounds.maxY; gy += stepY) {
        const jitter = [(Math.random()-0.5)*step*0.4, (Math.random()-0.5)*stepY*0.4];
        const [px, py] = project(map, [gx+jitter[0], gy+jitter[1]]);
        const s = 4 + Math.random() * 3;
        ctx.beginPath();
        ctx.moveTo(px, py - s);
        ctx.lineTo(px + s*0.7, py + s*0.5);
        ctx.lineTo(px - s*0.7, py + s*0.5);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  });

  // Single RCA label — use largest ring only, skip tiny fragments
  if (rings.length > 0) {
    const largestRing = rings.reduce((best, ring) => {
      if (!ring || ring.length < 4) return best;
      const area = Math.abs(ring.reduce((s,p,i) => {
        const n = ring[(i+1)%ring.length];
        return s + (p[0]*n[1] - n[0]*p[1]);
      }, 0)) / 2;
      return (!best || area > best.area) ? { ring, area } : best;
    }, null);
    if (largestRing && largestRing.area > 0.00001) {
      const ring = largestRing.ring;
      const cx = ring.reduce((s,p)=>s+p[0],0)/ring.length;
      const cy = ring.reduce((s,p)=>s+p[1],0)/ring.length;
      const [px, py] = project(map, [cx, cy]);
      ctx.save();
      ctx.font = 'bold 10px sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText('RCA').width + 10;
      ctx.beginPath();
      ctx.roundRect?.(px-tw/2, py-8, tw, 16, 3) ?? ctx.fillRect(px-tw/2, py-8, tw, 16);
      ctx.fill();
      ctx.fillStyle = '#3a6a2a';
      ctx.fillText('RCA', px, py);
      ctx.restore();
    }
  }
}

// ── SCM pond ─────────────────────────────────────────────────────────────────
function drawSCM(ctx, map, scm) {
  const ring = scm.geometry?.coordinates?.[0];
  if (!ring) return;
  drawPolygonRing(ctx, map, ring, {
    fill: 'rgba(31,107,142,0.75)',
    stroke: '#1a5a7a',
    lineWidth: 1.5,
  });
  // Ripple lines inside
  const cx = ring.reduce((s,p)=>s+p[0],0)/ring.length;
  const cy = ring.reduce((s,p)=>s+p[1],0)/ring.length;
  const [px, py] = project(map, [cx, cy]);
  ctx.save();
  ctx.strokeStyle = 'rgba(100,180,220,0.4)';
  ctx.lineWidth = 0.6;
  for (let r = 3; r < 12; r += 4) {
    ctx.beginPath();
    ctx.arc(px, py - r*0.3, r, 0, Math.PI);
    ctx.stroke();
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 8px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('SCM', px, py + 4);
  ctx.restore();
}

// ── ROS / Play Lawn ──────────────────────────────────────────────────────────
function drawROS(ctx, map, park) {
  const ring = park.geometry?.coordinates?.[0];
  if (!ring) return;
  drawPolygonRing(ctx, map, ring, {
    fill: 'rgba(69,185,124,0.65)',
    stroke: '#2ecc71',
    lineWidth: 1.5,
  });
  const cx = ring.reduce((s,p)=>s+p[0],0)/ring.length;
  const cy = ring.reduce((s,p)=>s+p[1],0)/ring.length;
  const [px, py] = project(map, [cx, cy]);
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 7px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('PLAY', px, py - 4);
  ctx.fillText('LAWN', px, py + 4);
  ctx.restore();
}

// ── Legend ────────────────────────────────────────────────────────────────────
function drawLegend(ctx, siteData, W) {
  if (!siteData) return;
  const items = [];

  // Product-based legend
  if (siteData.countByProduct) {
    const allTH = PRODUCTS.townhomes;
    const allSF = PRODUCTS.singleFamily;
    Object.keys(siteData.countByProduct).forEach(key => {
      const count = siteData.countByProduct[key];
      if (!count) return;
      const th = allTH.find(t => t.key===key);
      const sf = allSF.find(s => s.key===key);
      const def = th || sf;
      if (def) items.push({ color: def.color, label: `${def.label}: ${count}` });
      else items.push({ color: '#888', label: `${key}: ${count}` });
    });
  } else {
    // Legacy
    if (siteData.thLots)  items.push({ color:'#e74c3c', label:`TH: ${siteData.thLots}` });
    if (siteData.sf40Lots) items.push({ color:'#f39c12', label:`40'SF: ${siteData.sf40Lots}` });
    if (siteData.sf50Lots) items.push({ color:'#27ae60', label:`50'SF: ${siteData.sf50Lots}` });
    if (siteData.sf60Lots) items.push({ color:'#2980b9', label:`60'SF: ${siteData.sf60Lots}` });
  }

  items.push({ color: TCA_COLOR, label: `RCA: ${siteData.tcaPct||0}%` });
  items.push({ color: ROS_COLOR, label: `Play Lawn: ${siteData.rosPct||0}%` });
  items.push({ color: SCM_COLOR, label: `SCMs: ${siteData.scmCount||0}` });

  const x = W - 148, lh = 16;
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.90)';
  ctx.strokeStyle = '#cccccc';
  ctx.lineWidth = 1;
  const boxH = items.length * lh + 12;
  ctx.beginPath();
  ctx.rect(x - 8, 6, 144, boxH);
  ctx.fill(); ctx.stroke();

  items.forEach((item, i) => {
    const iy = 14 + i * lh;
    ctx.fillStyle = item.color;
    ctx.fillRect(x, iy, 12, 10);
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 0.5;
    ctx.strokeRect(x, iy, 12, 10);
    ctx.fillStyle = '#222222';
    ctx.font = '10px sans-serif';
    ctx.fillText(item.label, x + 18, iy + 9);
  });
  ctx.restore();
}

// ── Main render function ──────────────────────────────────────────────────────
export function renderSketch(canvas, map, layout, roadNetwork, parcelFeature, hydroData, floodData) {
  if (!canvas || !map) return;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const { lots=[], tcaZones=[], rosParks=[], scms=[] } = layout;

  // 1. Floodplain (behind everything, very faint)
  (floodData?.features || []).forEach(f => {
    drawGeoJSONFeature(ctx, map, f, {
      fill:'rgba(192,57,43,0.08)', stroke:'#c0392b', lineWidth:1.2, dash:[6,4]
    });
  });

  // 1b. Stream buffer polygons: rendered BEFORE roads/lots so they show underneath.
  // Perennial (100' buffer) = teal 40%, intermittent (50') = lighter teal 30%, wetland (25') = green 20%.
  // Each zone gets a McAdams-style label matching the sketch.
  const _labeledStreamTypes = new Set(); // render each label once per stream type
  (layout.streamBuffers || []).forEach(f => {
    const layer = f.properties?._layer;
    const sType = f.properties?._streamType || 'perennial';
    const bufFt = f.properties?.bufFt || 0;
    if (f.properties?.type !== 'stream-buffer') return; // skip raw stream features
    let fillColor, strokeColor;
    if (layer === 'wetland') {
      fillColor = 'rgba(46,139,87,0.20)'; strokeColor = '#2e8b57';
    } else if (f.properties?._source === 'nc-wsws') {
      // NC DEQ Watershed Protection Zone — distinct purple-blue to differentiate from stream buffers
      fillColor = 'rgba(80,60,160,0.25)'; strokeColor = '#503ca0';
    } else if (sType === 'perennial' || bufFt >= 100) {
      fillColor = 'rgba(36,130,130,0.40)'; strokeColor = '#247d80';
    } else {
      fillColor = 'rgba(0,150,150,0.30)'; strokeColor = '#009090';
    }
    drawGeoJSONFeature(ctx, map, f, { fill: fillColor, stroke: strokeColor, lineWidth: 0.8 });

    // Label each stream buffer type once (McAdams sketch style: "PERENNIAL STREAM W/ 100' BUFFER (TYP)")
    const labelKey = layer === 'wetland' ? 'wetland'
      : f.properties?._source === 'nc-wsws' ? `wsws:${f.properties?._wsType || 'unknown'}`
      : sType;
    if (!_labeledStreamTypes.has(labelKey)) {
      _labeledStreamTypes.add(labelKey);
      try {
        const ring = f.geometry?.type === 'Polygon' ? f.geometry.coordinates[0]
          : f.geometry?.type === 'MultiPolygon' ? f.geometry.coordinates[0][0] : null;
        if (ring && ring.length > 0) {
          // Use centroid of ring for label placement
          const cx = ring.reduce((s,p)=>s+p[0],0)/ring.length;
          const cy = ring.reduce((s,p)=>s+p[1],0)/ring.length;
          const [lx, ly] = project(map, [cx, cy]);
          let labelText;
          if (layer === 'wetland') labelText = `WETLAND / ${bufFt}' BUFFER (TYP)`;
          else if (f.properties?._source === 'nc-wsws') {
            const wsType = f.properties?._wsType || 'WS-IV';
            labelText = `WATERSHED PROTECTION ZONE (${wsType})`;
          }
          else if (sType === 'perennial') labelText = `PERENNIAL STREAM W/ 100' BUFFER (TYP)`;
          else if (sType === 'intermittent') labelText = `INTERMITTENT STREAM W/ 50' BUFFER (TYP)`;
          else labelText = `EPHEMERAL STREAM W/ 25' BUFFER (TYP)`;
          ctx.save();
          ctx.fillStyle = strokeColor;
          ctx.font = 'bold 7px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          // White knockout background
          ctx.strokeStyle = 'rgba(255,255,255,0.85)';
          ctx.lineWidth = 3;
          ctx.strokeText(labelText, lx, ly);
          ctx.fillText(labelText, lx, ly);
          ctx.restore();
        }
      } catch (e) {}
    }
  });

  // 2. Parcel fill + black outline
  if (parcelFeature) {
    drawPolygonRing(ctx, map, parcelFeature.geometry.coordinates[0], {
      fill:'rgba(200,200,180,0.15)',
      stroke:'#000000',
      lineWidth:2.5,
    });
  }

  // 3. TCA (stippled green)
  tcaZones.forEach(zone => drawTCA(ctx, map, zone));

  // 4. NHD streams + wetlands
  (hydroData?.features || []).forEach(f => {
    const layer = f.properties?._layer;
    if (layer==='stream')  drawGeoJSONFeature(ctx, map, f, { stroke:'#2471a3', lineWidth:2 });
    if (layer==='wetland') drawGeoJSONFeature(ctx, map, f, { fill:'rgba(30,132,73,0.20)', stroke:'#1e8449', lineWidth:1 });
  });

  // 5. SCM ponds
  scms.forEach(s => drawSCM(ctx, map, s));

  // 6. ROS / Play Lawns
  rosParks.forEach(p => drawROS(ctx, map, p));

  // 7. Roads (drawn over TCA/SCMs so they're visible)
  (roadNetwork?.roads?.features || []).forEach(road => drawRoad(ctx, map, road));

  // 7b. Access-point markers (primary entry + secondary / Fahey Dr connection)
  function drawAccessMarker(lngLat, label, color) {
    if (!lngLat) return;
    const [x, y] = project(map, lngLat);
    // Arrow triangle pointing into the site
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
    // Label
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 8px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y);
    ctx.restore();
  }
  drawAccessMarker(roadNetwork?.entryPoint,     '1', '#1a6b1a');  // primary — dark green
  drawAccessMarker(roadNetwork?.secondaryEntry, '2', '#1a4a8b');  // secondary (Fahey Dr) — blue

  // 8. Lots and buildings
  lots.forEach(lot => {
    if (lot.properties?.isBuildingGroup) {
      drawTHBuilding(ctx, map, lot);
    } else {
      drawSFLot(ctx, map, lot);
    }
  });

  // 9. Legend
  drawLegend(ctx, layout.siteData, canvas.width);
}
