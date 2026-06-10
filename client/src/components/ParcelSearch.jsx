import React, { useState, useRef } from 'react';
import axios from 'axios';
import * as turf from '@turf/turf';

const HISTORY_KEY = 'subdivide_recent_pins';
const MAX_HISTORY = 5;

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch (e) { return []; }
}
function saveToHistory(pins) {
  try {
    var prev = loadHistory();
    var key = pins.join(',');
    prev = [key, ...prev.filter(function(p){ return p !== key; })].slice(0, MAX_HISTORY);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(prev));
  } catch (e) {}
}

export default function ParcelSearch({ onParcelLoaded }) {
  const [input, setInput] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [loadedPins, setLoadedPins] = useState([]);
  const [history, setHistory] = useState(loadHistory);
  const [showHistory, setShowHistory] = useState(false);
  const debounceRef = useRef(null);

  // Parse PIN input — split on comma, semicolon, space, newline
  const parsePins = (val) =>
    val.split(/[,;\s\n]+/).map(p => p.trim()).filter(p => p.length > 4);

  const searchSuggestions = async (q) => {
    const pins = parsePins(q);
    // Only suggest for single PIN input
    if (pins.length !== 1 || q.trim().length < 4) { setSuggestions([]); return; }
    try {
      const res = await axios.get(`/api/parcel/search?q=${encodeURIComponent(pins[0])}`);
      setSuggestions(res.data || []);
    } catch { setSuggestions([]); }
  };

  const handleInput = (e) => {
    const val = e.target.value;
    setInput(val);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => searchSuggestions(val), 400);
  };

  const fetchAndUnion = async (pinsRaw) => {
    const pins = Array.isArray(pinsRaw) ? pinsRaw : parsePins(pinsRaw);
    if (!pins.length) return;
    setLoading(true);
    setError('');
    setSuggestions([]);
    try {
      // Fetch all parcels in parallel
      const results = await Promise.all(
        pins.map(pin =>
          axios.get(`/api/parcel/pin/${encodeURIComponent(pin)}`)
            .then(r => r.data)
            .catch(() => null)
        )
      );
      const valid = results.filter(f => f && f.geometry);
      if (!valid.length) {
        setError('No parcels found for: ' + pins.join(', '));
        setLoading(false);
        return;
      }

      // Union all geometries
      let combined = valid[0];
      for (let i = 1; i < valid.length; i++) {
        try {
          combined = turf.union(combined, valid[i]);
          // Preserve properties from first parcel, add combined acreage
          combined.properties = {
            ...valid[0].properties,
            COMBINED_PINS: pins.join(', '),
            COMBINED_COUNT: valid.length,
          };
        } catch(e) {
          console.warn('Union failed for parcel', i, e.message);
        }
      }

      setLoadedPins(pins);
      saveToHistory(pins);
      setHistory(loadHistory());
      setShowHistory(false);
      onParcelLoaded(combined);
    } catch (err) {
      setError(err.response?.data?.error || 'Error loading parcels');
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') fetchAndUnion(input);
  };

  return (
    <div style={styles.container}>
      <div style={styles.searchRow}>
        <input
          style={styles.input}
          value={input}
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          onFocus={() => setShowHistory(true)}
          onBlur={() => setTimeout(() => setShowHistory(false), 180)}
          placeholder="PIN(s) — separate multiple with commas"
        />
        <button style={styles.btn} onClick={() => fetchAndUnion(input)} disabled={loading || !input}>
          {loading ? '…' : '🔍'}
        </button>
      </div>

      {/* Recent PIN history */}
      {showHistory && history.length > 0 && !suggestions.length && (
        <div style={styles.dropdown}>
          <div style={styles.historyHdr}>Recent</div>
          {history.map((entry, i) => (
            <div key={i} style={styles.suggestion}
              onMouseDown={() => { setInput(entry); fetchAndUnion(entry.split(',')); }}>
              <span style={{ color: '#aaa', fontSize: 9 }}>⏱</span>
              <span style={{ marginLeft: 5 }}>{entry}</span>
            </div>
          ))}
        </div>
      )}

      {loadedPins.length > 1 && (
        <div style={styles.pillRow}>
          {loadedPins.map(pin => (
            <span key={pin} style={styles.pill}>{pin}</span>
          ))}
          <span style={styles.pillCount}>{loadedPins.length} parcels combined</span>
        </div>
      )}

      {error && <div style={styles.error}>{error}</div>}

      {suggestions.length > 0 && (
        <div style={styles.dropdown}>
          {suggestions.map((s, i) => (
            <div key={i} style={styles.suggestion}
              onClick={() => { setInput(s.PIN_NUM); fetchAndUnion([s.PIN_NUM]); }}>
              <b>{s.PIN_NUM}</b>
              {s.SITE_ADDRESS && <span style={{ color:'#aaa', marginLeft:6 }}>{s.SITE_ADDRESS}</span>}
              {s.TOTAL_ACRES && <span style={{ color:'#7ddc7d', marginLeft:6 }}>{parseFloat(s.TOTAL_ACRES).toFixed(1)} ac</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const styles = {
  container: { position:'relative' },
  searchRow: { display:'flex', gap:4 },
  input: {
    flex:1, background:'#1e2e1e', color:'#fff',
    border:'1px solid #3a5a3a', borderRadius:3, padding:'5px 8px', fontSize:11,
  },
  btn: {
    background:'#1a4a1a', color:'#7ddc7d', border:'1px solid #3a6a3a',
    borderRadius:3, padding:'5px 10px', cursor:'pointer', fontSize:13,
  },
  error: { color:'#e74c3c', fontSize:10, marginTop:4 },
  pillRow: { display:'flex', flexWrap:'wrap', gap:3, marginTop:4, alignItems:'center' },
  pill: {
    background:'#1a3a1a', color:'#7ddc7d', border:'1px solid #3a5a3a',
    borderRadius:10, padding:'1px 7px', fontSize:9,
  },
  pillCount: { color:'#666', fontSize:9 },
  dropdown: {
    position:'absolute', top:'100%', left:0, right:0, zIndex:1000,
    background:'#1a2a1a', border:'1px solid #3a5a3a', borderRadius:3,
    maxHeight:180, overflowY:'auto',
  },
  suggestion: {
    padding:'5px 8px', cursor:'pointer', fontSize:11, color:'#fff',
    borderBottom:'1px solid #2a3a2a',
  },
  historyHdr: {
    padding:'3px 8px', fontSize:8, color:'#4a7a4a', letterSpacing:1,
    fontWeight:'bold', borderBottom:'1px solid #2a3a2a',
  },
};
