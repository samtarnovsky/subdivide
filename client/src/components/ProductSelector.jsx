/**
 * ProductSelector — Lennar Raleigh Division product mix selector.
 *
 * TH: collection → interior plan + end plan (any plan can be either)
 *     Building size auto-determined by engine (3–7 units, maximizes density)
 * SF: collection → plan selection with real dimensions
 *
 * Plans marked ✦ were designed as end units but any plan can go in either slot.
 */
import React from 'react';
import PRODUCTS from '../data/lennar-products.json';

const ALL_TH = PRODUCTS.townhomes || [];
const ALL_SF = PRODUCTS.singleFamily || [];

function planLabel(plan) {
  const role = plan.typicalRole === 'end' ? ' ❆' : '';
  const sf = plan.sqft ? plan.sqft.toLocaleString() + ' sf' : '';
  const series = plan.series ? ' (' + plan.series + ')' : '';
  return plan.name + series + role + (sf ? '  (' + sf + ')' : '');
}

function buildingFootprint(item, th) {
  if (!th) return null;
  const plans = th.plans || [];
  const intP = plans.find(p => p.name === item.interiorUnitName) || plans[0];
  const endP = item.allInterior ? null
    : (plans.find(p => p.name === item.endUnitName) || plans.find(p => p.typicalRole === 'end') || plans[plans.length-1]);
  if (!intP) return null;
  // Show range for 3-7 unit buildings
  const minW = endP ? (endP.width*2 + intP.width*1).toFixed(0) : (intP.width*3).toFixed(0);
  const maxW = endP ? (endP.width*2 + intP.width*5).toFixed(0) : (intP.width*7).toFixed(0);
  const depth = Math.max(intP.maxDepth, endP ? endP.maxDepth : 0);
  return `${minW}–${maxW}′ bldg (3–7 units) × ${depth}′ deep`;
}

export default function ProductSelector({ selection = [], onChange }) {
  const total = selection.reduce((s, p) => s + (p.pct || 0), 0);
  const valid = Math.round(total) === 100;

  const addProduct = (key, category) => {
    if (selection.find(s => s.productKey === key)) return;
    const remaining = Math.max(0, 100 - total);
    const th = ALL_TH.find(t => t.key === key);
    const sf = ALL_SF.find(s => s.key === key);
    const item = { productKey: key, category, pct: remaining };
    if (th) {
      item.interiorUnitName = th.defaultInterior || th.plans?.[0]?.name;
      item.endUnitName = th.defaultEnd
        || th.plans?.find(p => p.typicalRole === 'end')?.name
        || th.plans?.[th.plans.length - 1]?.name;
      item.allInterior = false;
    }
    if (sf) {
      item.planName = sf.plans?.[0]?.name || null;
    }
    onChange([...selection, item]);
  };

  const removeProduct = key => onChange(selection.filter(s => s.productKey !== key));

  const update = (key, updates) =>
    onChange(selection.map(s => s.productKey === key ? { ...s, ...updates } : s));

  const normalize = () => {
    if (total === 0) return;
    const scale = 100 / total;
    onChange(selection.map((s, i) =>
      i === selection.length - 1
        ? { ...s, pct: Math.max(0, 100 - selection.slice(0,-1).reduce((sum,x) => sum + Math.round((x.pct||0)*scale), 0)) }
        : { ...s, pct: Math.round((s.pct || 0) * scale) }
    ));
  };

  return (
    <div style={S.wrap}>

      {/* Selected products */}
      {selection.map(item => {
        const th = ALL_TH.find(t => t.key === item.productKey);
        const sf = ALL_SF.find(s => s.key === item.productKey);
        const def = th || sf;
        if (!def) return null;
        const footprint = th ? buildingFootprint(item, th) : null;
        const selectedPlan = sf ? (sf.plans?.find(p => p.name === item.planName) || sf.plans?.[0]) : null;

        return (
          <div key={item.productKey} style={S.card}>
            {/* Header */}
            <div style={S.head}>
              <div style={{ ...S.dot, background: def.color }} />
              <span style={S.name}>{def.label}</span>
              {def.rearLoad && <span style={S.rl} title="Rear Load — needs alley">🅁</span>}
              <button style={S.x} onClick={() => removeProduct(item.productKey)}>✕</button>
            </div>

            {/* TH options */}
            {th && (
              <div style={S.opts}>
                <div style={S.row}>
                  <label style={S.lbl}>Interior</label>
                  <select style={S.sel}
                    value={item.interiorUnitName || th.plans?.[0]?.name || ''}
                    onChange={e => update(item.productKey, { interiorUnitName: e.target.value })}>
                    {(th.plans || []).map(p => (
                      <option key={p.name} value={p.name}>{planLabel(p)}</option>
                    ))}
                  </select>
                </div>

                <div style={S.row}>
                  <label style={S.lbl}>End unit</label>
                  <select style={S.sel}
                    value={item.allInterior ? '__same' : (item.endUnitName || '')}
                    onChange={e => update(item.productKey, {
                      allInterior: e.target.value === '__same',
                      endUnitName: e.target.value === '__same' ? null : e.target.value,
                    })}>
                    <option value="__same">Same as interior (all {item.interiorUnitName})</option>
                    {(th.plans || []).map(p => (
                      <option key={p.name} value={p.name}>{planLabel(p)}</option>
                    ))}
                  </select>
                </div>

                {footprint && <div style={S.dim}>{footprint}</div>}
                <div style={S.note}>Building size 3–7 units auto-selected to maximize density</div>
              </div>
            )}

            {/* SF plan picker */}
            {sf && (
              <div style={S.opts}>
                <div style={S.row}>
                  <label style={S.lbl}>Plan</label>
                  <select style={S.sel}
                    value={item.planName || sf.plans?.[0]?.name || ''}
                    onChange={e => update(item.productKey, { planName: e.target.value })}>
                    {(sf.plans || []).map(p => (
                      <option key={p.name} value={p.name}>
                        {p.name}  —  {p.width}′ × {p.maxDepth}′
                      </option>
                    ))}
                  </select>
                </div>
                {selectedPlan && (
                  <div style={S.dim}>
                    {selectedPlan.width}′ × {selectedPlan.maxDepth}′ max  ·  {sf.sqftRange?.[0].toLocaleString()}–{sf.sqftRange?.[1].toLocaleString()} sf
                  </div>
                )}
              </div>
            )}

            {/* % */}
            <div style={S.pctRow}>
              <input type="number" min="0" max="100" step="1"
                value={item.pct || 0}
                onChange={e => update(item.productKey, { pct: Math.max(0, Math.min(100, parseInt(e.target.value)||0)) })}
                style={S.pctIn} />
              <span style={S.pctSfx}>%</span>
            </div>
          </div>
        );
      })}

      {/* Total + normalize */}
      <div style={S.totalRow}>
        <span style={{ color: valid ? '#7ddc7d' : '#e74c3c', fontWeight: 'bold', fontSize: 11 }}>
          {valid ? '✓' : '⚠'} {Math.round(total)}%
        </span>
        {!valid && total > 0 && (
          <button style={S.norm} onClick={normalize}>Normalize</button>
        )}
      </div>

      {/* Add products */}
      <div style={S.addSec}>
        {[
          { title: 'TOWNHOMES',    items: ALL_TH, cat: 'townhome'    },
          { title: 'SINGLE FAMILY',items: ALL_SF, cat: 'singleFamily' },
        ].map(({ title, items, cat }) => {
          const avail = items.filter(p => !selection.find(s => s.productKey === p.key));
          if (!avail.length) return null;
          return (
            <div key={title}>
              <div style={S.addLbl}>{title}</div>
              <div style={S.addGrid}>
                {avail.map(p => (
                  <button key={p.key} style={S.addBtn(p.color)} onClick={() => addProduct(p.key, cat)}>
                    {p.rearLoad ? '🅁 ' : ''}{p.label}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const S = {
  wrap: { display:'flex', flexDirection:'column', gap:4 },
  card: { background:'#0d1a0d', border:'1px solid #2a4a2a', borderRadius:3, padding:'6px 8px' },
  head: { display:'flex', alignItems:'center', gap:5, marginBottom:5 },
  dot:  { width:8, height:8, borderRadius:1, flexShrink:0 },
  name: { flex:1, color:'#ccc', fontSize:11, fontWeight:'bold' },
  rl:   { fontSize:9, color:'#f0c060' },
  x:    { background:'none', border:'none', color:'#666', cursor:'pointer', fontSize:11 },
  opts: { display:'flex', flexDirection:'column', gap:3, marginBottom:4 },
  row:  { display:'flex', alignItems:'center', gap:5 },
  lbl:  { color:'#888', fontSize:9, width:52, flexShrink:0 },
  sel:  { flex:1, background:'#1a2a1a', color:'#ccc', border:'1px solid #2a4a2a', borderRadius:2, fontSize:9, padding:'2px 3px' },
  dim:  { color:'#7aaa7a', fontSize:9, fontFamily:'monospace', paddingLeft:57 },
  note: { color:'#555', fontSize:8, paddingLeft:57, fontStyle:'italic' },
  pctRow: { display:'flex', alignItems:'center', gap:4, marginTop:3 },
  pctIn: { width:48, background:'#1e2e1e', color:'#fff', border:'1px solid #3a5a3a', borderRadius:3, padding:'3px 5px', fontSize:12, textAlign:'right', MozAppearance:'textfield' },
  pctSfx: { color:'#888', fontSize:11 },
  totalRow: { display:'flex', alignItems:'center', justifyContent:'space-between', padding:'2px 4px' },
  norm: { background:'#2a3a1a', color:'#f0c060', border:'1px solid #4a6a2a', borderRadius:2, padding:'2px 8px', cursor:'pointer', fontSize:9 },
  addSec: { borderTop:'1px solid #1a2a1a', paddingTop:5 },
  addLbl: { color:'#3a6a3a', fontSize:9, letterSpacing:1, fontWeight:'bold', marginBottom:3, marginTop:4 },
  addGrid: { display:'flex', flexWrap:'wrap', gap:3 },
  addBtn: c => ({ background:'rgba(0,0,0,0.3)', color:'#ccc', border:`1px solid ${c}50`, borderLeft:`3px solid ${c}`, borderRadius:2, padding:'3px 6px', cursor:'pointer', fontSize:9 }),
};
