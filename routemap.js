// Карта маршрута на вкладке «Заказы»: номера как в списке, линия по дорогам в порядке объезда
import { osrm, parseAddress, fullStreet, houseKey, DEPOT } from "./add.js";
import { loadRoads } from "./roads.js";
const LEAFLET = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/";
let box, map, layer, arrows, way_ = [], ready, seen = "", drawn = 0;
const roads = new Map();
let doors, doorLayer;
const CLOSE = 16; // с этого масштаба видны подъезды

// мелкие редкие стрелки по ходу линии: раз в STEP пикселей экрана, поэтому при смене масштаба расставляются заново
const STEP = 90;
function drawArrows() {
  const L = window.L;
  arrows.clearLayers();
  if (way_.length < 2) return;
  const px = way_.map(p => map.project(p));
  for (let i = 1, left = STEP / 2; i < px.length; i++) {
    const a = px[i - 1], d = px[i].subtract(a), len = Math.hypot(d.x, d.y);
    for (; left < len; left += STEP) {
      const turn = Math.atan2(d.y, d.x) * 180 / Math.PI;
      const html = `<svg viewBox="0 0 12 12" width="12" height="12" style="display:block;transform:rotate(${turn}deg)"><path d="M3 1.5L9 6l-6 4.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      L.marker(map.unproject(a.add(d.multiplyBy(left / len))), { interactive: false, zIndexOffset: -5000, icon: L.divIcon({ className: "", iconSize: [12, 12], html }) }).addTo(arrows);
    }
    left -= len;
  }
}

// координаты нужных подъездов дома; номера без координат возвращаются отдельно
async function entrancesOf(p) {
  doors ??= fetch(new URL("entrances.json", import.meta.url)).then(r => r.ok ? r.json() : {}).catch(() => { doors = null; return {}; });
  const a = parseAddress("Москва, " + p.name.replace("пр-т", "проспект"));
  const list = (await doors)[fullStreet(a.street)]?.[houseKey(a.house)] || {};
  return { found: p.ent.filter(n => list[n]).map(n => ({ n, ll: list[n] })), lost: p.ent.filter(n => !list[n]) };
}

// один мелкий значок «п1» на месте подъезда
async function drawDoors(way, turn) {
  const L = window.L, all = await Promise.all(way.map(entrancesOf));
  if (turn !== drawn) return;
  const mark = (ll, text, anchor) => L.marker(ll, { interactive: false, zIndexOffset: 20000, icon: L.divIcon({ className: "", iconSize: [44, 15], iconAnchor: anchor, html: `<div style="text-align:center"><span class="door">${text}</span></div>` }) }).addTo(doorLayer);
  way.forEach((p, i) => {
    const { found, lost } = all[i];
    for (const e of found) mark(e.ll, "п" + e.n, [22, 7]);
    // координат подъезда на карте нет: номер подписываем под домом
    if (lost.length) mark(p.ll, "п" + lost.join(", "), [22, -14]);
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
    arrows = L.layerGroup().addTo(map);
    map.on("zoomend", () => {
      const close = map.getZoom() >= CLOSE;
      box.classList.toggle("close", close);
      close ? doorLayer.addTo(map) : doorLayer.remove();
      drawArrows();
    });
  }
  map.invalidateSize();
  layer.clearLayers();
  doorLayer.clearLayers();
  way_ = [];
  arrows.clearLayers();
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
  if (!way.length) return;
  L.marker(DEPOT, { interactive: false, icon: L.divIcon({ className: "", iconSize: [60, 22], html: '<div style="text-align:center"><span class="door">склад</span></div>' }) }).addTo(layer);
  // пока ничего не выполнено, линия начинается на складе; заканчивается на нём всегда
  const path = [...(way.length === points.length ? [DEPOT] : []), ...way.map(p => p.ll), DEPOT];
  const key = path.map(p => p[1] + "," + p[0]).join(";");
  const line = (pts, dashArray) => L.polyline(pts, { color: "#2458f6", weight: 7, opacity: .9, dashArray }).addTo(layer);
  // пока дороги не пришли (или не пришли вовсе), соединяем напрямую пунктиром
  const straight = roads.has(key) ? null : line(path, "4 8");
  try {
    if (!roads.has(key)) {
      // своя дорога дворами; вне района или без файла — как раньше, по OSRM
      const own = (await loadRoads())?.path(path, DEPOT);
      roads.set(key, own ? own.flatMap(l => l.line) : (await osrm("route/v1/driving/" + key + "?overview=full&geometries=geojson")).routes[0].geometry.coordinates.map(([x, y]) => [y, x]));
    }
    if (turn !== drawn) return;
    straight?.remove();
    line(way_ = roads.get(key));
    drawArrows();
  } catch (e) {}
  if (turn === drawn) await drawDoors(way, turn);
}
