// Карта маршрута на вкладке «Заказы»: номера как в списке, линия по дорогам в порядке объезда
import { osrm, DEPOT } from "./add.js";
import { loadRoads } from "./roads.js";
// MapLibre лежит рядом с приложением (vendor/), тайлы векторные, с самого openstreetmap.org (идут через Fastly, не Cloudflare)
// стиль, шрифты и значки тоже наши (vendor/map1-*): сторонним сайтам OSM их не отдаёт, открыты только тайлы
const LIB = "./maplibre-gl-6.23.1", STYLE = "./map1-style.json", OWN = new URL("./", import.meta.url).href;
const BLANK = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#222222" } }] };
let box, map, gl, loaded, blank, ready, seen = "", drawn = 0, marks = [];
const roads = new Map();
const CLOSE = 15; // с этого масштаба видны подъезды (масштаб MapLibre на единицу меньше, чем у растровых карт)
const lngLat = p => [p[1], p[0]]; // в приложении [широта, долгота], в MapLibre наоборот

// стрелка по ходу линии, смотрит вправо: MapLibre сам поворачивает её вдоль дороги
function arrow() {
  const c = document.createElement("canvas"); c.width = c.height = 24;
  const x = c.getContext("2d");
  x.strokeStyle = "#fff"; x.lineWidth = 4.4; x.lineCap = x.lineJoin = "round";
  x.beginPath(); x.moveTo(6, 3); x.lineTo(18, 12); x.lineTo(6, 21); x.stroke();
  return x.getImageData(0, 0, 24, 24);
}
// дорога туда и обратно — две линии: каждая сдвинута вправо по своему ходу
const SHIFT = [13, 3, 17, 5]; // [масштаб, сдвиг в пикселях, ...]
const shift = f => ["interpolate", ["linear"], ["zoom"], SHIFT[0], f(SHIFT[1]), SHIFT[2], f(SHIFT[3])];
// на развороте линию режем (сдвиг в вершине на 180° рисует шипы), а концы соединяем кольцом: маршрут сплошной
function turns(pts) {
  const k = Math.cos(DEPOT[0] * Math.PI / 180), parts = [[]];
  let dir;
  for (const p of pts) {
    const part = parts.at(-1), last = part.at(-1);
    if (!last) { part.push(p); continue; }
    const x = (p[1] - last[1]) * k, y = p[0] - last[0], len = Math.hypot(x, y);
    if (!len) continue;
    const next = [x / len, y / len];
    if (dir && dir[0] * next[0] + dir[1] * next[1] < -.85) parts.push([last, p]); else part.push(p);
    dir = next;
  }
  return parts.filter(part => part.length > 1);
}
const collection = (type, list) => ({ type: "FeatureCollection", features: list.map(c => ({ type: "Feature", properties: {}, geometry: { type, coordinates: c } })) });
function setLine(id, pts) {
  const parts = id === "route" ? turns(pts) : pts.length > 1 ? [pts] : [];
  map.getSource(id).setData(collection("LineString", parts.map(part => part.map(lngLat))));
  if (id === "route") map.getSource("turns").setData(collection("Point", parts.slice(1).map(part => lngLat(part[0]))));
}
function addLines() {
  map.addImage("route-arrow", arrow(), { pixelRatio: 2 });
  const paint = { "line-color": "#2458f6", "line-width": 7 };
  for (const id of ["straight", "route", "turns"]) map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: "straight", type: "line", source: "straight", paint: { ...paint, "line-dasharray": [.6, 1.1] } });
  map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { ...paint, "line-width": shift(n => n + 1), "line-offset": shift(n => n) } });
  // радиус кольца равен сдвигу: на нём лежат концы обеих половин
  map.addLayer({ id: "route-turns", type: "circle", source: "turns", paint: { "circle-opacity": 0, "circle-radius": shift(n => (n - 1) / 2), "circle-stroke-width": shift(n => n + 1), "circle-stroke-color": "#2458f6" } });
  // сдвиг значка задаётся до масштабирования, поэтому делим на icon-size
  map.addLayer({ id: "route-arrows", type: "symbol", source: "route", layout: { "symbol-placement": "line", "symbol-spacing": 80, "icon-image": "route-arrow", "icon-size": .7, "icon-offset": shift(n => ["literal", [0, n / .7]]), "icon-allow-overlap": true, "icon-ignore-placement": true } });
}

// метка поверх карты: z решает, кто выше
function mark(ll, el, z, offset) {
  el.style.zIndex = z;
  marks.push(new gl.Marker({ element: el, offset }).setLngLat(lngLat(ll)).addTo(map));
}
const tag = (cls, text) => { const e = document.createElement("div"); e.className = cls; e.textContent = text ?? ""; return e; };

// координаты нужных подъездов дома; номера без координат возвращаются отдельно
const entrancesOf = p => ({ found: p.ent.filter(n => p.e?.[n]).map(n => ({ n, ll: p.e[n] })), lost: p.ent.filter(n => !p.e?.[n]) });
// один мелкий значок «п1» на месте подъезда
function drawDoors(way) {
  for (const p of way) {
    const { found, lost } = entrancesOf(p);
    for (const e of found) mark(e.ll, tag("door ent", "п" + e.n), 20000);
    // координат подъезда на карте нет: номер подписываем под домом
    if (lost.length) mark(p.ll, tag("door ent", "п" + lost.join(", ")), 20000, [0, 21]);
  }
}

const load = () => ready ??= (async () => {
  const css = document.createElement("link");
  css.rel = "stylesheet"; css.href = LIB + ".css";
  const styled = new Promise((ok, no) => { css.onload = ok; css.onerror = no; });
  document.head.append(css);
  try {
    [gl] = await Promise.all([import(LIB + ".mjs"), styled]);
    gl.setWorkerUrl(new URL("./maplibre-gl-worker-6.23.1.mjs", import.meta.url).href);
  } catch (e) { ready = null; css.remove(); throw new Error("нет интернета для карты"); }
})();

// подложка серая и приглушённая (курьер 01.01: рыжая, на ней плохо видно синее): яркость растянута вокруг фона, цвет убран
const BG = 40, BASE = 48, GAIN = 1.1, TOP = 88; // фон стиля, наш фон, контраст, самое светлое
const gray = (r, g, b) => Math.round(Math.max(0, Math.min(TOP, BASE + (.3 * r + .59 * g + .11 * b - BG) * GAIN)));
const calm = v => typeof v === "string" ? v.replace(/rgb(a?)\((\d+),\s*(\d+),\s*(\d+)/g, (_, a, r, g, b) => { const y = gray(+r, +g, +b); return `rgb${a}(${y},${y},${y}`; })
  : Array.isArray(v) ? v.map(calm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, calm(x)])) : v;

// подложка не пришла: говорим об этом, иначе пустой фон не отличить от тёмной карты
function watchTiles(m) {
  let seen = false, why = "";
  const note = tag("nomap");
  m.on("data", e => { if (e.tile && e.sourceId === "versatiles-shortbread" && e.tile.state === "loaded") { seen = true; note.remove(); } });
  m.on("error", e => { why = String(e.error?.message || "").slice(0, 60); });
  setTimeout(() => { if (seen) return; note.textContent = "Карта не загрузилась" + (why ? ": " + why : ""); box.append(note); }, 12000);
}

// без связи и копии стиля остаётся пустой фон с номерами и линией
async function createMap() {
  const style = await fetch(new URL(STYLE, OWN)).then(r => r.ok ? r.json() : Promise.reject()).catch(() => null);
  if (style) { style.sprite = OWN + "map1-sprite"; style.glyphs = OWN + "map1-font-{fontstack}-{range}.pbf"; }
  blank = !style;
  // родной тёмный стиль OSM почти не виден и пёстрый: перекрашиваем всё, кроме подписей
  for (const l of style?.layers || []) if (l.type !== "symbol") l.paint = calm(l.paint || {});
  // фон темнее домов и дорог (курьер 01.01); кварталы залиты своими слоями land-*, красим и их
  const dark = BLANK.layers[0].paint["background-color"];
  for (const l of style?.layers || []) {
    if (l.type === "background") l.paint["background-color"] = dark;
    else if (l.type === "fill" && /^(land|site)-/.test(l.id)) l.paint["fill-color"] = dark;
  }
  // номера домов курьеру нужны
  const house = style?.layers.find(l => l.id === "label-address-housenumber");
  if (house) { house.minzoom = 16; house.layout["text-size"] = 12; house.paint["text-color"] = "rgba(220,216,210,.85)"; }
  box.textContent = "";
  map = new gl.Map({ container: box, style: style || BLANK, center: lngLat(DEPOT), zoom: 13, maxZoom: 19, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: { compact: false } });
  map.touchZoomRotate.disableRotation();
  watchTiles(map);
  map.keyboard.disableRotation();
  loaded = new Promise(ok => map.once("load", () => { addLines(); ok(); }));
  const zoomed = () => box.classList.toggle("close", map.getZoom() >= CLOSE);
  map.on("zoom", zoomed);
  zoomed();
}

// points: {n, ll, done, name, open}, в порядке списка; here: моё место
export async function showMap(root, points, here) {
  if (!box) { box = document.createElement("div"); box.className = "routemap"; }
  root.append(box);
  const turn = ++drawn;
  try {
    await load();
    // в прошлый раз стиль не скачался: пробуем заново
    if (map && blank) { map.remove(); map = null; marks = []; }
    if (turn !== drawn || !box.isConnected) return;
    if (!map) await createMap();
  } catch (e) { box.textContent = "Карта не открылась: " + e.message; return; }
  if (turn !== drawn || !box.isConnected) return;
  map.resize();
  for (const m of marks) m.remove();
  marks = [];
  const way = points.filter(p => !p.done), first = way[0];
  const sig = points.map(p => p.ll.join()).join(";");
  if (sig !== seen && points.length) {
    const b = new gl.LngLatBounds();
    for (const p of way.length ? way : points) b.extend(lngLat(p.ll));
    map.fitBounds(b, { padding: 28, maxZoom: 16, duration: 0 });
    seen = sig;
  }
  for (const p of points) {
    const el = tag(""), size = p === first ? 40 : 26;
    el.style.width = el.style.height = size + "px";
    el.title = p.name;
    el.append(tag("dot" + (p === first ? " first" : p.done ? " passed" : ""), p.n));
    el.addEventListener("click", p.open);
    // первая точка поверх всех, дальше чем раньше по маршруту, тем выше
    mark(p.ll, el, p === first ? 10000 : p.done ? 1 : 1000 - p.n);
  }
  if (here) mark(here, tag("me"), 2);
  if (way.length) mark(DEPOT, tag("door", "склад"), 3);
  if (!way.length) { await loaded; if (turn === drawn) { setLine("route", []); setLine("straight", []); } return; }
  // пока ничего не выполнено, линия начинается на складе; заканчивается на нём всегда
  const path = [...(way.length === points.length ? [DEPOT] : []), ...way.flatMap(p => p.s || [p.ll]), DEPOT];
  const key = path.map(p => p[1] + "," + p[0]).join(";");
  await loaded;
  if (turn !== drawn) return;
  // пока дороги не пришли (или не пришли вовсе), соединяем напрямую пунктиром
  setLine("route", roads.get(key) || []);
  setLine("straight", roads.has(key) ? [] : path);
  try {
    if (!roads.has(key)) {
      // своя дорога дворами; вне района или без файла — как раньше, по OSRM
      const own = (await loadRoads())?.path(path, DEPOT);
      roads.set(key, own ? own.flatMap(l => l.line) : (await osrm("route/v1/driving/" + key + "?overview=full&geometries=geojson")).routes[0].geometry.coordinates.map(([x, y]) => [y, x]));
    }
    if (turn !== drawn) return;
    setLine("straight", []);
    setLine("route", roads.get(key));
  } catch (e) {}
  if (turn === drawn) drawDoors(way);
}
