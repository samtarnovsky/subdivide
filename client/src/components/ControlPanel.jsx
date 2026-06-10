import React, { useState } from 'react';
import ProductSelector from './ProductSelector';

export default function ControlPanel({
  mix, onMixChange,
  productSelection, onProductSelectionChange,
  onGenerateRoads, onGenerateLots,
  onClearLayout,
  onSaveProject, onLoadProject,
  onExportPNG, onExportPDF,
  onUDOUpload,
  udoStandards,
  isGenerating,
  parcelFound,
}) {
  const [showUDO, setShowUDO] = useState(false);
  const [udoLoading, setUdoLoading] = useState(false);

  const total = (mix.thPct || 0) + (mix.sf40Pct || 0) + (mix.sf50Pct || 0) + (mix.sf60Pct || 0);
  const productTotal = (productSelection||[]).reduce((s,p)=>s+(p.pct||0),0);
  const mixValid = Math.round(productTotal) === 100 || total === 100;

  const handlePctChange = (key, val) => {
    const n = parseInt(val) || 0;
    onMixChange({ ...mix, [key]: Math.max(0, Math.min(100, n)) });
  };

  const handleNormalize = () => {
    if (total === 0) return;
    const scale = 100 / total;
    const th  = Math.round((mix.thPct  || 0) * scale);
    const s40 = Math.round((mix.sf40Pct || 0) * scale);
    const s50 = Math.round((mix.sf50Pct || 0) * scale);
    const s60 = 100 - th - s40 - s50;
    onMixChange({ thPct: th, sf40Pct: s40, sf50Pct: s50, sf60Pct: Math.max(0, s60) });
  };

  const handleUDOFile = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setUdoLoading(true);
    try { await onUDOUpload(file); } finally { setUdoLoading(false); }
  };

  return (
    <div style={styles.panel}>
      <div style={styles.header}>⬡ SUBDIVIDE</div>

      {/* Product Mix */}
      <section style={styles.section}>
        <div style={styles.sectionTitle}>PRODUCT MIX</div>
        <ProductSelector
          selection={productSelection || []}
          onChange={onProductSelectionChange}
        />
      </section>

      {/* UDO */}
      <section style={styles.section}>
        <div style={styles.sectionTitle}>
          UDO STANDARDS
          <button style={styles.toggleBtn} onClick={() => setShowUDO(!showUDO)}>{showUDO ? '▲' : '▼'}</button>
        </div>
        {showUDO && (
          <div>
            <label style={styles.fileLabel}>
              {udoLoading ? 'Parsing…' : 'Upload UDO PDF'}
              <input type="file" accept=".pdf" onChange={handleUDOFile} style={{ display:'none' }} />
            </label>
            {udoStandards && (
              <div style={styles.udoGrid}>
                {Object.entries(udoStandards)
                  .filter(([k]) => k !== 'notes' && k !== 'allowedUses')
                  .map(([k, v]) => (
                    <div key={k} style={styles.udoRow}>
                      <span style={styles.udoKey}>{k}</span>
                      <span style={styles.udoVal}>{v ?? '—'}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Generate */}
      <section style={styles.section}>
        <div style={styles.sectionTitle}>GENERATE</div>
        <button style={styles.btn} onClick={onGenerateRoads} disabled={!parcelFound || isGenerating}>
          🛣 Roads
        </button>
        <button style={{ ...styles.btn, ...styles.btnGreen }} onClick={onGenerateLots}
          disabled={!parcelFound || isGenerating || !mixValid}>
          {isGenerating ? '⏳ Generating…' : '🏠 Lots'}
        </button>
        <button style={{ ...styles.btn, background:'#3a2020', color:'#ff8888' }} onClick={onClearLayout}>
          ✕ Clear
        </button>
      </section>

      {/* Project */}
      <section style={styles.section}>
        <div style={styles.sectionTitle}>PROJECT</div>
        <button style={styles.btn} onClick={onSaveProject}>💾 Save</button>
        <button style={styles.btn} onClick={onLoadProject}>📂 Load</button>
      </section>

      {/* Export */}
      <section style={styles.section}>
        <div style={styles.sectionTitle}>EXPORT</div>
        <button style={styles.btn} onClick={onExportPNG}>📷 PNG</button>
        <button style={{ ...styles.btn, background:'#1a2a3a' }} onClick={onExportPDF}>📄 PDF</button>
      </section>
    </div>
  );
}

const styles = {
  panel: {
    width: 220, minWidth: 220,
    background: '#111c11', borderRight: '1px solid #2a4a2a',
    overflowY: 'auto', display: 'flex', flexDirection: 'column',
  },
  header: {
    background: '#1a3a1a', color: '#7ddc7d', fontWeight: 'bold',
    fontSize: 16, letterSpacing: 3, padding: '12px 16px',
    borderBottom: '1px solid #2a5a2a',
  },
  section: { padding: '8px 12px', borderBottom: '1px solid #1e2e1e' },
  sectionTitle: {
    color: '#7ddc7d', fontSize: 10, fontWeight: 'bold', letterSpacing: 2,
    marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6,
  },
  mixRow: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 },
  colorDot: { width: 10, height: 10, borderRadius: 2, flexShrink: 0 },
  mixLabel: { fontSize: 11, color: '#ccc', width: 44, flexShrink: 0 },
  pctInput: {
    width: 52, background: '#1e2e1e', color: '#fff',
    border: '1px solid #3a5a3a', borderRadius: 3,
    padding: '3px 6px', fontSize: 12, textAlign: 'right',
    MozAppearance: 'textfield',
    WebkitAppearance: 'none',
  },
  pctSign: { fontSize: 11, color: '#888' },
  mixFooter: { marginTop: 4, minHeight: 20, display: 'flex', alignItems: 'center' },
  normalizeBtn: {
    background: '#2a3a1a', color: '#f0c060', border: '1px solid #4a6a2a',
    borderRadius: 3, padding: '3px 8px', cursor: 'pointer', fontSize: 10,
  },
  row: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 },
  label: { fontSize: 10, color: '#aaa', flex: 1 },
  numInput: {
    width: 52, background: '#1e2e1e', color: '#fff',
    border: '1px solid #3a5a3a', borderRadius: 3, padding: '3px 6px', fontSize: 11,
  },
  checkRow: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 },
  checkLabel: { fontSize: 10, color: '#ccc' },
  btn: {
    display: 'block', width: '100%', marginBottom: 4,
    background: '#1e3e1e', color: '#ccc', border: '1px solid #3a5a3a',
    borderRadius: 3, padding: '6px 8px', cursor: 'pointer', fontSize: 11, textAlign: 'left',
  },
  btnGreen: { background: '#1a4a1a', color: '#7ddc7d', fontWeight: 'bold' },
  toggleBtn: {
    marginLeft: 'auto', background: 'none', border: 'none',
    color: '#7ddc7d', cursor: 'pointer', fontSize: 10,
  },
  fileLabel: {
    display: 'block', background: '#1a2a3a', color: '#7aacdc',
    border: '1px dashed #3a6a8a', borderRadius: 3, padding: '5px 8px',
    cursor: 'pointer', fontSize: 10, textAlign: 'center', marginBottom: 4,
  },
  udoGrid: { background: '#0d1a0d', borderRadius: 3, padding: 4 },
  udoRow: { display: 'flex', justifyContent: 'space-between', fontSize: 10, padding: '1px 2px' },
  udoKey: { color: '#aaa' },
  udoVal: { color: '#7ddc7d', fontWeight: 'bold' },
};
