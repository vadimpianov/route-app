// Карта маршрута на вкладке «Заказы»: номера как в списке, линия по дорогам в порядке объезда
import { osrm } from "./add.js";
const LEAFLET = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/";
let box, map, layer, ready, seen = "", drawn = 0;
const roads = new Map();

const load = () => ready ??= new Promise((ok, no) => {
  const css = document.createElement("link"), s = document.createElement("script");
  css.rel = "stylesheet"; css.href = LEAFLET + "leaflet.css";
  s.src = LEAFLET + "leaflet.js"; s.onload = ok; s.onerror = () => { ready = null; s.remove(); css.remove(); no(new Error("нет интернета для карты")); };
  document.head.append(css, s);
});

// points: {n, ll, done, name, open}, в порядке списка; here: моё место
export async function showMap(root, points, here) {
  if (!box) { box = document.createElement("div"); box.className = "routemap"; }
  root.append(box);
  try { await load(); } catch (e) { box.textContent = "Карта не открылась: " + e.message; return; }
  if (!box.isConnected) return;
  const L = window.L;
  if (!map) {
    box.textContent = "";
    map = L.map(box, { zoomControl: false });
    map.attributionControl.setPrefix(false);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    layer = L.layerGroup().addTo(map);
  }
  map.invalidateSize();
  layer.clearLayers();
  const way = points.filter(p => !p.done), first = way[0];
  const sig = points.map(p => p.ll.join()).join(";");
  if (sig !== seen && points.length) { map.fitBounds((way.length ? way : points).map(p => p.ll), { padding: [28, 28], maxZoom: 17 }); seen = sig; }
  for (const p of points) {
    const size = p === first ? 40 : 26;
    const icon = L.divIcon({ className: "", iconSize: [size, size], html: `<div class="dot${p === first ? " first" : p.done ? " passed" : ""}">${p.n}</div>` });
    // первая точка поверх всех, дальше чем раньше по маршруту, тем выше
    L.marker(p.ll, { icon, title: p.name, zIndexOffset: p === first ? 10000 : p.done ? -1000 : 1000 - p.n }).on("click", p.open).addTo(layer);
  }
  if (here) L.circleMarker(here, { radius: 7, color: "#fff", weight: 2, fillColor: "#1f9d55", fillOpacity: 1 }).addTo(layer);
  if (way.length < 2) return;
  const key = way.map(p => p.ll[1] + "," + p.ll[0]).join(";"), turn = ++drawn;
  const line = (pts, dashArray) => L.polyline(pts, { color: "#2458f6", weight: 4, opacity: .9, dashArray }).addTo(layer);
  // пока дороги не пришли (или не пришли вовсе), соединяем напрямую пунктиром
  const straight = roads.has(key) ? null : line(way.map(p => p.ll), "4 8");
  try {
    if (!roads.has(key)) roads.set(key, (await osrm("route/v1/driving/" + key + "?overview=full&geometries=geojson")).routes[0].geometry.coordinates.map(([x, y]) => [y, x]));
    if (turn !== drawn) return;
    straight?.remove();
    line(roads.get(key));
  } catch (e) {}
}
