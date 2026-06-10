/**
 * RoadContextPanel — displays adjacent road context derived from OSM data.
 * Shows each adjacent road, its OSM classification, access category, and
 * which parcel boundary edge it touches.
 */
import React from 'react';

const CATEGORY_COLOR = {
  ARTERIAL:       '#e05252', // red    — buffer only, no direct access
  COLLECTOR:      '#f0a830', // amber  — preferred entry
  LOCAL:          '#5ab55a', // green  — valid entry
  STUB:           '#7ecfcf', // teal   — stub / future road
  STUB_EXTENSION: '#ff8c00', // orange — mandatory through-connection REQUIRED
};

const CATEGORY_LABEL = {
  ARTERIAL:       'ARTERIAL — buffer only',
  COLLECTOR:      'COLLECTOR — preferred entry',
  LOCAL:          'LOCAL — valid entry',
  STUB:           'STUB — secondary/future',
  STUB_EXTENSION: 'STUB_EXTENSION — REQUIRED',
};

const EDGE_ICON = {
  north: '↑N', south: '↓S', east: '→E', west: '←W', corner: '◎',
};

export default function RoadContextPanel({ adjacentRoads, loading, error }) {
  const s = styles;

  return (
    <div style={s.panel}>
      <div style={s.header}>
        ROAD CONTEXT
        {loading && <span style={s.loading}> ···</span>}
      </div>

      {error && (
        <div style={s.error}>⚠ OSM query failed — geometry heuristics in use<br/><span style={{color:'#888',fontSize:9}}>{error}</span></div>
      )}

      {!loading && !error && adjacentRoads.length === 0 && (
        <div style={s.empty}>No adjacent roads detected</div>
      )}

      {adjacentRoads.map((road, i) => (
        <div key={road.osmId + '-' + i} style={s.row}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={s.name}>{road.name}</span>
            <span style={{ ...s.edge, color: '#aaa' }}>
              {EDGE_ICON[road.edge] || road.edge}
            </span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
            <span style={s.osmClass}>{road.osmClass}</span>
            <span style={{ ...s.badge, background: CATEGORY_COLOR[road.accessCategory] }}>
              {road.accessCategory}
            </span>
          </div>
          <div style={s.sub}>
            {CATEGORY_LABEL[road.accessCategory]} · {road.closestDist}ft away
          </div>
          {road.accessCategory === 'STUB_EXTENSION' && road.incomingBearing != null && (
            <div style={{ ...s.sub, color: '#ff8c00' }}>
              incoming bearing: {Math.round(((road.incomingBearing * 180 / Math.PI) % 360 + 360) % 360)}°
            </div>
          )}
          {road.isMidBoundaryCollector && (
            <div style={{ ...s.primary, color: '#f0a830' }}>→ MID-BOUNDARY ENTRY</div>
          )}
          {i === 0 && !road.isMidBoundaryCollector && (
            <div style={s.primary}>→ PRIMARY ENTRY</div>
          )}
          {i === 1 && adjacentRoads[0]?.accessCategory !== 'ARTERIAL' && (
            <div style={{ ...s.primary, color: '#7ecfcf' }}>→ SECONDARY ENTRY</div>
          )}
        </div>
      ))}
    </div>
  );
}

const styles = {
  panel: {
    background: '#1a1a1a',
    border: '1px solid #333',
    borderRadius: 4,
    padding: '8px 10px',
    marginBottom: 8,
    fontSize: 11,
    fontFamily: 'monospace',
  },
  header: {
    color: '#7ddc7d',
    fontWeight: 'bold',
    fontSize: 10,
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 6,
    borderBottom: '1px solid #333',
    paddingBottom: 4,
  },
  loading: {
    color: '#888',
    fontWeight: 'normal',
  },
  error: {
    color: '#e05252',
    fontSize: 10,
    padding: '4px 0',
  },
  empty: {
    color: '#555',
    fontSize: 10,
    padding: '2px 0',
  },
  row: {
    borderBottom: '1px solid #2a2a2a',
    padding: '5px 0',
    marginBottom: 2,
  },
  name: {
    color: '#e8e8e8',
    fontWeight: 'bold',
    fontSize: 11,
    maxWidth: 160,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  edge: {
    fontSize: 10,
    fontWeight: 'bold',
  },
  osmClass: {
    color: '#888',
    fontSize: 10,
    fontStyle: 'italic',
  },
  badge: {
    color: '#111',
    fontWeight: 'bold',
    fontSize: 9,
    padding: '1px 5px',
    borderRadius: 3,
    letterSpacing: 0.5,
  },
  sub: {
    color: '#555',
    fontSize: 9,
    marginTop: 2,
  },
  primary: {
    color: '#f0a830',
    fontSize: 9,
    fontWeight: 'bold',
    marginTop: 2,
  },
};
