import React, { useState, useRef, useCallback, useEffect } from 'react';
import axios from 'axios';
import * as turf from '@turf/turf';
import ControlPanel from './components/ControlPanel';
import SketchCanvas from './components/SketchCanvas';
import SiteDataTable from './components/SiteDataTable';
import LibraryTab from './components/LibraryTab';
import ParcelSearch from './components/ParcelSearch';
import { generateRoadNetwork, estimateRoadLengthFt } from './utils/roadNetwork';
import { scoreLayout, computeTheoreticalMax } from './utils/layoutScore';
import { generateLayout } from './utils/lotLayout';
import { analyzeElevation, findEntryPoint } from './utils/elevationAnalysis';
import { hydroToExclusionZones } from './components/HydroLayers';
import { fetchRoadContext } from './utils/roadContext';
import JurisdictionRules from './components/JurisdictionRules';
import ProductSelector from './components/ProductSelector';
import RoadContextPanel from './components/RoadContextPanel';
import SketchRating from './components/SketchRating';
import { captureDecisions } from './utils/decisionCapture';

const DEFAULT_MIX = { thPct: 30, sf40Pct: 29, sf50Pct: 25, sf60Pct: 16 };
const DEFAULT_PRODUCT_SELECTION = [
  { productKey:'Emory',   category:'townhome',    pct:25, allInterior:false, interiorUnitName:'Dawson', endUnitName:'Delaney'  },
  { productKey:'Fulton',  category:'townhome',    pct:19, allInterior:false, interiorUnitName:'Bailey', endUnitName:'Caroline' },
  { productKey:'Carolina',category:'singleFamily',pct:36, planName:'McHenry' },
  { productKey:'Highland',category:'singleFamily',pct:20, planName:'Clifton' },
];
const DEFAULT_ROAD_OPTIONS = { loopCount: 2, spineOffset: 0.40, addCulDeSacs: false, smooth: true, tension: 0.35 };

export default function App() {
  const [activeTab, setActiveTab] = useState('sketch'); // 'sketch' | 'library'
  const [parcelFeature, setParcelFeature] = useState(null);
  const [roadNetwork, setRoadNetwork] = useState(null);
  const [layout, setLayout] = useState(null);
  const [mix, setMix] = useState(DEFAULT_MIX);
  const [productSelection, setProductSelection] = useState(DEFAULT_PRODUCT_SELECTION);
  const [roadOptions, setRoadOptions] = useState(DEFAULT_ROAD_OPTIONS);
  const [udoStandards, setUdoStandards] = useState(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [sanityWarning, setSanityWarning] = useState(null);
  const [similarProjects, setSimilarProjects] = useState([]);
  const [mapInstance, setMapInstance] = useState(null);
  const [showProjects, setShowProjects] = useState(false);
  const [savedProjects, setSavedProjects] = useState([]);
  const [elevationGrid, setElevationGrid] = useState(null);
  const [hydroData, setHydroData] = useState(null);      // NHD streams + wetlands
  const [floodData, setFloodData] = useState(null);      // FEMA 100yr floodplain
  const [jurisdictionData, setJurisdictionData] = useState(null); // cached UDO standards
  const [decisions, setDecisions] = useState(null);      // geometric decision capture
  const [sketchRating, setSketchRating] = useState(0);   // 1-5 training label
  const [adjacentRoads, setAdjacentRoads] = useState([]); // OSM road context
  const [roadContextLoading, setRoadContextLoading] = useState(false);
  const [roadContextError, setRoadContextError] = useState(null);

  const canvasRef = useRef(null);

  // ── Parcel loaded ──────────────────────────────────────────────────────────
  const handleParcelLoaded = useCallback(async (feature) => {
    setParcelFeature(feature);
    setRoadNetwork(null);
    setLayout(null);
    setSanityWarning(null);
    setElevationGrid(null);
    setHydroData(null);
    setFloodData(null);
    setJurisdictionData(null);
    setAdjacentRoads([]);
    setRoadContextError(null);

    // Fetch OSM road context immediately — this is a foundational data layer
    // that all subsequent layout decisions depend on.
    setRoadContextLoading(true);
    fetchRoadContext(feature)
      .then(result => {
        setAdjacentRoads(result.adjacentRoads || []);
        if (result.error) setRoadContextError(result.error);
        console.log('[App] Road context:', (result.adjacentRoads || []).length, 'adjacent roads');
      })
      .catch(err => {
        setRoadContextError(err.message);
        console.warn('[App] Road context fetch failed:', err.message);
      })
      .finally(() => setRoadContextLoading(false));

    // Pan/zoom map to parcel
    if (mapInstance && feature) {
      const bbox = turf.bbox(feature);
      mapInstance.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { padding: [40, 40] });
    }

    // Derive jurisdiction name early — needed for both NHD municipal lookup and UDO rules
    const planJurisdiction = feature.properties?.PLANNING_JURISDICTION;
    // CRITICAL: AP = Apex NC (NOT Wake County NC)
    const jurName = planJurisdiction === 'AP' ? 'Apex NC' :
                    planJurisdiction === 'DU' ? 'Durham NC' :
                    planJurisdiction === 'CA' ? 'Chatham County NC' :
                    planJurisdiction === 'JO' ? 'Johnston County NC' :
                    'Wake County NC'; // default for WA / unrecognized codes

    // Fetch NHD streams/wetlands + FEMA floodplain in parallel
    // Pass municipality (first word of jurName, lowercased) so the server can
    // supplement NHD with higher-resolution municipal watershed overlay data.
    const bbox = turf.bbox(feature);
    const bboxStr = bbox.join(',');
    const municipalityKey = jurName.split(' ')[0].toLowerCase(); // 'apex', 'raleigh', 'durham', etc.
    Promise.allSettled([
      axios.get(`/api/nhd/features?bbox=${bboxStr}&municipality=${encodeURIComponent(municipalityKey)}`),
      axios.get(`/api/fema/floodplain?bbox=${bboxStr}`),
    ]).then(([nhdR, femaR]) => {
      if (nhdR.status === 'fulfilled') {
        setHydroData(nhdR.value.data);
        console.log('NHD loaded:', (nhdR.value.data.features||[]).length, 'features');
      }
      if (femaR.status === 'fulfilled') {
        setFloodData(femaR.value.data);
        console.log('FEMA loaded:', (femaR.value.data.features||[]).length, 'floodplain features');
      }
    }).catch(e => console.warn('Hydro fetch:', e.message));

    setJurisdictionData({ municipality: jurName }); // show loading state
    axios.get(`/api/jrules/${encodeURIComponent(jurName)}`)
      .then(r => {
        setJurisdictionData(r.data);
        console.log('Jurisdiction rules:', r.data.known ? '✓ ' + jurName : '⚠ Unknown — ' + jurName);

        // Auto-populate UDO standards from jurisdiction config
        if (r.data.known && r.data.rules) {
          const jr = r.data.rules;
          setUdoStandards(prev => ({
            // Don't overwrite values already set from a manual UDO PDF upload
            frontSetback:    prev?.frontSetback    || null,
            rearSetback:     prev?.rearSetback     || null,
            sideSetback:     prev?.sideSetback     || null,
            // Jurisdiction-level constraints
            perimeterBufferFt: jr.perimeter_buffer_ft || 30,
            rcaPct:            jr.tca_required_pct    || jr.rca_pct || 22,
            maxImperviousPct:  jr.max_impervious_pct  || 24,
            roadRowLocalFt:    jr.road_row?.local_ft  || 50,
            roadRowCollectorFt:jr.road_row?.minor_collector_ft || 60,
            openSpacePct:      jr.open_space_pct      || 3.5,
            tiaThresholdUnits: jr.tia_threshold_units || 100,
            // Buffer rules for adjacency context
            buffers:           jr.buffers_by_adjacency || {},
            // Source
            _source: 'jurisdiction:' + jurName,
          }));
          console.log('UDO standards populated from', jurName,
            '— RCA:', jr.tca_required_pct || jr.rca_pct, '%, Buffer:', jr.perimeter_buffer_ft, 'ft');
        }
      })
      .catch(e => {
        setJurisdictionData({ known: false, municipality: jurName });
        console.warn('Jurisdiction rules load error:', e.message);
      });

    // Fetch elevation data and run analysis
    try {
      const res = await axios.post('/api/elevation', { bounds: bbox, gridSize: 6 });
      const analyzed = analyzeElevation(res.data, feature);
      const gridWithAnalysis = analyzed
        ? Object.assign({}, res.data, analyzed, { _analyzed: true })
        : res.data;
      setElevationGrid(gridWithAnalysis);
      console.log('Elevation grid loaded:', res.data.grid.length, 'points',
        analyzed ? '— stream corridor: ' + (analyzed.streamCorridor||[]).length + ' pts' : '');
    } catch (e) {
      console.warn('Elevation fetch failed, using fallback placement:', e.message);
    }
  }, [mapInstance]);

  // ── Generate Roads ─────────────────────────────────────────────────────────
  const handleGenerateRoads = useCallback(() => {
    if (!parcelFeature) return;
    setIsGenerating(true);
    try {
      const network = generateRoadNetwork(parcelFeature, roadOptions, elevationGrid, adjacentRoads, hydroData);
      setRoadNetwork(network);
      setLayout(null);
    } catch (err) {
      console.error('Road generation error:', err);
    } finally {
      setIsGenerating(false);
    }
  }, [parcelFeature, roadOptions, elevationGrid, adjacentRoads, hydroData]);

  // ── Generate Lots ──────────────────────────────────────────────────────────
  const handleGenerateLots = useCallback(async () => {
    if (!parcelFeature) return;
    setIsGenerating(true);
    try {
      // Ensure roads exist
      let network = roadNetwork;
      if (!network) {
        network = generateRoadNetwork(parcelFeature, roadOptions, elevationGrid, adjacentRoads, hydroData);
        setRoadNetwork(network);
      }

      // Merge NHD stream/wetland buffers as hard exclusions.
      // Floodplain is visual-only — it may cover the whole parcel and would block all lots.
      let gridForLayout = elevationGrid;
      if (hydroData) {
        const hydroExcl = hydroToExclusionZones(hydroData, null, parcelFeature);
        if (gridForLayout) {
          // Attach hydro exclusion polygon + raw hydroData so SCM logic can intersect streams
          gridForLayout = Object.assign({}, gridForLayout, {
            exclusionPolygon: hydroExcl || gridForLayout.exclusionPolygon,
            _hydroData: hydroData,
          });
        } else {
          // No elevation grid — still attach hydroData so stream-buffer polygons
          // (municipal zones, NC WSWS) are clipped + rendered in lotLayout.
          gridForLayout = { _analyzed: true, exclusionPolygon: hydroExcl || null, _hydroData: hydroData };
        }
      }
      const result = generateLayout(parcelFeature, network, mix, udoStandards || {}, gridForLayout, productSelection);

      // Estimate road length
      const roadLF = estimateRoadLengthFt(network);
      result.siteData.roadLinealFt = roadLF;
      result.siteData.projectName = projectName;

      // ── Feel scoring ─────────────────────────────────────────────────────
      // Theoretical max: road-frontage based (more realistic than area/sqft).
      // Area-based over-estimates by 3–5× because lots only go on road faces,
      // not in every square foot of netDev.
      // Formula: total non-cul-de-sac road length × 2 sides × 65% usability / avg lot width
      const avgLotWidthFt = (function () {
        const ps = productSelection || [];
        if (!ps.length) return 30;
        let wSum = 0, pSum = 0;
        ps.forEach(p => {
          const pct = p.pct || 0;
          // TH products: ~24ft unit width × 4-5 units per building ≈ building ~28ft effective frontage
          const w = p.category === 'townhome' ? 28 : 30; // Stirling/Atlas SF ≈ 29.5ft
          wSum += w * pct; pSum += pct;
        });
        return pSum > 0 ? wSum / pSum : 30;
      })();
      const theoreticalMax = (function () {
        const roads = network?.roads?.features || [];
        const M_PER_FT_LOCAL = 0.3048;
        let roadLenFt = 0;
        roads.forEach(r => {
          if (r.properties?.type === 'culdesac') return;
          try { roadLenFt += turf.length(r, { units: 'meters' }) / M_PER_FT_LOCAL; } catch(e) {}
        });
        if (roadLenFt > 0) {
          // 2 sides, 65% usable frontage (stream buffers, corners, setbacks reduce usable %)
          return Math.max(1, Math.floor(roadLenFt * 2 * 0.65 / avgLotWidthFt));
        }
        // fallback to area-based
        const avgLotSqFt = Math.round(
          ((mix?.thPct   || 0) / 100) * 1800 + ((mix?.sf40Pct || 0) / 100) * 3200 +
          ((mix?.sf50Pct || 0) / 100) * 4200 + ((mix?.sf60Pct || 0) / 100) * 5200
        ) || 2500;
        return computeTheoreticalMax(network?.netDev, avgLotSqFt);
      })();
      const excl = gridForLayout?.exclusionPolygon || null;
      // Ensure excl polygon always has label properties for scoring.
      // The polygon may come from elevation analysis (no stream labels) or
      // from HydroLayers (already labeled). Patch defensively so the labels
      // criterion always evaluates correctly.
      if (excl) {
        if (!excl.properties) excl.properties = {};
        if (!excl.properties._layer) excl.properties._layer = 'exclusion';
        if (!excl.properties.label)  excl.properties.label  = 'Site Constraint Buffer';
        if (!excl.properties.type)   excl.properties.type   = 'exclusion';
      }

      // ── Adjust theoretical max for constrained sites ─────────────────────
      // Use road-frontage-based exclusion:
      //   • For each road segment midpoint, check if it falls inside the raw exclusion
      //     polygon (no buffer — avoids turf.buffer on complex multi-vertex polygons which
      //     can freeze the browser).
      //   • Road inside the exclusion zone = that face CANNOT have lots (both sides blocked).
      //   • Apply a 2× correction on blocked length to account for road segments that are
      //     adjacent to (but not inside) the exclusion: those faces are also impacted.
      //   • Correctly handles Billy Mills-style sites where stream buffers run along most
      //     of the road network yet cover only a small fraction of total parcel area.
      let adjTheoMax = theoreticalMax;
      if (excl) {
        try {
          const roadFeatsForMax = network?.roads?.features || [];
          if (roadFeatsForMax.length > 0) {
            // Simplify excl before buffering — stream buffer polygons can have 500+ vertices
            // from union/clip operations; simplifying to ~0.0003° (~33m ≈ 110ft tolerance)
            // drops them to ~20-30 vertices, making turf.buffer safe to call.
            let exclSimple = excl;
            try { exclSimple = turf.simplify(excl, { tolerance: 0.0003, highQuality: false }) || excl; } catch(e) {}
            // Buffer by 100ft: lots extend ~42ft setback + ~90ft depth = ~132ft from road CL.
            // Any road face whose 100ft zone overlaps the exclusion is likely fully blocked.
            let exclBuf = null;
            try { exclBuf = turf.buffer(exclSimple, 100 * 0.3048, { units: 'meters' }); } catch(e) {}
            if (exclBuf) {
              let blockedLenFt = 0;
              let totalLenFt   = 0;
              roadFeatsForMax.forEach(r => {
                if (r.properties?.type === 'culdesac') return;
                try {
                  const coords = r.geometry.coordinates;
                  for (let i = 0; i < coords.length - 1; i++) {
                    const dx = coords[i+1][0] - coords[i][0];
                    const dy = coords[i+1][1] - coords[i][1];
                    const segLenFt = Math.sqrt(dx*dx + dy*dy) * 111320 / 0.3048;
                    const mid = turf.point([
                      (coords[i][0] + coords[i+1][0]) / 2,
                      (coords[i][1] + coords[i+1][1]) / 2
                    ]);
                    totalLenFt += segLenFt;
                    if (turf.booleanPointInPolygon(mid, exclBuf)) blockedLenFt += segLenFt;
                  }
                } catch(e) {}
              });
              if (totalLenFt > 0) {
                const usableFrac = Math.max(0.05, (totalLenFt - blockedLenFt) / totalLenFt);
                // Apply 0.93 edge-effect correction: road segments adjacent to (but not
                // inside) the 100ft buffer also lose one lot face due to corner setbacks,
                // turning aprons, and parcel boundary proximity. This brings the theoretical
                // max in line with what is actually achievable on constrained stream-buffer sites.
                adjTheoMax = Math.max(1, Math.floor(theoreticalMax * usableFrac * 0.93));
              }
            }
          } else if (parcelFeature) {
            // Fallback: area-based adjustment
            const exclArea   = turf.area(excl);
            const parcelArea = turf.area(parcelFeature);
            const exclFrac   = Math.min(0.95, exclArea / parcelArea);
            if (exclFrac > 0.1) adjTheoMax = Math.max(1, Math.floor(theoreticalMax * (1 - exclFrac)));
          }
        } catch(e) {
          // If anything fails, fall back to unadjusted
        }
      }

      // Pass netDev as corridor reference for curvature scoring.
      // Do NOT fall back to parcelFeature — the parcel boundary has near-zero curvature
      // vs a smoothed spine, which gives a ratio >> 1.2 and zeroes out the score.
      // When netDev is null, layoutScore.js applies an 8/6 heuristic instead.
      const corridorRef = network?.netDev || null;
      const feelScore = scoreLayout(result.lots, network?.roads, corridorRef, excl, adjTheoMax, adjacentRoads, result.streamBuffers);
      result.siteData.feelScore = feelScore;
      if (!feelScore.pass) {
        console.warn('[App] Layout score ' + feelScore.total + '/100 — below 75 threshold.');
      }

      setLayout(result);
      setSketchRating(0); // reset rating for new layout

      // Capture geometric decisions (instrumentation — no layout logic changed)
      const dec = captureDecisions(parcelFeature, network, result);
      setDecisions(dec);
      if (dec) console.log('Decisions captured:', dec);

      // Check library similarity + sanity
      try {
        const simRes = await axios.post('/api/library/similar', {
          acreage: parseFloat(result.siteData.acreage),
          totalLots: result.siteData.totalLots,
          density: parseFloat(result.siteData.density),
          thPct: result.siteData.thPct,
          sf40Pct: result.siteData.sf40Pct,
          sf50Pct: result.siteData.sf50Pct,
          sf60Pct: result.siteData.sf60Pct,
          tcaPct: parseFloat(result.siteData.tcaPct),
        });
        setSimilarProjects(simRes.data.similar || []);
        setSanityWarning(simRes.data.sanityWarning || null);
      } catch {}

    } catch (err) {
      console.error('Lot generation error:', err);
    } finally {
      setIsGenerating(false);
    }
  }, [parcelFeature, roadNetwork, roadOptions, mix, productSelection, udoStandards, projectName, elevationGrid, hydroData, adjacentRoads]);

  // ── Clear Layout ───────────────────────────────────────────────────────────
  const handleClear = useCallback(() => {
    setRoadNetwork(null);
    setLayout(null);
    setSanityWarning(null);
    setSimilarProjects([]);
    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext('2d');
      ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    }
  }, []);

  // ── UDO Upload ─────────────────────────────────────────────────────────────
  const handleUDOUpload = useCallback(async (file) => {
    const formData = new FormData();
    formData.append('pdf', file);
    const res = await axios.post('/api/udo/parse', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    setUdoStandards(res.data);
  }, []);

  // ── Save Project ───────────────────────────────────────────────────────────
  const handleSaveProject = useCallback(async () => {
    const name = projectName || window.prompt('Project name:', 'New Project');
    if (!name) return;
    setProjectName(name);
    const payload = {
      name,
      parcelFeature,
      roadOptions,
      mix,
      udoStandards,
      siteData: layout?.siteData,
      acreage: layout?.siteData?.acreage,
      decisions,
      rating: sketchRating,
    };
    try {
      const res = await axios.post('/api/projects', payload);
      alert(`Saved as project ${res.data.id.slice(0, 8)}`);
    } catch (err) {
      alert('Save failed: ' + err.message);
    }
  }, [parcelFeature, roadOptions, mix, udoStandards, layout, projectName]);

  // ── Load Project ───────────────────────────────────────────────────────────
  const handleLoadProject = useCallback(async () => {
    try {
      const res = await axios.get('/api/projects');
      setSavedProjects(res.data);
      setShowProjects(true);
    } catch (err) {
      alert('Load failed: ' + err.message);
    }
  }, []);

  const loadProject = useCallback(async (id) => {
    const res = await axios.get(`/api/projects/${id}`);
    const p = res.data;
    if (p.parcelFeature) setParcelFeature(p.parcelFeature);
    if (p.roadOptions) setRoadOptions(p.roadOptions);
    if (p.mix) setMix(p.mix);
    if (p.udoStandards) setUdoStandards(p.udoStandards);
    if (p.name) setProjectName(p.name);
    setLayout(null);
    setRoadNetwork(null);
    setShowProjects(false);
  }, []);

  // ── Export PNG ─────────────────────────────────────────────────────────────
  const handleExportPNG = useCallback(() => {
    if (!canvasRef.current) return;
    const link = document.createElement('a');
    link.download = `${projectName || 'sketch'}.png`;
    link.href = canvasRef.current.toDataURL('image/png');
    link.click();
  }, [projectName]);

  // ── Export PDF ─────────────────────────────────────────────────────────────
  const handleExportPDF = useCallback(async () => {
    if (!layout?.siteData) { alert('Generate lots first.'); return; }
    const pngDataUrl = canvasRef.current ? canvasRef.current.toDataURL('image/png') : null;
    try {
      const res = await axios.post('/api/export/pdf', {
        siteData: { ...layout.siteData, projectName },
        pngDataUrl,
      }, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${projectName || 'sketch'}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert('PDF export failed: ' + err.message);
    }
  }, [layout, projectName]);

  // ── Debug auto-load: ?debug=billymills ─────────────────────────────────────
  // Navigate to /?debug=billymills to auto-load the Billy Mills test parcel + generate roads
  const _debugGenerated = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('debug') !== 'billymills') return;
    const PINS = ['0731366481', '0731371492'];
    Promise.all(PINS.map(pin => axios.get(`/api/parcel/pin/${pin}`).then(r => r.data)))
      .then(features => {
        let combined = features[0];
        for (let i = 1; i < features.length; i++) {
          try { combined = turf.union(combined, features[i]); } catch (e) {}
        }
        combined.properties = { ...features[0].properties };
        handleParcelLoaded(combined);
      })
      .catch(e => console.error('[debug] parcel load failed:', e.message));
  }, []); // eslint-disable-line

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('debug') !== 'billymills') return;
    if (!parcelFeature || roadContextLoading || _debugGenerated.current) return;
    _debugGenerated.current = true;
    const t = setTimeout(() => handleGenerateRoads(), 400);
    return () => clearTimeout(t);
  }, [parcelFeature, roadContextLoading]); // eslint-disable-line

  return (
    <div style={styles.root}>
      {/* Top bar */}
      <div style={styles.topBar}>
        <div style={styles.tabs}>
          <button style={{ ...styles.tab, ...(activeTab === 'sketch' ? styles.tabActive : {}) }}
            onClick={() => setActiveTab('sketch')}>
            📐 Sketch
          </button>
          <button style={{ ...styles.tab, ...(activeTab === 'library' ? styles.tabActive : {}) }}
            onClick={() => setActiveTab('library')}>
            📚 Library
          </button>
        </div>
        <div style={styles.topCenter}>
          {activeTab === 'sketch' && (
            <>
              <ParcelSearch onParcelLoaded={handleParcelLoaded} />
              <input
                style={styles.nameInput}
                value={projectName}
                onChange={e => setProjectName(e.target.value)}
                placeholder="Project name..."
              />
            </>
          )}
        </div>
        <div style={styles.topRight}>
          {similarProjects.length > 0 && (
            <div style={styles.similarBadge} title={similarProjects.map(s => s.projectName || s.id).join(', ')}>
              📊 {similarProjects.length} similar refs
            </div>
          )}
          <span style={styles.brand}>SUBDIVIDE v1.0</span>
        </div>
      </div>

      {/* Main content */}
      <div style={styles.main}>
        {activeTab === 'sketch' ? (
          <>
            <ControlPanel
              mix={mix} onMixChange={setMix}
              productSelection={productSelection}
              onProductSelectionChange={setProductSelection}
              roadOptions={roadOptions} onRoadOptionsChange={setRoadOptions}
              onGenerateRoads={handleGenerateRoads}
              onGenerateLots={handleGenerateLots}
              onClearLayout={handleClear}
              onSaveProject={handleSaveProject}
              onLoadProject={handleLoadProject}
              onExportPNG={handleExportPNG}
              onExportPDF={handleExportPDF}
              onUDOUpload={handleUDOUpload}
              udoStandards={udoStandards}
              isGenerating={isGenerating}
              parcelFound={!!parcelFeature}
            />

            <div style={styles.canvasArea}>
              <SketchCanvas
                parcelFeature={parcelFeature}
                layout={layout}
                roadNetwork={roadNetwork}
                onCanvasReady={canvas => { canvasRef.current = canvas; }}
                onMapReady={setMapInstance}
                hydroData={hydroData}
                floodData={floodData}
              />
            </div>

            {(parcelFeature || adjacentRoads.length > 0 || roadContextLoading || layout?.siteData || jurisdictionData) && (
              <div style={styles.siteDataPanel}>
                {(parcelFeature || roadContextLoading || adjacentRoads.length > 0) && (
                  <RoadContextPanel
                    adjacentRoads={adjacentRoads}
                    loading={roadContextLoading}
                    error={roadContextError}
                  />
                )}
                {jurisdictionData && (
                  <JurisdictionRules
                    rules={jurisdictionData}
                    municipality={jurisdictionData.municipality}
                    onImportDD={() => setActiveTab('library')}
                  />
                )}
                {layout?.siteData && (
                  <SiteDataTable
                    siteData={layout.siteData}
                    projectName={projectName}
                    sanityWarning={sanityWarning}
                  />
                )}
                {layout?.siteData && (
                  <>
                    <SketchRating rating={sketchRating} onChange={setSketchRating} />
                    <button
                      style={styles.saveLibBtn}
                      onClick={async () => {
                        try {
                          await axios.post('/api/library/sketch', {
                            projectName: projectName || 'Untitled',
                            siteData: layout.siteData,
                            decisions,
                            rating: sketchRating,
                          });
                          alert('Saved to library ✓');
                        } catch (err) {
                          alert('Library save failed: ' + err.message);
                        }
                      }}
                    >
                      📚 Save to Library
                    </button>
                  </>
                )}
                {similarProjects.length > 0 && (
                  <div style={styles.similarPanel}>
                    <div style={styles.similarTitle}>CALIBRATION REFERENCES</div>
                    {similarProjects.map(s => (
                      <div key={s.id} style={styles.similarEntry}>
                        <div style={{ color: '#7ddc7d', fontWeight: 'bold', fontSize: 11 }}>
                          {s.projectName || s.filename || s.id.slice(0, 8)}
                        </div>
                        <div style={{ color: '#aaa', fontSize: 10 }}>
                          {s.acreage ? `${parseFloat(s.acreage).toFixed(1)} AC` : ''}{s.density ? ` · ${parseFloat(s.density).toFixed(2)} du/ac` : ''}
                          {s.totalLots ? ` · ${s.totalLots} lots` : ''}
                        </div>
                        <div style={{ color: '#555', fontSize: 9 }}>
                          Similarity: {(s.similarity * 100).toFixed(0)}%
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

          </>
        ) : (
          <LibraryTab />
        )}
      </div>

      {/* Load Project Modal */}
      {showProjects && (
        <div style={styles.modal}>
          <div style={styles.modalBox}>
            <div style={styles.modalTitle}>Load Project</div>
            {savedProjects.length === 0 && <div style={{ color: '#aaa', padding: 16 }}>No saved projects.</div>}
            {savedProjects.map(p => (
              <div key={p.id} style={styles.projectRow} onClick={() => loadProject(p.id)}>
                <b>{p.name}</b>
                <span style={{ color: '#aaa', fontSize: 10, marginLeft: 8 }}>
                  {p.acreage ? `${p.acreage} AC · ` : ''}{new Date(p.updatedAt).toLocaleDateString()}
                </span>
              </div>
            ))}
            <button style={{ ...styles.tab, marginTop: 8 }} onClick={() => setShowProjects(false)}>✕ Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

const styles = {
  root: { display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden', background: '#0d160d' },
  topBar: {
    display: 'flex', alignItems: 'center', gap: 12,
    padding: '6px 12px', background: '#111c11', borderBottom: '1px solid #2a4a2a',
    minHeight: 46, flexShrink: 0,
  },
  tabs: { display: 'flex', gap: 4 },
  tab: {
    background: '#1a2a1a', color: '#aaa', border: '1px solid #2a4a2a',
    borderRadius: 3, padding: '4px 12px', cursor: 'pointer', fontSize: 12,
  },
  tabActive: { background: '#1a4a1a', color: '#7ddc7d', borderColor: '#4a8a4a', fontWeight: 'bold' },
  topCenter: { display: 'flex', gap: 8, flex: 1, alignItems: 'center', maxWidth: 560 },
  nameInput: {
    background: '#1e2e1e', color: '#fff', border: '1px solid #3a5a3a',
    borderRadius: 3, padding: '5px 8px', fontSize: 12, width: 160,
  },
  topRight: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 },
  brand: { color: '#3a6a3a', fontSize: 11, letterSpacing: 2, fontWeight: 'bold' },
  similarBadge: {
    background: '#1a2a3a', color: '#7aacdc', border: '1px solid #2a4a6a',
    borderRadius: 10, padding: '2px 8px', fontSize: 10, cursor: 'default',
  },
  main: { flex: 1, display: 'flex', overflow: 'hidden' },
  canvasArea: { flex: 1, position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column' },
  siteDataPanel: {
    width: 240, background: '#0d160d', borderLeft: '1px solid #1a3a1a',
    overflowY: 'auto', padding: 8, display: 'flex', flexDirection: 'column', gap: 8,
  },
  similarPanel: {
    background: '#091409', border: '1px solid #1a3a1a', borderRadius: 4, padding: 8,
  },
  similarTitle: {
    color: '#7aacdc', fontSize: 9, letterSpacing: 2, fontWeight: 'bold',
    marginBottom: 6, borderBottom: '1px solid #1a3a4a', paddingBottom: 4,
  },
  similarEntry: { marginBottom: 6, paddingBottom: 6, borderBottom: '1px solid #111e11' },
  saveLibBtn: {
    background: '#1a3a1a', color: '#7ddc7d', border: '1px solid #3a6a3a',
    borderRadius: 3, padding: '5px 0', cursor: 'pointer', fontSize: 11,
    width: '100%', fontFamily: 'monospace', letterSpacing: 1,
  },
  modal: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', zIndex: 2000,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  modalBox: {
    background: '#111c11', border: '1px solid #3a5a3a', borderRadius: 6,
    padding: 20, minWidth: 360, maxHeight: '70vh', overflowY: 'auto',
  },
  modalTitle: { color: '#7ddc7d', fontWeight: 'bold', fontSize: 14, marginBottom: 12, letterSpacing: 2 },
  projectRow: {
    padding: '8px 10px', borderRadius: 3, cursor: 'pointer', marginBottom: 4,
    background: '#1a2a1a', color: '#fff', fontSize: 12,
    ':hover': { background: '#2a3a2a' },
  },
};
