import React, { useState } from 'react';

const RULE_GROUPS = [
  {
    label: 'Open Space & TCA',
    keys: [
      { key: 'rules.tca_required_pct',   label: 'TCA Required',          fmt: v => v + '%' },
      { key: 'rules.open_space_pct',     label: 'ROS Required',          fmt: v => v + '%' },
      { key: 'rules.supplemental_open_space_pct', label: 'Supp. Open Space', fmt: v => v + '%' },
      { key: 'rules.non_res_area_pct',   label: 'Non-Res Area',          fmt: v => v + '%' },
      { key: 'rules.play_lawn_min_acres',label: 'Play Lawn Min',         fmt: v => v + ' AC' },
      { key: 'rules.amenity_required_above_units', label: 'Amenity Required >', fmt: v => v + ' units' },
      { key: 'rules.amenity_min_acres',  label: 'Amenity Min Size',      fmt: v => v + ' AC' },
    ]
  },
  {
    label: 'Roads & Access',
    keys: [
      { key: 'rules.road_row.local_ft',           label: 'Local Street ROW',      fmt: v => v + '\'' },
      { key: 'rules.road_row.minor_collector_ft',  label: 'Minor Collector ROW',   fmt: v => v + '\'' },
      { key: 'rules.road_row.major_collector_ft',  label: 'Major Collector ROW',   fmt: v => v + '\'' },
      { key: 'rules.cul_de_sac_max_length_ft',     label: 'Cul-de-Sac Max',       fmt: v => v + ' LF' },
      { key: 'rules.block_length_min_ft',          label: 'Block Length Min',      fmt: v => v + ' LF' },
      { key: 'rules.block_length_max_ft',          label: 'Block Length Max',      fmt: v => v + ' LF' },
    ]
  },
  {
    label: 'Lots & Density',
    keys: [
      { key: 'rules.lot_widths.TH24_ft', label: "24' TH Min Width",  fmt: v => v + '\'' },
      { key: 'rules.lot_widths.SF40_ft', label: "40' SF Min Width",  fmt: v => v + '\'' },
      { key: 'rules.lot_widths.SF50_ft', label: "50' SF Min Width",  fmt: v => v + '\'' },
      { key: 'rules.lot_widths.SF60_ft', label: "60' SF Min Width",  fmt: v => v + '\'' },
      { key: 'rules.max_lot_coverage_pct', label: 'Max Lot Coverage', fmt: v => v + '%' },
      { key: 'rules.max_impervious_pct',   label: 'Max Impervious',   fmt: v => v + '%' },
    ]
  },
  {
    label: 'Buffers',
    keys: [
      { key: 'rules.perimeter_buffer_ft',                  label: 'Perimeter Buffer',  fmt: v => v + '\'' },
      { key: 'rules.buffers_by_adjacency.highway_arterial_ft', label: 'Highway/Arterial', fmt: v => v + '\'' },
      { key: 'rules.buffers_by_adjacency.railroad_ft',     label: 'Railroad',          fmt: v => v + '\'' },
      { key: 'rules.buffers_by_adjacency.commercial_ft',   label: 'Commercial Adj.',   fmt: v => v + '\'' },
      { key: 'rules.buffers_by_adjacency.industrial_ft',   label: 'Industrial Adj.',   fmt: v => v + '\'' },
    ]
  },
  {
    label: 'Stormwater & TIA',
    keys: [
      { key: 'rules.scm_required',       label: 'SCMs Required',    fmt: v => v ? 'Yes' : 'No' },
      { key: 'rules.tia_threshold_units',label: 'TIA Threshold',    fmt: v => '>' + v + ' units' },
    ]
  }
];

function getNestedValue(obj, keyPath) {
  return keyPath.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : null), obj);
}

export default function JurisdictionRules({ rules, municipality, onImportDD }) {
  const [expanded, setExpanded] = useState(true);
  const [showProximity, setShowProximity] = useState(false);

  if (!municipality) return null;

  // Unknown jurisdiction
  if (!rules || !rules.known) {
    return (
      <div style={styles.unknownBox}>
        <div style={styles.unknownIcon}>⚠</div>
        <div style={styles.unknownTitle}>Unknown Jurisdiction</div>
        <div style={styles.unknownMsg}>
          <b>{municipality}</b> is not in the knowledge base.
        </div>
        <div style={styles.unknownSub}>
          Import a DD report or UDO for this jurisdiction to auto-populate rules.
          Rules accumulate automatically over time.
        </div>
        <button style={styles.importBtn} onClick={onImportDD}>
          📄 Import DD Report / UDO
        </button>
      </div>
    );
  }

  const proximityRules = rules.proximity_rules || [];
  const confidence = rules.confidence || 'medium';
  const sourceCount = (rules.source_documents || []).filter(s => s !== 'seed_config').length;

  return (
    <div style={styles.container}>
      {/* Header */}
      <div style={styles.header} onClick={() => setExpanded(!expanded)}>
        <div style={styles.headerLeft}>
          <span style={styles.badge(confidence)}>{confidence.toUpperCase()}</span>
          <span style={styles.muniName}>{rules.municipality || municipality}</span>
        </div>
        <div style={styles.headerRight}>
          {sourceCount > 0 && <span style={styles.sourceTag}>{sourceCount} DD{sourceCount>1?'s':''}</span>}
          <span style={styles.chevron}>{expanded ? '▲' : '▼'}</span>
        </div>
      </div>

      {expanded && (
        <div style={styles.body}>
          {RULE_GROUPS.map(group => {
            const populated = group.keys.filter(k => getNestedValue(rules, k.key) !== null);
            if (populated.length === 0) return null;
            return (
              <div key={group.label} style={styles.group}>
                <div style={styles.groupLabel}>{group.label}</div>
                {populated.map(k => (
                  <div key={k.key} style={styles.ruleRow}>
                    <span style={styles.ruleLabel}>{k.label}</span>
                    <span style={styles.ruleValue}>{k.fmt(getNestedValue(rules, k.key))}</span>
                  </div>
                ))}
              </div>
            );
          })}

          {/* Proximity rules */}
          {proximityRules.length > 0 && (
            <div style={styles.group}>
              <div style={styles.groupLabel} onClick={() => setShowProximity(!showProximity)}>
                Proximity Rules ({proximityRules.length}) {showProximity ? '▲' : '▼'}
              </div>
              {showProximity && proximityRules.map((r, i) => (
                <div key={i} style={styles.proximityRow}>
                  <div style={styles.proximityTrigger}>{r.trigger}</div>
                  <div style={styles.proximityDetail}>
                    {r.buffer_ft ? r.buffer_ft + '\' ' : ''}{r.buffer_type || ''}{r.side ? ' · ' + r.side : ''}
                  </div>
                  {r.notes && <div style={styles.proximityNotes}>{r.notes}</div>}
                </div>
              ))}
            </div>
          )}

          {/* Footer */}
          <div style={styles.footer}>
            {rules.last_updated && (
              <span style={styles.footerText}>
                Updated {new Date(rules.last_updated).toLocaleDateString()}
              </span>
            )}
            {rules.notes && <div style={styles.notesText}>{rules.notes}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  container: {
    background: '#0a1a0a',
    border: '1px solid #2a4a2a',
    borderRadius: 4,
    overflow: 'hidden',
    fontSize: 11,
    fontFamily: 'monospace',
  },
  header: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '6px 10px', background: '#111c11', cursor: 'pointer',
    borderBottom: '1px solid #1a3a1a',
  },
  headerLeft: { display: 'flex', alignItems: 'center', gap: 6 },
  headerRight: { display: 'flex', alignItems: 'center', gap: 6 },
  badge: (conf) => ({
    padding: '1px 5px', borderRadius: 2, fontSize: 9, fontWeight: 'bold',
    background: conf === 'high' ? '#1a4a1a' : conf === 'medium' ? '#3a3a1a' : '#3a1a1a',
    color: conf === 'high' ? '#7ddc7d' : conf === 'medium' ? '#f0c060' : '#e07070',
  }),
  muniName: { color: '#7ddc7d', fontWeight: 'bold', fontSize: 11 },
  sourceTag: { color: '#555', fontSize: 9 },
  chevron: { color: '#3a6a3a', fontSize: 10 },
  body: { padding: '6px 0' },
  group: { padding: '4px 10px', borderBottom: '1px solid #0f1f0f' },
  groupLabel: {
    color: '#3a7a3a', fontSize: 9, letterSpacing: 1, fontWeight: 'bold',
    marginBottom: 3, textTransform: 'uppercase', cursor: 'pointer',
  },
  ruleRow: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '1px 0',
  },
  ruleLabel: { color: '#8a9a8a' },
  ruleValue: { color: '#c8f0c8', fontWeight: 'bold' },
  proximityRow: { padding: '3px 0', borderBottom: '1px solid #0a150a' },
  proximityTrigger: { color: '#f0c060', fontSize: 10, fontWeight: 'bold' },
  proximityDetail: { color: '#aaccaa', fontSize: 10 },
  proximityNotes: { color: '#666', fontSize: 9, fontStyle: 'italic' },
  footer: { padding: '4px 10px' },
  footerText: { color: '#444', fontSize: 9 },
  notesText: { color: '#888', fontSize: 9, marginTop: 2, fontStyle: 'italic' },
  unknownBox: {
    background: '#1a1000', border: '1px solid #3a2a00', borderRadius: 4,
    padding: '10px 12px', textAlign: 'center',
  },
  unknownIcon: { fontSize: 20, color: '#f0c060', marginBottom: 4 },
  unknownTitle: { color: '#f0c060', fontWeight: 'bold', fontSize: 12, marginBottom: 4 },
  unknownMsg: { color: '#ccc', fontSize: 11, marginBottom: 4 },
  unknownSub: { color: '#888', fontSize: 10, lineHeight: 1.4, marginBottom: 8 },
  importBtn: {
    background: '#2a1800', color: '#f0c060', border: '1px solid #4a3800',
    borderRadius: 3, padding: '5px 12px', cursor: 'pointer', fontSize: 11, width: '100%',
  },
};
