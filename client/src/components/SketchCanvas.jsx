import React, { useEffect, useRef, useCallback } from 'react';
import { MapContainer, TileLayer, useMap } from 'react-leaflet';
import * as turf from '@turf/turf';
import { renderSketch } from '../utils/canvasRenderer';

/**
 * Canvas overlay positioned OUTSIDE Leaflet's pane system.
 * Uses containerPoint coordinates so it aligns correctly at all zoom levels.
 * Redraws on moveend/zoomend only (clean, no flicker).
 */
function CanvasLayer({ layout, roadNetwork, parcelFeature, canvasRef, hydroData, floodData  }) {
  const map = useMap();

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !map) return;
    const sz = map.getSize();
    canvas.width  = sz.x;
    canvas.height = sz.y;
    renderSketch(
      canvas, map,
      layout      || { lots:[], tcaZones:[], rosParks:[], scms:[], siteData:null },
      roadNetwork || { roads:{ features:[] }, junctions:[] },
      parcelFeature,
      hydroData,
      floodData
    );
  }, [map, layout, roadNetwork, parcelFeature, canvasRef, hydroData, floodData]);

  useEffect(() => {
    if (!map) return;
    map.on('moveend zoomend viewreset resize', draw);
    return () => map.off('moveend zoomend viewreset resize', draw);
  }, [map, draw]);

  useEffect(() => { draw(); }, [draw]);

  return null;
}

export default function SketchCanvas({ parcelFeature, layout, roadNetwork, onMapReady, onCanvasReady, hydroData, floodData }) {
  const canvasRef = useRef(null);

  const center = parcelFeature
    ? (() => { const c=turf.center(parcelFeature); return [c.geometry.coordinates[1],c.geometry.coordinates[0]]; })()
    : [35.7796,-78.6382];

  // Pass canvas ref up so App.jsx can use it for PNG export
  useEffect(() => {
    if (onCanvasReady && canvasRef.current) onCanvasReady(canvasRef.current);
  }, [onCanvasReady]);

  return (
    <div style={{ width:'100%', height:'100%', position:'relative' }}>
      <MapContainer
        center={center} zoom={15}
        style={{ width:'100%', height:'100%' }}
        whenReady={e => { if (onMapReady) onMapReady(e.target); }}
      >
        <TileLayer
          url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png"
          attribution="&copy; CARTO" maxZoom={21}
        />
        <CanvasLayer
          layout={layout}
          roadNetwork={roadNetwork}
          parcelFeature={parcelFeature}
          canvasRef={canvasRef}
          hydroData={hydroData}
          floodData={floodData}
        />
      </MapContainer>

      {/* Canvas sits on top of the map, covers the full viewport */}
      <canvas
        ref={canvasRef}
        style={{
          position: 'absolute', top: 0, left: 0,
          pointerEvents: 'none', zIndex: 500,
        }}
      />

      {!parcelFeature && (
        <div style={{
          position:'absolute', top:'50%', left:'50%',
          transform:'translate(-50%,-50%)',
          color:'#555', textAlign:'center', pointerEvents:'none', zIndex:600
        }}>
          <div style={{ fontSize:48, color:'#2a4a2a', marginBottom:8 }}>⬡</div>
          <div>Enter a Wake County PIN</div>
        </div>
      )}
    </div>
  );
}
