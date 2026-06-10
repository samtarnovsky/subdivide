import React, { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';

const COLS = [
  { key: 'projectName', label: 'Project', width: 140 },
  { key: 'location', label: 'Location', width: 120 },
  { key: 'acreage', label: 'AC', width: 55, fmt: v => v ? parseFloat(v).toFixed(1) : '—' },
  { key: 'totalLots', label: 'Lots', width: 50 },
  { key: 'density', label: 'DU/AC', width: 55, fmt: v => v ? parseFloat(v).toFixed(2) : '—' },
  { key: 'thPct', label: 'TH%', width: 45 },
  { key: 'sf40Pct', label: '40%', width: 45 },
  { key: 'sf50Pct', label: '50%', width: 45 },
  { key: 'sf60Pct', label: '60%', width: 45 },
  { key: 'tcaPct', label: 'TCA%', width: 50 },
  { key: 'rosPct', label: 'ROS%', width: 50 },
  { key: 'scmCount', label: 'SCMs', width: 45 },
  { key: 'engineer', label: 'Engineer', width: 90 },
  { key: 'date', label: 'Date', width: 80 },
];

export default function LibraryTab({ onImportComplete }) {
  const [entries, setEntries] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResults, setImportResults] = useState(null);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('importedAt');
  const [sortDir, setSortDir] = useState(-1);
  const [dragOver, setDragOver] = useState(false);
  const dropRef = useRef();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [libRes, statsRes] = await Promise.all([
        axios.get('/api/library'),
        axios.get('/api/library/stats'),
      ]);
      setEntries(libRes.data);
      setStats(statsRes.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleFiles = async (files) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    setImportResults(null);
    const formData = new FormData();
    Array.from(files).forEach(f => formData.append('files', f));
    try {
      const res = await axios.post('/api/library/import', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setImportResults(res.data.results);
      if (onImportComplete) onImportComplete(res.data.results);
      load();
    } catch (err) {
      setImportResults([{ success: false, error: err.message }]);
    } finally {
      setImporting(false);
    }
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    handleFiles(e.dataTransfer.files);
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this entry?')) return;
    await axios.delete(`/api/library/${id}`);
    load();
  };

  const handleReprocess = async (id) => {
    await axios.post(`/api/library/${id}/reprocess`);
    load();
  };

  const handleExportCSV = () => {
    window.open('/api/library/export/csv', '_blank');
  };

  const handleSort = (key) => {
    if (sortKey === key) setSortDir(d => -d);
    else { setSortKey(key); setSortDir(-1); }
  };

  const filtered = entries
    .filter(e => {
      const q = search.toLowerCase();
      return !q || (e.projectName || '').toLowerCase().includes(q) || (e.location || '').toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const av = a[sortKey] ?? '';
      const bv = b[sortKey] ?? '';
      if (typeof av === 'number') return (av - bv) * sortDir;
      return av.toString().localeCompare(bv.toString()) * sortDir;
    });

  return (
    <div style={styles.container}>
      {/* Header */}
      <div style={styles.header}>
        <span style={styles.title}>📚 SKETCH REFERENCE LIBRARY</span>
        <div style={styles.headerActions}>
          <input
            style={styles.searchInput}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search projects..."
          />
          <button style={styles.btn} onClick={handleExportCSV}>CSV ↓</button>
        </div>
      </div>

      {/* Stats Dashboard */}
      {stats && stats.count > 0 && (
        <div style={styles.statsBar}>
          <Stat label="Projects" value={stats.count} />
          <Stat label="Avg Acres" value={stats.avgAcreage?.toFixed(1)} />
          <Stat label="Avg Density" value={stats.avgDensity?.toFixed(2) + ' du/ac'} />
          <Stat label="Avg Lots" value={Math.round(stats.avgLots)} />
          <Stat label="Avg TCA%" value={stats.avgTcaPct?.toFixed(1) + '%'} />
          <Stat label="Avg ROS%" value={stats.avgRosPct?.toFixed(1) + '%'} />
          <Stat label="Avg SCMs" value={stats.avgScmCount?.toFixed(1)} />
        </div>
      )}

      {/* Drop zone */}
      <div
        ref={dropRef}
        style={{ ...styles.dropZone, ...(dragOver ? styles.dropZoneActive : {}) }}
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        {importing ? (
          <span style={{ color: '#7aacdc' }}>⏳ Importing & extracting with Claude Opus...</span>
        ) : (
          <>
            <span>Drag & drop sketch PDFs here to import</span>
            <label style={styles.browseBtn}>
              Browse Files
              <input type="file" accept=".pdf" multiple onChange={e => handleFiles(e.target.files)} style={{ display: 'none' }} />
            </label>
          </>
        )}
      </div>

      {/* Import Results */}
      {importResults && (
        <div style={styles.importResults}>
          {importResults.map((r, i) => (
            <div key={i} style={{ color: r.success ? '#7ddc7d' : '#e74c3c', fontSize: 11 }}>
              {r.success ? `✓ ${r.name || r.id}` : `✗ ${r.filename}: ${r.error}`}
            </div>
          ))}
        </div>
      )}

      {/* Table */}
      <div style={styles.tableWrapper}>
        {loading && <div style={styles.loading}>Loading...</div>}
        {!loading && filtered.length === 0 && (
          <div style={styles.empty}>No entries yet. Import sketch PDFs to build your library.</div>
        )}
        {filtered.length > 0 && (
          <table style={styles.table}>
            <thead>
              <tr>
                {COLS.map(col => (
                  <th
                    key={col.key}
                    style={{ ...styles.th, width: col.width }}
                    onClick={() => handleSort(col.key)}
                  >
                    {col.label}
                    {sortKey === col.key && <span style={{ marginLeft: 3 }}>{sortDir === -1 ? '▼' : '▲'}</span>}
                  </th>
                ))}
                <th style={styles.th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entry, rowIdx) => (
                <tr key={entry.id} style={{ background: rowIdx % 2 === 0 ? '#111c11' : '#0d160d' }}>
                  {COLS.map(col => (
                    <td key={col.key} style={styles.td}>
                      {col.fmt ? col.fmt(entry[col.key]) : (entry[col.key] ?? '—')}
                    </td>
                  ))}
                  <td style={styles.td}>
                    <button style={styles.actionBtn} onClick={() => handleReprocess(entry.id)} title="Re-extract">↺</button>
                    <button style={{ ...styles.actionBtn, color: '#e74c3c' }} onClick={() => handleDelete(entry.id)} title="Delete">✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div style={{ textAlign: 'center', padding: '0 12px' }}>
      <div style={{ color: '#7ddc7d', fontSize: 13, fontWeight: 'bold' }}>{value ?? '—'}</div>
      <div style={{ color: '#888', fontSize: 9, letterSpacing: 1 }}>{label}</div>
    </div>
  );
}

const styles = {
  container: {
    flex: 1, display: 'flex', flexDirection: 'column', background: '#0d160d', overflow: 'hidden',
  },
  header: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    padding: '10px 16px', background: '#111c11', borderBottom: '1px solid #2a4a2a',
  },
  title: { color: '#7ddc7d', fontWeight: 'bold', fontSize: 14, letterSpacing: 2 },
  headerActions: { display: 'flex', gap: 8, alignItems: 'center' },
  searchInput: {
    background: '#1e2e1e', color: '#fff', border: '1px solid #3a5a3a',
    borderRadius: 3, padding: '4px 8px', fontSize: 11, width: 180,
  },
  btn: {
    background: '#1a3a1a', color: '#7ddc7d', border: '1px solid #3a5a3a',
    borderRadius: 3, padding: '4px 10px', cursor: 'pointer', fontSize: 11,
  },
  statsBar: {
    display: 'flex', alignItems: 'center', padding: '8px 16px',
    background: '#0a130a', borderBottom: '1px solid #1a2a1a',
    flexWrap: 'wrap', gap: 8,
  },
  dropZone: {
    margin: '10px 16px', padding: '14px 16px',
    border: '2px dashed #3a5a3a', borderRadius: 4,
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16,
    color: '#8a9a8a', fontSize: 12, cursor: 'default',
    transition: 'all 0.2s',
  },
  dropZoneActive: { borderColor: '#7ddc7d', background: '#1a2a1a', color: '#7ddc7d' },
  browseBtn: {
    background: '#1a3a1a', color: '#7ddc7d', border: '1px solid #3a5a3a',
    borderRadius: 3, padding: '4px 12px', cursor: 'pointer', fontSize: 11,
  },
  importResults: { padding: '6px 16px', maxHeight: 80, overflowY: 'auto' },
  tableWrapper: { flex: 1, overflowX: 'auto', overflowY: 'auto', padding: '0 8px 16px' },
  loading: { color: '#aaa', padding: 20, textAlign: 'center' },
  empty: { color: '#666', padding: 40, textAlign: 'center', fontSize: 13 },
  table: { borderCollapse: 'collapse', fontSize: 11, whiteSpace: 'nowrap', width: '100%' },
  th: {
    padding: '5px 8px', background: '#162016', color: '#7ddc7d',
    borderBottom: '1px solid #2a4a2a', cursor: 'pointer', textAlign: 'left',
    position: 'sticky', top: 0, userSelect: 'none', fontSize: 10,
  },
  td: { padding: '4px 8px', color: '#ccc', borderBottom: '1px solid #1a2a1a' },
  actionBtn: {
    background: 'none', border: 'none', color: '#7aacdc',
    cursor: 'pointer', fontSize: 13, padding: '0 3px',
  },
};
