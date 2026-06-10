import React from 'react';

export default function SiteDataTable({ siteData, projectName, sanityWarning }) {
  if (!siteData) return null;
  const feelScore = siteData.feelScore || null;

  // Build product breakdown rows from countByProduct (if present)
  const productRows = [];
  if (siteData.countByProduct) {
    Object.entries(siteData.countByProduct).forEach(([key, count]) => {
      if (count) productRows.push([key, `${count} units`]);
    });
  } else {
    if (siteData.thLots)   productRows.push(["Townhomes",   `${siteData.thLots} lots (${siteData.thPct}%)`]);
    if (siteData.sf40Lots) productRows.push(["Single Family", `${siteData.sf40Lots} lots (${siteData.sf40Pct}%)`]);
  }

  const rcaAcres = siteData.rcaAcres || siteData.tcaAcres || '—';
  const rcaPct   = siteData.rcaPct   || siteData.tcaPct   || '—';

  const rows = [
    ['Total Site Area', `${siteData.acreage} AC`],
    ['Total Units', siteData.totalLots],
    ['Gross Density', `${siteData.density} DU/AC`],
    ...productRows,
    ['RCA (Residual)', `${rcaAcres} AC (${rcaPct}%)`],
    ['Play Lawns', `${siteData.rosAcres} AC (${siteData.rosPct}%)`],
    ['SCMs', siteData.scmCount],
    ['Road Length (Est.)', `${siteData.roadLinealFt || '—'} LF`],
  ];

  return (
    <div style={styles.container}>
      <div style={styles.title}>SITE DATA</div>
      {projectName && <div style={styles.subtitle}>{projectName}</div>}
      {sanityWarning && (
        <div style={styles.warning}>⚠ {sanityWarning}</div>
      )}
      <table style={styles.table}>
        <tbody>
          {rows.map(([label, value], i) => (
            <tr key={label} style={{ background: i % 2 === 0 ? '#1e2a1e' : '#162016' }}>
              <td style={styles.label}>{label}</td>
              <td style={styles.value}>{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {feelScore && (
        <div style={styles.scoreSection}>
          <div style={{
            ...styles.scoreHeader,
            color: feelScore.pass ? '#7ddc7d' : '#ffb347',
          }}>
            LAYOUT SCORE: {feelScore.total}/100 {feelScore.pass ? '✓' : '⚠ <75'}
          </div>
          <table style={styles.table}>
            <tbody>
              {Object.entries(feelScore.breakdown).map(([key, c]) => (
                <tr key={key} style={{ background: '#0d1a0d' }}>
                  <td style={styles.scoreLabel}>{c.label}</td>
                  <td style={{
                    ...styles.scoreValue,
                    color: c.score >= c.max * 0.8 ? '#7ddc7d' : c.score >= c.max * 0.5 ? '#ffb347' : '#ff6b6b',
                  }}>
                    {c.score}/{c.max}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {Object.entries(feelScore.breakdown).map(([key, c]) => c.detail ? (
            <div key={key} style={styles.scoreDetail}>{c.detail}</div>
          ) : null)}
        </div>
      )}
      <div style={styles.footer}>CONCEPTUAL — NOT FOR CONSTRUCTION</div>
    </div>
  );
}

const styles = {
  container: {
    background: '#0d1a0d',
    border: '1px solid #3a5a3a',
    borderRadius: 4,
    padding: '8px 10px',
    fontSize: 11,
    fontFamily: 'monospace',
    minWidth: 220,
  },
  title: {
    fontWeight: 'bold',
    fontSize: 12,
    color: '#7ddc7d',
    textAlign: 'center',
    borderBottom: '1px solid #3a5a3a',
    paddingBottom: 4,
    marginBottom: 4,
    letterSpacing: 2,
  },
  subtitle: {
    color: '#aaa',
    textAlign: 'center',
    fontSize: 10,
    marginBottom: 4,
  },
  warning: {
    background: '#3a2000',
    color: '#ffb347',
    padding: '4px 6px',
    borderRadius: 3,
    marginBottom: 4,
    fontSize: 10,
    lineHeight: 1.4,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
  },
  label: {
    color: '#aaccaa',
    padding: '2px 4px',
    whiteSpace: 'nowrap',
  },
  value: {
    color: '#ffffff',
    padding: '2px 4px',
    textAlign: 'right',
    fontWeight: 'bold',
  },
  footer: {
    color: '#666',
    fontSize: 9,
    textAlign: 'center',
    marginTop: 4,
    letterSpacing: 1,
  },
  scoreSection: {
    borderTop: '1px solid #3a5a3a',
    marginTop: 6,
    paddingTop: 4,
  },
  scoreHeader: {
    fontWeight: 'bold',
    fontSize: 11,
    textAlign: 'center',
    marginBottom: 3,
    letterSpacing: 1,
  },
  scoreLabel: {
    color: '#99bb99',
    padding: '1px 4px',
    fontSize: 10,
  },
  scoreValue: {
    padding: '1px 4px',
    textAlign: 'right',
    fontWeight: 'bold',
    fontSize: 10,
    whiteSpace: 'nowrap',
  },
  scoreDetail: {
    color: '#778877',
    fontSize: 9,
    padding: '0 4px',
    lineHeight: 1.4,
  },
};
