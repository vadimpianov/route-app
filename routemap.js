// Карта маршрута на вкладке «Заказы»: номера как в списке, линия по дорогам в порядке объезда
import { osrm, parseAddress, fullStreet, houseKey } from "./add.js";
const LEAFLET = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/";
let box, map, layer, ready, seen = "", drawn = 0;
const roads = new Map();
let doors, doorLayer;
const CLOSE = 16; // с этого масштаба видны подъезды

// координаты нужных подъездов дома; номера без координат возвращаются отдельно
async function entrancesOf(p) {
  doors ??= fetch(new URL("entrances.json", import.meta.url)).then(r => r.ok ? r.json() : {}).catch(() => { doors = null; return {}; });
  const a = parseAddress("Москва, " + p.name.replace("пр-т", "проспект"));
  const list = (await doors)[fullStreet(a.street)]?.[houseKey(a.house)] || {};
  return { found: p.ent.filter(n => list[n]).map(n => ({ n, ll: list[n] })), lost: p.ent.filter(n => !list[n]) };
}

// ближайшая к точке точка линии
function nearest(line, [lat, lon]) {
  const k = Math.cos(lat * Math.PI / 180);
  let best = null, dist = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ay, ax] = line[i - 1], [by, bx] = line[i], dx = (bx - ax) * k, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((lon - ax) * k * dx + (lat - ay) * dy) / (dx * dx + dy * dy || 1)));
    const q = [ay + dy * t, ax + (bx - ax) * t], d = Math.hypot((q[1] - lon) * k, q[0] - lat);
    if (d < dist) { dist = d; best = q; }
  }
  return best;
}

// стрелка на синей линии в сторону подъезда и мелкая подпись у самого подъезда
async function drawDoors(way, line, turn) {
  const L = window.L, all = await Promise.all(way.map(entrancesOf));
  if (turn !== drawn) return;
  const mark = (ll, html, size, anchor) => L.marker(ll, { interactive: false, zIndexOffset: 20000, icon: L.divIcon({ className: "", iconSize: size, iconAnchor: anchor, html }) }).addTo(doorLayer);
  way.forEach((p, i) => {
    const { found, lost } = all[i];
    for (const e of found) {
      const q = line && nearest(line, e.ll);
      if (q) {
        const deg = Math.atan2((e.ll[1] - q[1]) * Math.cos(q[0] * Math.PI / 180), e.ll[0] - q[0]) * 180 / Math.PI;
        L.polyline([q, e.ll], { color: "#4a9cf8", weight: 1.5, dashArray: "3 4", interactive: false }).addTo(doorLayer);
        mark(q, `<svg class="arrow" viewBox="0 0 12 12" style="rotate:${Math.round(deg)}deg"><path d="M6 0l5 11-5-3-5 3z"/></svg>`, [14, 14], [7, 7]);
      }
      mark(e.ll, `<span class="door">п.${e.n}</span>`, [30, 16], [15, 8]);
    }
    // координат подъезда на карте нет: номер подписываем под домом
    if (lost.length) mark(p.ll, `<span class="door">п.${lost.join(", ")}</span>`, [60, 16], [30, -16]);
  });
}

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
    doorLayer = L.layerGroup();
    map.on("zoomend", () => {
      const close = map.getZoom() >= CLOSE;
      box.classList.toggle("close", close);
      close ? doorLayer.addTo(map) : doorLayer.remove();
    });
  }
  map.invalidateSize();
  layer.clearLayers();
  doorLayer.clearLayers();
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
  const turn = ++drawn;
  if (way.length < 2) return drawDoors(way, null, turn);
  const key = way.map(p => p.ll[1] + "," + p.ll[0]).join(";");
  const line = (pts, dashArray) => L.polyline(pts, { color: "#2458f6", weight: 4, opacity: .9, dashArray }).addTo(layer);
  // пока дороги не пришли (или не пришли вовсе), соединяем напрямую пунктиром
  const straight = roads.has(key) ? null : line(way.map(p => p.ll), "4 8");
  try {
    if (!roads.has(key)) roads.set(key, (await osrm("route/v1/driving/" + key + "?overview=full&geometries=geojson")).routes[0].geometry.coordinates.map(([x, y]) => [y, x]));
    if (turn !== drawn) return;
    straight?.remove();
    line(roads.get(key));
  } catch (e) {}
  if (turn === drawn) await drawDoors(way, roads.get(key) || way.map(p => p.ll), turn);
}
