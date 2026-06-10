import React from 'react';

const LABELS = ['', 'Poor', 'Fair', 'Good', 'Great', 'Excellent'];

export default function SketchRating({ rating, onChange }) {
  return (
    <div style={styles.container}>
      <div style={styles.header}>SKETCH QUALITY</div>
      <div style={styles.stars}>
        {[1, 2, 3, 4, 5].map(n => (
          <span
            key={n}
            style={{ ...styles.star, color: n <= (rating || 0) ? '#f0b429' : '#2a4a2a' }}
            onClick={() => onChange(n === rating ? 0 : n)}
            title={LABELS[n]}
          >
            ★
          </span>
        ))}
      </div>
      <div style={styles.hint}>
        {rating > 0 ? LABELS[rating] : 'Rate this layout'}
      </div>
    </div>
  );
}

const styles = {
  container: {
    background: '#0d1a0d',
    border: '1px solid #3a5a3a',
    borderRadius: 4,
    padding: '6px 10px',
    fontFamily: 'monospace',
    textAlign: 'center',
  },
  header: {
    color: '#4a7a4a',
    fontSize: 9,
    letterSpacing: 2,
    fontWeight: 'bold',
    marginBottom: 5,
  },
  stars: {
    display: 'flex',
    gap: 2,
    justifyContent: 'center',
  },
  star: {
    fontSize: 24,
    cursor: 'pointer',
    userSelect: 'none',
    lineHeight: 1,
    transition: 'color 0.1s',
  },
  hint: {
    color: '#7ddc7d',
    fontSize: 9,
    marginTop: 4,
    letterSpacing: 1,
    minHeight: 12,
  },
};
