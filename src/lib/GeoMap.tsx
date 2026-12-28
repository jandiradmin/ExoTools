import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { feature } from "topojson-client";
import type { Topology } from "topojson-specification";
import world from "world-atlas/countries-50m.json";

// Offline vector world map (Natural Earth 1:50m): no tile server, no API key, works offline.
const topo = world as unknown as Topology;
const countries = feature(topo, topo.objects.countries) as unknown as GeoJSON.FeatureCollection;

export interface MapPoint {
  lat: number;
  lon: number;
  label: string;
  /** Text inside the marker (hop number). */
  tag?: string;
  final?: boolean;
}

/** Labels are HTML, and names of places and companies come from the network. */
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Leaflet map that draws numbered points connected in order. */
export function GeoMap({ points, path = true, height = 320, fitKey }: { points: MapPoint[]; path?: boolean; height?: number; /** Given: fit the view only when this changes, not with every new point. */ fitKey?: string }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const lastKey = useRef("");

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, {
      zoomControl: true,
      attributionControl: true,
      minZoom: 1,
      maxZoom: 9,
      zoomSnap: 0.25,
      maxBounds: [
        [-85, -400],
        [85, 400],
      ],
    }).setView([30, 10], 2);
    m.attributionControl.setPrefix(false).addAttribution("Natural Earth");
    // Draw the world three times so routes crossing the antimeridian still look right.
    for (const shift of [-360, 0, 360]) {
      L.geoJSON(countries, {
        coordsToLatLng: (c) => L.latLng(c[1], c[0] + shift),
        style: { className: "country", weight: 0.6 },
        interactive: false,
      }).addTo(m);
    }
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const lg = layer.current;
    if (!m || !lg) return;
    lg.clearLayers();
    if (points.length === 0) return;
    // Points at the same coordinates are merged into one marker.
    const merged: { lat: number; lon: number; tags: string[]; labels: string[]; final: boolean }[] = [];
    for (const p of points) {
      const last = merged[merged.length - 1];
      const same = merged.find((q) => Math.abs(q.lat - p.lat) < 0.01 && Math.abs(q.lon - p.lon) < 0.01);
      if (same && (same === last || !path)) {
        if (p.tag) same.tags.push(p.tag);
        same.labels.push(p.label);
        same.final ||= !!p.final;
      } else {
        merged.push({ lat: p.lat, lon: p.lon, tags: p.tag ? [p.tag] : [], labels: [p.label], final: !!p.final });
      }
    }
    if (path && merged.length > 1) {
      L.polyline(
        merged.map((p) => [p.lat, p.lon] as [number, number]),
        { className: "route-line", weight: 2.5, opacity: 0.85, dashArray: "6 6" },
      ).addTo(lg);
    }
    for (const p of merged) {
      const tag = p.tags.length > 2 ? `${p.tags[0]}–${p.tags[p.tags.length - 1]}` : p.tags.join(",");
      const icon = L.divIcon({
        className: "",
        html: `<div class="hop-marker${p.final ? " final" : ""}">${tag || "●"}</div>`,
        iconSize: undefined,
        iconAnchor: [14, 14],
      });
      L.marker([p.lat, p.lon], { icon })
        .bindTooltip(p.labels.join("<br>"), { direction: "top", offset: [0, -12] })
        .addTo(lg);
    }
    // Refit only when the set of locations changes, so the user can pan freely.
    const key = fitKey ?? merged.map((p) => `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`).join("|");
    if (key !== lastKey.current) {
      lastKey.current = key;
      const b = L.latLngBounds(merged.map((p) => [p.lat, p.lon] as [number, number]));
      m.fitBounds(b.pad(0.3), { maxZoom: merged.length === 1 ? 5 : 6, animate: true });
    }
  }, [points, path, fitKey]);

  return <div ref={el} className="map" style={{ height }} />;
}
