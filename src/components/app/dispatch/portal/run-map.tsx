"use client";

import { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import { getRunMap } from "@/lib/actions/dispatch";
import type { RunMapPoint } from "@/lib/dispatch/run-map";

/** "13:05" → "1:05 PM" */
function ampm(t: string | null) {
  if (!t) return "";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Radius of the circle drawn for an approximate area — wide enough not to suggest a house. */
const AREA_METERS = 1500;

/**
 * The run on a map, A → B in stop order. Schools are numbered pins; a home is
 * a shaded approximate area (its ZIP), never a point, and never named.
 * Leaflet needs `window`, so it loads inside the effect.
 */
export function RunMap({ runId }: { runId: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<{ points: RunMapPoint[]; missing: number } | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    getRunMap(runId).then((r) => live && setData(r));
    return () => {
      live = false;
    };
  }, [runId]);

  useEffect(() => {
    if (!data?.points.length || !box.current) return;
    let map: import("leaflet").Map | null = null;
    let cancelled = false;
    (async () => {
      const L = await import("leaflet");
      if (cancelled || !box.current) return;
      map = L.map(box.current, { scrollWheelZoom: false, attributionControl: true });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { attribution: "© OpenStreetMap", maxZoom: 18 }).addTo(map);
      const path: [number, number][] = data.points.map((p) => [p.lat, p.lng]);
      L.polyline(path, { color: "#0ea5e9", weight: 3, opacity: 0.7, dashArray: "6 6" }).addTo(map);
      // Stops on the same spot (two homes in one ZIP, two drop-offs at one
      // school) share one badge numbered "1, 2" instead of hiding each other.
      const spot = (p: RunMapPoint) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)},${p.approximate}`;
      const numbers = new Map<string, number[]>();
      data.points.forEach((p, i) => numbers.set(spot(p), [...(numbers.get(spot(p)) ?? []), i + 1]));
      const drawn = new Set<string>();
      data.points.forEach((p) => {
        const key = spot(p);
        const nums = numbers.get(key)!;
        const tag = nums.join(", ");
        // Dark solid badge = a school at its exact place; amber dashed badge = the
        // middle of an approximate area (a home's ZIP/town), never a house.
        const w = Math.max(22, 10 + tag.length * 6);
        const badge = (exact: boolean) =>
          L.divIcon({
            className: "",
            html: exact
              ? `<div style="min-width:${w}px;height:22px;padding:0 4px;border-radius:9999px;background:#0f172a;color:#fff;font:600 11px/18px system-ui;text-align:center;border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,.35)">${tag}</div>`
              : `<div style="min-width:${w}px;height:22px;padding:0 4px;border-radius:9999px;background:#fffbeb;color:#92400e;font:600 11px/18px system-ui;text-align:center;border:2px dashed #d97706">${tag}</div>`,
            iconSize: [w, 22],
            iconAnchor: [w / 2, 11],
          });
        const lines = data.points
          .map((q, j) => ({ q, j }))
          .filter(({ q }) => spot(q) === key)
          .map(({ q, j }) => {
            const t = ampm(q.time);
            const k = q.kind === "dropoff" ? "Drop off" : q.kind === "pickup" ? "Pick up" : "Stop";
            return `${j + 1}. ${q.name ? esc(q.name) : "Rider's home"}${q.approximate ? ` — approximate area${q.area ? ` (${esc(q.area)})` : ""}` : ""} · ${k}${t ? ` ${t}` : ""}`;
          })
          .join("<br>");
        if (drawn.has(key)) return;
        drawn.add(key);
        if (!p.approximate) {
          L.marker([p.lat, p.lng], { icon: badge(true) }).addTo(map!).bindTooltip(lines);
        } else {
          const label = lines;
          L.circle([p.lat, p.lng], { radius: AREA_METERS, color: "#d97706", weight: 2, dashArray: "4 4", fillColor: "#f59e0b", fillOpacity: 0.2 })
            .addTo(map!)
            .bindTooltip(label);
          L.marker([p.lat, p.lng], { icon: badge(false) }).addTo(map!).bindTooltip(label);
        }
      });
      map.fitBounds(L.latLngBounds(path).pad(0.25), { maxZoom: 14 });
      // The sheet slides in after the map mounts: re-measure once it settles.
      setTimeout(() => {
        if (!cancelled && map) {
          map.invalidateSize();
          map.fitBounds(L.latLngBounds(path).pad(0.25), { maxZoom: 14 });
        }
      }, 300);
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  }, [data]);

  if (data === undefined) return <div className="h-56 animate-pulse rounded-lg border bg-muted/40" aria-label="Loading map" />;
  if (!data || data.points.length === 0)
    return <p className="rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground">No map for this run yet.</p>;
  return (
    <div className="space-y-1">
      <div ref={box} className="h-56 overflow-hidden rounded-lg border" />
      <p className="text-[11px] text-muted-foreground">
        Dark pins are schools at their exact place. Amber dashed areas are approximate: homes (by ZIP code or town, never an
        address) and any school the map couldn&apos;t find by name.
        {data.missing > 0 ? ` ${data.missing} stop${data.missing === 1 ? "" : "s"} still being placed — reopen to see them.` : ""}
      </p>
    </div>
  );
}
