// Скрины из приложения -> дома в порядке объезда. Всё считается на телефоне,
// наружу уходят только названия улиц (карты) и координаты домов (маршрут).
import { loadRoads } from "./roads.js";
const TESS = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";

const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement("script");
  s.src = src; s.onload = ok; s.onerror = () => fail(new Error("нет интернета для распознавания"));
  document.head.append(s);
});

// тёмную тему приложения делаем чёрным по белому
async function prepare(img, width) {
  const k = width / img.width;
  const c = document.createElement("canvas");
  c.width = width; c.height = img.height * k;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.imageSmoothingQuality = "high";
  x.drawImage(img, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  let sum = 0;
  for (let i = 0; i < p.length; i += 4) { p[i] = 0.3 * p[i] + 0.6 * p[i + 1] + 0.1 * p[i + 2]; sum += p[i]; }
  const dark = sum / (p.length / 4) < 128;
  for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = dark ? 255 - p[i] : p[i];
  x.putImageData(d, 0, 0);
  return { canvas: c, k };
}

const bitmaps = new Map();

// один проход по всем скринам: текст и положение строк
export async function readShots(files, progress, width = 1800) {
  if (!window.Tesseract) await loadScript(TESS);
  progress("Загружаю распознавание…");
  const worker = await window.Tesseract.createWorker(["rus"]);
  const pages = [];
  try {
    for (let i = 0; i < files.length; i++) {
      progress(`Читаю скрин ${i + 1} из ${files.length}…`);
      if (!bitmaps.has(files[i])) bitmaps.set(files[i], await createImageBitmap(files[i]));
      const img = bitmaps.get(files[i]);
      const { canvas, k } = await prepare(img, width);
      const { data } = await worker.recognize(canvas);
      canvas.width = canvas.height = 0;
      pages.push({ img, k, lines: data.lines.map(l => ({ text: l.text, box: l.bbox, words: l.words.map(w => ({ text: w.text, box: w.bbox, conf: w.confidence })) })) });
    }
  } finally { await worker.terminate(); }
  return pages;
}

// вырезки из исходного скрина: прямоугольники (в координатах распознавания) в одну строку
function cut(page, boxes, height, quality) {
  const src = boxes.map(b => {
    const x = Math.max(0, b.x0 / page.k - 4), y = Math.max(0, b.y0 / page.k - 4);
    return { x, y, w: Math.min(page.img.width, b.x1 / page.k + 4) - x, h: Math.min(page.img.height, b.y1 / page.k + 4) - y };
  });
  const h = Math.max(...src.map(r => r.h));
  const k = height ? height / h : Math.min(1, 700 / Math.max(...src.map(r => r.w)));
  const c = document.createElement("canvas");
  c.width = Math.ceil(src.reduce((s, r) => s + r.w * k, 0)); c.height = Math.ceil(h * k);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  let left = 0;
  for (const r of src) { g.drawImage(page.img, r.x, r.y, r.w, r.h, left, 0, r.w * k, r.h * k); left += r.w * k; }
  return c.toDataURL("image/jpeg", quality);
}

// слова после начального до конечного, по отрезку на каждой строке карточки
function range(lines, start, stop, inclusive) {
  const words = lines.flatMap((l, li) => l.words.map(w => ({ ...w, li, line: l })))
    .filter(w => !/Доставка|клиенту|озврат|Сборка|шт\s*$/i.test(w.line.text));
  const from = words.findIndex(w => start.test(w.text));
  if (from < 0) return null;
  const rest = words.slice(from + (inclusive ? 0 : 1));
  const to = stop ? rest.findIndex(w => stop.test(w.text)) : -1;
  const rows = new Map();
  for (const w of to < 0 ? rest : rest.slice(0, to)) {
    const r = rows.get(w.li);
    // высоту берём по всей строке, чтобы буквы не обрезались
    if (!r) rows.set(w.li, { x0: w.box.x0, x1: w.box.x1, y0: w.line.box.y0, y1: w.line.box.y1, conf: w.conf });
    else { r.x1 = w.box.x1; r.conf = Math.min(r.conf, w.conf); }
  }
  return rows.size ? [...rows.values()] : null;
}

// буквы, которые распознавание ставит вместо цифр
const DIGIT = { "З": "3", "О": "0", O: "0", "Э": "9", "б": "6", "П": "1", l: "1", I: "1", "|": "1" };
const toQty = s => s === "П" ? 11 : +[...s].map(ch => DIGIT[ch] || ch).join("") || 0;
const fixDom = s => s.replace(/(?<=\d|^|[вВ])[ЗЭ]|[ЗЭ](?=\d|[вВ])/g, ch => DIGIT[ch]).replace(/(?<=\d)[ОO]|[ОO](?=\d)/g, "0")
  .replace(/\*\s*["”“']/g, "**").replace(/(\d) (?=\d{3}(?!\d))/g, "$1").replace(/(?<=\d)B/g, "В").replace(/(?<=\d)K/g, "К");
const RU = { A: "А", B: "В", E: "Е", K: "К", M: "М", H: "Н", O: "О", P: "Р", C: "С", T: "Т", X: "Х" };
// имя «Имя Ф.»: убираем значки и латинские двойники в русских именах
function fixName(raw) {
  const s = raw.replace(/^[^A-Za-zА-ЯЁа-яё]+/, "").replace(/[\s,]+$/, "");
  if (!/[а-яё]/i.test(s)) return s;
  return s.replace(/\s([a-z])\.?$/i, (m, l) => " " + (RU[l.toUpperCase()] || l.toUpperCase()) + ".");
}

// возврат и доставка одному человеку могут идти под одним номером: это разные карточки
const sameCard = (a, b) => a.c === b.c && !!a.ret === !!b.ret;
// возврат, у которого подпись не попала на скрин, повторяет возврат с подписью
const halves = cards => cards.filter(c => c.ret || c.q || !cards.some(r => r.ret && r.c === c.c && r.who === c.who));

export function parseCards(pages) {
  const by = new Map();
  let expected = 0;
  for (const page of pages) {
    let cur = null;
    const close = () => {
      if (!cur) return;
      if (cur.lines.some(l => /Размещение|постамат|Хаб[_\s]|Москва_/i.test(l.text))) {
        if (!/Москва/i.test(cur.addr)) { cur = null; return; }
        const at = cur.addr.replace(/^[\s\S]*Москва\s*[,.]/i, "").replace(/[^а-яё\d]/gi, "").toLowerCase();
        cur.c = "hub" + [...at].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 100000, 7);
        cur.weak = false; cur.who = "Постамат";
      }
      if (cur.c === "?") {
        if (!/^Москва/i.test(cur.addr)) { cur = null; return; }
        cur.c = "?" + [...cur.addr].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 1000, 7);
      }
      const key = cur.c + (cur.ret ? " возврат" : ""), old = by.get(key);
      const score = r => (r.q ? 1000 : 0) + r.addr.length;
      cur.page = page;
      if (!old || score(cur) > score(old)) by.set(key, cur);
      cur = null;
    };
    for (const ln of page.lines) {
      const line = ln.text.trim();
      if (!line) continue;
      const total = line.match(/^(\d+)\s+задани/);
      if (total) expected = +total[1];
      // заголовок карточки: код и окно времени в одной строке. «8» читается как «в», значок перед кодом даёт лишнюю цифру
      const time = "\\s*(\\d{1,2})[:.](\\d{2})\\s*[-–—~]+\\s*(\\d{1,2})[:.](\\d{2})";
      const h = line.match(new RegExp("^(.{0,8}?)(?<![\\dа-яё])([\\dЗОOбвВ]{4,5})(?![\\dа-яё])\\s*(.*?)" + time, "i"));
      const code = h && (h[2].match(/\d/g) || []).length >= 2 ? h[2].slice(-4).replace(/[вВ]/g, "8").replace(/б/g, "6").replace(/З/g, "3").replace(/[ОO]/g, "0") : "";
      // код не прочитался совсем: карточку всё равно не теряем
      const blind = !code && line.match(new RegExp("^(.*?)" + time));
      const box = blind && blind[1].match(/(\d{4})_/);
      if (code || blind) {
        close();
        const t = code ? h.slice(4) : blind.slice(2);
        cur = { weak: !!code && !/^\d{4}$/.test(h[2]), c: code || box?.[1] || "?", who: fixName(code ? h[3] : blind[1]), till: `${t[2]}:${t[3]}`, addr: "", q: 0, lines: [ln] };
        continue;
      }
      if (!cur) continue;
      cur.lines.push(ln);
      // у возврата вместо «Доставка клиенту» своя подпись: на ней карточка и кончается
      if (/озврат|Сборка не/i.test(line)) { cur.ret = true; close(); continue; }
      if (/Доставка|клиенту|[\dЗЭ]\s*шт/i.test(line)) {
        const q = line.match(/([\dЗОOЭбПlI|]{1,3})\s*шт/);
        if (q) cur.q = toQty(q[1]);
        close();
        continue;
      }
      cur.addr += (cur.addr.endsWith("-") || !cur.addr ? "" : " ") + line;
    }
    close();
  }
  return { cards: halves([...by.values()]), expected };
}

// номер дома: «ЗбкЗ» это 36к3, «ПкЗ» это 11к3, «ДОА» это 40А
const fixHouse = raw => { const w = raw.replace(/^А(?=\d)/, "4"); return !/^([\dЗбОПДА]{2,}(к[\dЗП]+а?)?|[\dЗбПДА]*к[\dЗП]+а?)$/.test(w) ? w
  : w.replace(/З/g, "3").replace(/б/g, "6").replace(/П/g, "11").replace(/Д/g, "4").replace(/(?<=\d)О/g, "0").replace(/(?<=\d)А(?=\d|к)/g, "4"); };

export function parseAddress(addr) {
  const cut = /(\.{2,}|…)\s*$/.test(addr);
  const s = addr.replace(/(\.{2,}|…)\s*$/, "")// перед адресом бывает служебная метка («Москва_Улица_109 Москва, …»): берём то, что после последней «Москва,»
    .replace(/^[\s\S]*Москва\s*[,.]\s*/i, "")
    // «45, корпус 1» это «45 корпус 1»; единицу корпуса читают как l, I или |
    .replace(/,\s*(?=(?:корпус|корп|к|строение|стр)\.?\s*[\dlI|])/gi, " ")
    .replace(/(\d\s*(?:корпус|корп|к)\.?\s*)[lI|]/gi, "$11")
    // семёрка часто читается как «/»; «корпус, 2» это «корпус 2»
    .replace(/((?:этаж|подъезд)\s*)([ЗЭбО]{1,2})(?![а-яё])/gi, (m, w, d) => w + [...d].map(c => DIGIT[c] || c).join(""))
    .replace(/(этаж\s*\d)\/(?=7)/gi, "$1").replace(/(^|[\s,])\/(?=\d)/g, "$17").replace(/(корпус|корп\.?|строение),\s*(?=\d)/gi, "$1 ");
  const at = s.search(/[,.]?\s*(подъезд|домофон|этаж|кв\.|квартира|офис)/i);
  const head = (at < 0 ? s : s.slice(0, at)).split(",").map(x => x.trim().split(/\s+/).map(fixHouse).join(" "))
    .filter(x => x && !/округ|район|административн/i.test(x));
  const tail = at < 0 ? "" : s.slice(at);
  let street = head.join(", "), house = "";
  if (head.length > 1 && /^(\d|к\s*\d)/i.test(head.at(-1))) { house = head.at(-1); street = head.slice(0, -1).join(", "); }
  else {
    const m = street.match(/^(.*?)[\s,]+(\d+[а-яa-z]?(?:\s*(?:корпус|корп|кор|к|строение|стр|с)\.?\s*\d+[а-я]?)*)$/i);
    if (m) { street = m[1]; house = m[2]; }
  }
  const one = re => (tail.match(re) || [])[1] || "";
  let kv = one(/(?:квартира(?:\s*\/\s*офис)?|офис|кв\.?)[\s,:]*(\d+)/i);
  if (cut && /кв\.?\s*\d+$/i.test(tail)) kv = ""; // номер мог обрезаться
  return {
    street: street.trim().replace(/^ул\.\s*/i, "улица "), house: house.trim(),
    p: one(/подъезд\s*(\d+)/i), fl: one(/этаж\s*(\d+)/i), kv,
    dom: one(/домофон\s*(.*?)(?=[,.]?\s*(?:этаж|кв\.)|$)/i).replace(/[,.]$/, "").replace(/[,.]\s*эт?а?$/i, "").trim().replace(/.+/, fixDom).replace(/онсерж/i, "онсьерж"),
  };
}

export const houseKey = h => h.toLowerCase().replace(/ё/g, "е").replace(/a/g, "а").replace(/k/g, "к")
  .replace(/корпус|корп|кор/g, "к").replace(/строение|стр/g, "с").replace(/[\s.]/g, "").replace(/к[li|]/g, "к1")
  .replace(/(?<=к)з|(?<=\d)з/g, "3").replace(/(?<=\d)о/g, "0");
export const fullStreet = s => /улица|проспект|переулок|проезд|шоссе|бульвар|набережная|площадь|квартал|аллея|тупик/i.test(s) ? s : "улица " + s;

// дома района лежат рядом с приложением: сторонняя карта нужна только для чужих улиц
let geo;
async function localGeo() {
  if (!geo) try { const r = await fetch(new URL("geo.json", import.meta.url)); if (r.ok) geo = await r.json(); } catch (e) {}
  return geo || {};
}

async function askMap(streets, found) {
  const box = "(55.1,36.8,56.1,38.0)";
  const q = "[out:json][timeout:60];(" + streets.map(s => {
    const v = JSON.stringify(s);
    return `nwr["addr:street"=${v}]${box};nwr["addr:place"=${v}]${box};`;
  }).join("") + ");out center tags;";
  const r = await fetch("https://overpass-api.de/api/interpreter", { signal: AbortSignal.timeout(12000), method: "POST", body: new URLSearchParams({ data: q }) });
  if (!r.ok) return;
  for (const e of (await r.json()).elements) {
    const t = e.tags, c = e.center || e;
    const key = (t["addr:street"] || t["addr:place"]) + "|" + houseKey(t["addr:housenumber"] || "");
    if (!found.has(key)) found.set(key, []);
    found.get(key).push([+c.lat.toFixed(6), +c.lon.toFixed(6)]);
  }
}

async function locate(groups) {
  const streets = [...new Set(groups.filter(g => g.street && g.house).map(g => fullStreet(g.street)))];
  if (!streets.length) return;
  const local = await localGeo(), found = new Map(), missing = streets.filter(s => !local[s]);
  for (const s of streets) for (const [h, pts] of Object.entries(local[s] || {})) found.set(s + "|" + h, pts);
  if (missing.length) try { await askMap(missing, found); } catch (e) {}
  const seen = [];
  // номера, которого нет на карте, обычно имеют один лишний символ: «111к3» это 11к3
  for (const g of groups) {
    if (!g.house) continue;
    const at = h => found.has(fullStreet(g.street) + "|" + h), h = houseKey(g.house);
    if (at(h)) continue;
    const near = [...new Set([...h].map((_, i) => h.slice(0, i) + h.slice(i + 1)))].filter(at);
    const best = near.find(x => x.endsWith("а")) || near[0];
    if (best) { g.house = best; g.name = g.name.slice(0, g.name.lastIndexOf(", ") + 2) + best.replace(/(\d[а-я]?)к/, "$1 к"); }
  }
  const hit = groups.map(g => {
    const at = h => found.get(fullStreet(g.street) + "|" + h), h = houseKey(g.house);
    return [g, at(h) || (/^\d{3}$/.test(h) ? at(h.slice(0, -1) + "к" + h.at(-1)) : undefined) || at(h.replace(/ба$/, "а")) || at(h.replace(/с\d+$/, "")) || (/^\d{3}/.test(h) ? at(h.slice(1)) || at(h.replace(/(\d)\1/, "$1")) : undefined)];
  });
  for (const [, list] of hit) if (list && list.length === 1) seen.push(list[0]);
  const mid = [0, 1].map(i => seen.map(p => p[i]).sort()[seen.length >> 1] ?? [55.75, 37.6][i]);
  const far = p => Math.hypot(p[0] - mid[0], (p[1] - mid[1]) * 0.56);
  for (const [g, list] of hit) g.ll = list ? [...list].sort((a, b) => far(a) - far(b))[0] : null;
}

// склад на Кавказском бульваре: отсюда выезд и сюда возврат (по геозамеру 29.12). Та же точка в route.html
export const DEPOT = [55.62531, 37.6349];

// порядок объезда: старт фиксирован, конец свободный; перестановки и развороты участков
export function shortest(T, start, extra) {
  const n = T.length, cost = p => p.reduce((s, x, i) => (i ? s + T[p[i - 1]][x] : s), extra ? extra(p) : 0);
  let best = null, bestCost = Infinity, seed = 1;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let t = 0; t < 40; t++) {
    let p = [...T.keys()].filter(i => i !== start);
    for (let i = p.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    p.unshift(start);
    let c = cost(p), better = true;
    while (better) {
      better = false;
      for (let len = 1; len < n; len++) for (let i = 1; i + len <= n; i++) {
        const seg = p.slice(i, i + len), rest = [...p.slice(0, i), ...p.slice(i + len)];
        for (let j = 1; j <= rest.length; j++) for (const g of [seg, [...seg].reverse()]) {
          const q = [...rest.slice(0, j), ...g, ...rest.slice(j)], d = cost(q);
          if (d < c - 0.5) { p = q; c = d; better = true; j = rest.length; break; }
        }
      }
    }
    if (c < bestCost) { best = p; bestCost = c; }
  }
  return best;
}

// время в пути: напрямую, а если не вышло, через свой запасной адрес
export async function osrm(path) {
  for (const base of ["https://router.project-osrm.org/", "https://log.arnomake.com/osrm/"]) try {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(7000) });
    if (r.ok) return await r.json();
  } catch (e) {}
  throw new Error("нет времени в пути");
}

// точки уже загруженного списка берём из свежей карты домов; далеко переехавшие не трогаем
export async function refit(houses) {
  const todo = houses.filter(h => h.ll && h.name.includes(", "));
  const copy = todo.map(h => {
    const a = parseAddress("Москва, " + h.name.replace("пр-т", "проспект"));
    return { street: a.street, house: a.house, name: h.name };
  });
  await locate(copy);
  todo.forEach((h, i) => { if (copy[i].ll && meters(copy[i].ll, h.ll) < 150) h.ll = copy[i].ll; });
}

// чиним уже загруженный список: ищем дома без координат и с мусором в адресе, склеиваем совпавшие
export async function repair(houses) {
  const todo = houses.filter(h => h.name.includes(", ") && (!h.ll || /\/|квартира|офис/i.test(h.name)));
  const copy = todo.map(h => {
    const a = parseAddress("Москва, " + h.name.replace("пр-т", "проспект"));
    return { street: a.street, house: a.house, kv: a.kv, name: a.house ? nameOf(a.street, a.house) : h.name };
  });
  if (!copy.length) return null;
  await locate(copy);
  let changed = false;
  todo.forEach((h, i) => {
    const c = copy[i];
    if (!c.ll || (h.ll && c.name === h.name)) return;
    h.ll = c.ll; h.name = c.name; changed = true;
    if (c.kv) for (const a of h.a) if (!/кв /.test(a.where)) a.where = [a.where, "кв " + c.kv].filter(Boolean).join(", ");
  });
  if (!changed) return null;
  const same = new Map();
  for (const h of houses) same.has(h.name) ? same.get(h.name).a.push(...h.a) : same.set(h.name, h);
  return [...same.values()];
}

// Куда подъезжать: h.e — подъезды дома из OpenStreetMap, h.s — точки остановки у нужных подъездов по порядку.
// Нет подъездов на карте — едем к самому дому
let doors;
const entranceOf = a => +(a.where.match(/подъезд (\d+)/) || [])[1] || 0;
export async function addDoors(houses) {
  doors ??= await fetch(new URL("entrances.json", import.meta.url)).then(r => r.ok ? r.json() : undefined).catch(() => undefined);
  if (!doors) return;
  for (const h of houses) {
    delete h.e; delete h.s;
    if (!h.ll || !h.name.includes(", ")) continue;
    const a = parseAddress("Москва, " + h.name.replace("пр-т", "проспект"));
    const list = doors[fullStreet(a.street)]?.[houseKey(a.house)] || {};
    const nums = [...new Set(h.a.map(entranceOf).filter(Boolean))].sort((x, y) => x - y).filter(n => list[n] && meters(list[n], h.ll) < 400);
    if (!nums.length) continue;
    h.e = Object.fromEntries(nums.map(n => [n, list[n]]));
    // соседние подъезды (ближе 40 м) это одна остановка
    h.s = nums.map(n => list[n]).reduce((s, p) => (s.length && meters(s.at(-1), p) <= 40 ? s : [...s, p]), []);
  }
}
const enter = h => h.s?.[0] || h.ll, leave = h => h.s?.at(-1) || h.ll;

// Правила порядка объезда (заданы курьером):
// 1. в заказы с ограничением по времени успеваем к сроку; начинать с них не обязательно;
// 2. по дороге к сроку берём всё, что успеваем, а не объезжаем срочные отдельно с возвратом;
// 3. стороны ул. Островитянова это разные группы: сначала заканчиваем одну, потом переезжаем;
// 4. выезжаем со склада и на склад возвращаемся: обе дороги входят в расчёт;
// 5. заехали в блок домов: закрываем всё соседнее и больше туда не возвращаемся.
// Черта улицы (долгота, широта) из OpenStreetMap
const BARRIERS = [[[37.4797,55.64976],[37.48225,55.64894],[37.4848,55.64717],[37.48735,55.64651],[37.4899,55.64558],[37.49244,55.64457],[37.49499,55.64366],[37.49754,55.64234],[37.50009,55.64172],[37.50264,55.64041],[37.50519,55.63959],[37.50774,55.63869],[37.51029,55.63736],[37.51284,55.63654],[37.51539,55.63564],[37.51794,55.63497],[37.52049,55.63426],[37.52304,55.63376],[37.52559,55.63332],[37.52814,55.63255],[37.53068,55.632],[37.53323,55.63167],[37.53578,55.63185],[37.53833,55.63219],[37.54088,55.63267]]];
const CROSS = 1200, METER = 0.2; // штраф за переезд на другую сторону (сек) и вес расстояния (сек за метр)
const NEAR = 220, SKIP = 600; // соседний дом (м) и штраф за переезд дальше, пока он не закрыт (сек)
// те же нормы, что MODEL в route.html, в минутах
const NORM = { order: 7, entrance: 10, park: 3 };

// с какой стороны улицы точка: 1 севернее, -1 южнее, 0 улица рядом с ней не проходит
export function side([lat, lon], line) {
  const i = line.findIndex(p => p[0] >= lon);
  if (i < 0 || lon < line[0][0]) return 0;
  const a = line[Math.max(i - 1, 0)], b = line[i], y = a[1] + (b[1] - a[1]) * (b[0] === a[0] ? 0 : (lon - a[0]) / (b[0] - a[0]));
  return lat > y ? 1 : -1;
}
const meters = (a, b) => Math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 63000);
const due = h => Math.min(...h.a.filter(a => a.late).map(a => { const [x, y] = (a.till || "18:00").split(":"); return x * 3600 + y * 60; }));
const orders = h => h.a.length;

// date: день доставки; до 12:00 и на будущий день считаем выезд в 12:00
export async function order(houses, date, begin = DEPOT) {
  await addDoors(houses);
  const known = houses.filter(h => h.ll), rest = houses.filter(h => !h.ll);
  if (known.length < 2) return [...known, ...rest];
  // точка 0 это начало пути (склад, а посреди смены последний выполненный дом), потом дома, последняя это склад
  // у дома с подъездами две точки: куда въезжаем (pts) и откуда уезжаем (ends)
  const pts = [begin, ...known.map(enter), DEPOT], ends = [begin, ...known.map(leave), DEPOT], back = pts.length - 1;
  // свой граф дорог: дворы дешевле больших улиц. Если точка вне района или файла нет, считаем по OSRM
  const net = (await loadRoads())?.table(ends, pts, DEPOT);
  let T = net?.time;
  if (!T) try { T = (await osrm("table/v1/driving/" + pts.map(p => p[1] + "," + p[0]).join(";") + "?annotations=duration")).durations; }
  // карта не ответила: считаем по прямой, 22 км/ч с крюком
  catch (e) { T = pts.map(a => pts.map(b => meters(a, b) * 1.35 / 22 * 3.6)); }
  const sides = pts.map(p => BARRIERS.map(line => side(p, line)));
  // что выбирать: «цена» дороги с перевесом дворов; сроки ниже считаются по настоящему времени T
  const full = (net?.cost || T).map((row, i) => row.map((t, j) => t + METER * meters(ends[i], pts[j]) + CROSS * sides[i].filter((s, k) => s * sides[j][k] < 0).length));
  const C = full.slice(0, back).map(row => row.slice(0, back));
  const now = new Date(), today = date === now.toLocaleDateString("sv");
  const from = Math.max(12 * 3600, today ? now.getHours() * 3600 + now.getMinutes() * 60 : 0);
  const limits = [Infinity, ...known.map(due)], stay = [0, ...known.map(h => (NORM.park + NORM.order * orders(h) + NORM.entrance * (new Set(h.a.map(a => (a.where.match(/подъезд (\d+)/) || [])[1])).size - 1)) * 60)];
  const traffic = t => (t >= 17 * 3600 && t < 20 * 3600 ? 1.5 : 1.2);
  // опоздание к сроку в сто раз дороже лишней дороги; к первому дому выезжаем так, чтобы быть там в начале смены
  const late = p => {
    let t = from, over = 0;
    for (let i = 1; i < p.length; i++) {
      const x = p[i];
      if (i > 1) t += T[p[i - 1]][x] * traffic(t);
      if (t + (NORM.park + NORM.order) * 60 > limits[x]) over += t + (NORM.park + NORM.order) * 60 - limits[x];
      t += stay[x];
    }
    return over * 100;
  };
  // блок домов закрываем целиком: пока у пройденных домов есть незакрытые соседи, уезжать дальше дорого
  const near = pts.map((p, i) => pts.map((_, j) => j).filter(j => i && j && i < back && j < back && j !== i && meters(p, pts[j]) <= NEAR && sides[i].every((s, k) => s * sides[j][k] >= 0)));
  const skipped = p => {
    const done = new Uint8Array(pts.length), open = new Uint8Array(pts.length);
    let waiting = 0, n = 0;
    for (let k = 1; k < p.length - 1; k++) {
      const x = p[k];
      done[x] = 1;
      if (open[x]) waiting--;
      for (const j of near[x]) if (!done[j] && !open[j]) { open[j] = 1; waiting++; }
      if (meters(pts[x], pts[p[k + 1]]) > NEAR) n += waiting;
    }
    return n * SKIP;
  };
  const extra = p => full[p.at(-1)][back] + late(p) + skipped(p);
  return [...shortest(C, 0, extra).slice(1).map(i => known[i - 1]), ...rest];
}

const nameOf = (street, house) => street.replace(/^улица\s+/i, "").replace("проспект", "пр-т") + ", " + houseKey(house).replace(/(\d[а-я]?)к/, "$1 к");

export function group(cards) {
  const groups = new Map();
  for (const card of cards) {
    const a = { ...parseAddress(card.addr), ...card.fix, ...card.place };
    const key = a.house ? fullStreet(a.street).toLowerCase() + "|" + houseKey(a.house) : "?";
    if (!groups.has(key)) {
      const name = a.house ? nameOf(a.street, a.house) : "Адрес не распознан";
      groups.set(key, { name, street: a.street, house: a.house, a: [] });
    }
    const where = [a.p && "подъезд " + a.p, a.fl && "этаж " + a.fl, a.kv && "кв " + a.kv].filter(Boolean).join(", ");
    const late = !!card.till && +card.till.split(":")[0] < 23;
    const pics = {};
    if (card.page?.img) {
      const all = card.lines.map(l => l.box);
      pics.src = cut(card.page, [{ x0: Math.min(...all.map(b => b.x0)), y0: all[0].y0, x1: Math.max(...all.map(b => b.x1)), y1: all.at(-1).y1 }], 0, 0.7);
      const dom = range(card.lines, /домоф|омофон/i, /^(этаж|кв\b|кв\.)/i);
      if (dom && !card.sure) pics.img = cut(card.page, dom, 48, 0.85);
      if (card.doubt) {
        const flat = range(card.lines, /^(этаж|кв\.)/i, null, true);
        if (flat) pics.flat = cut(card.page, flat, 48, 0.85);
      }
    }
    groups.get(key).a.push({ c: card.c, weak: card.weak || undefined, who: card.who, where, dom: a.dom, q: card.q, ret: card.ret, late, till: card.till, ...pics, p: +a.p || 99, fl: +a.fl || 0 });
  }
  return [...groups.values()];
}

// сверка прочтений одной карточки. Домофон почти всегда начинается с номера квартиры: это главная проверка.
const canon = v => (v || "").toLowerCase().replace(/[\s.]+/g, "").replace(/з(?=\d|в)|(?<=\d)з/g, "3").replace(/["”“']/g, "*").replace(/\/(?=[кв])/g, "");
function tally(values) {
  const m = new Map();
  for (const x of values.filter(Boolean)) {
    const k = canon(x), old = m.get(k);
    // из равных показываем прочтение без мусорной «/»
    m.set(k, { v: old && !old.v.includes("/") ? old.v : x, n: (old?.n || 0) + 1 });
  }
  return [...m.values()].sort((a, b) => b.n - a.n);
}
const byFlat = (dom, kv) => !!kv && !!dom && new RegExp("^\\D{0,2}" + kv.replace(/\W/g, "\\$&") + "(?!\\d)").test(dom);

export function decide(reads) {
  const kvs = tally(reads.map(r => r.kv)), floors = tally(reads.map(r => r.fl)), ps = tally(reads.map(r => r.p));
  const backed = kvs.filter(k => reads.some(r => byFlat(r.dom, k.v)));
  const kv = backed.length === 1 ? backed[0].v : kvs[0]?.v || "";
  // буква в конце номера иногда читается как лишний ноль
  const zero = v => kv && v ? v.replace(new RegExp("^(\\D{0,2}" + kv.replace(/\W/g, "\\$&") + ")0(?=[вВ]$)"), "$1") : v;
  const doms = tally(reads.map(r => zero(r.dom))), match = doms.filter(d => byFlat(d.v, kv));
  let dom = zero(reads[0].dom) || doms[0]?.v || "", sure = false;
  if (match.length && (match.length === 1 || match[0].n > match[1].n)) { dom = match[0].v; sure = true; }
  else if (doms.length === 1 && doms[0].n > 1 && !/\d[ОЭТБо]|[ОЭТБ]\d/.test(doms[0].v)) { dom = doms[0].v; sure = true; }
  // повторы цифр («9989» и «999989») распознавание путает: если есть вариант короче, не угадываем
  const squeeze = v => canon(v).replace(/(\d)\1+/g, "$1");
  if (sure && doms.some(d => canon(d.v) !== canon(dom) && d.v.length < dom.length && squeeze(d.v) === squeeze(dom))) sure = false;
  return { kv, fl: floors[0]?.v || "", p: ps[0]?.v || "", dom, sure, doubt: (backed.length !== 1 && kvs.length > 1) || floors.length > 1 };
}

// адресные строки одной карточки (или заданные рамки) крупно, чёрным по белому; thr даёт чёрно-белый вариант
function zoom(card, scale, thr, only) {
  const { img, k } = card.page, ls = only || card.lines.slice(1).filter(l => !/Доставка|клиенту|шт\s*$/i.test(l.text));
  if (!ls.length) return null;
  const x0 = Math.max(0, Math.min(...ls.map(l => l.box.x0)) / k - 8), y0 = Math.max(0, Math.min(...ls.map(l => l.box.y0)) / k - 6);
  const x1 = Math.min(img.width, Math.max(...ls.map(l => l.box.x1)) / k + 8), y1 = Math.min(img.height, Math.max(...ls.map(l => l.box.y1)) / k + 6);
  const s = scale * 591 / img.width, w = Math.round((x1 - x0) * s), h = Math.round((y1 - y0) * s);
  const c = document.createElement("canvas");
  c.width = w + 60; c.height = h + 60;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(img, x0, y0, x1 - x0, y1 - y0, 30, 30, w, h);
  const d = g.getImageData(30, 30, w, h), p = d.data, gray = i => p[i] * 0.3 + p[i + 1] * 0.6 + p[i + 2] * 0.1;
  let bg = 0;
  for (let i = 0; i < 200; i += 4) bg += gray(i) / 50;
  for (let i = 0; i < p.length; i += 4) {
    let v = bg < 128 ? 255 - gray(i) : gray(i);
    if (thr) v = v < thr ? 0 : 255;
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  const paper = thr ? 255 : bg < 128 ? 255 - bg : bg;
  g.fillStyle = `rgb(${paper},${paper},${paper})`;
  g.fillRect(0, 0, c.width, c.height);
  g.putImageData(d, 30, 30);
  return c;
}

const oneLine = t => t.replace(/-\n/g, "-").replace(/\n+/g, " ").trim();

// есть ли такой дом на карте; null: улицы нет в нашей копии, проверить нечем
function onMap(geo, a) {
  const list = geo[fullStreet(a.street)];
  return list ? !!list[houseKey(a.house)] : null;
}

// сомнительное перечитываем крупным планом: номер заказа с лишним знаком и дом, которого нет на карте
export async function recheck(cards) {
  const geo = await localGeo();
  const bad = card => { const a = parseAddress(card.addr); return !a.house || onMap(geo, a) === false; };
  const todo = cards.filter(c => c.page?.img && (c.weak || bad(c)));
  if (!todo.length) return;
  const worker = await window.Tesseract.createWorker(["rus"]);
  const read = async (card, mode, scale, boxes) => {
    const crop = zoom(card, scale, 0, boxes);
    if (!crop) return "";
    await worker.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await worker.recognize(crop);
    crop.width = crop.height = 0;
    return oneLine(data.text);
  };
  try {
    for (const card of todo) try {
      if (card.weak) {
        const word = card.lines[0].words.find(w => /\d{4}/.test(w.text));
        const code = word && (await read(card, "7", 3, [{ box: word.box }])).match(/(?<!\d)\d{4}(?!\d)/)?.[0];
        if (code && !cards.some(c => c !== card && c.c === code)) { card.c = code; card.weak = false; }
      }
      if (bad(card)) for (const scale of [3, 2, 4]) {
        const a = parseAddress(await read(card, "6", scale));
        if (a.house && onMap(geo, a)) { card.place = { street: a.street, house: a.house }; break; }
      }
    } catch (e) { console.warn("перепроверить не вышло", e); }
  } finally { await worker.terminate(); }
}

// спорные карточки перечитываем крупным планом ещё двумя способами и решаем по большинству
export async function verify(cards, second) {
  let worker;
  try {
    for (const card of cards) {
      const reads = [card, second.find(c => sameCard(c, card) && c !== card)].filter(Boolean).map(c => parseAddress(c.addr));
      const [a, b] = reads;
      const lost = a.kv && (!a.fl || !a.p);
      const agreed = b && !lost && a.p === b.p && a.fl === b.fl && a.kv === b.kv && a.dom === b.dom && (!a.dom || byFlat(a.dom, a.kv));
      if (!agreed && card.page?.img) try {
        if (!worker) {
          worker = await window.Tesseract.createWorker(["rus"]);
          await worker.setParameters({ tessedit_pageseg_mode: "6" });
        }
        for (const [scale, thr] of [[3, 0], [3.5, 140]]) {
          const crop = zoom(card, scale, thr);
          if (!crop) continue;
          const { data } = await worker.recognize(crop);
          crop.width = crop.height = 0;
          reads.push(parseAddress(oneLine(data.text)));
        }
      } catch (e) { console.warn("перечитать не вышло", e); }
      const { kv, fl, p, dom, sure, doubt } = decide(reads);
      Object.assign(card, { fix: { kv, fl, dom, ...(p && { p }) }, sure, doubt });
    }
  } finally { await worker?.terminate(); }
}

// одна и та же карточка из разных проходов и скринов: надёжно прочитанный номер важнее
const twin = (a, b) => a.who === b.who && a.addr.slice(-25) === b.addr.slice(-25);
export function unite(first, second) {
  const cards = first.filter(c => !c.weak || !first.some(o => o !== c && !o.weak && twin(o, c)));
  for (const card of second) {
    const known = cards.find(c => sameCard(c, card));
    if (known) { if (!card.weak) known.weak = false; continue; }
    const same = cards.find(c => twin(c, card) && !!c.ret === !!card.ret);
    if (!same && card.c[0] === "?" && cards.some(c => c.addr.slice(-25) === card.addr.slice(-25))) continue;
    if (!same) cards.push(card);
    else if ((same.weak || same.c[0] === "?") && !card.weak && card.c[0] !== "?") { same.c = card.c; same.weak = false; }
  }
  return halves(cards);
}

// карточка без номера, повторяющая прочитанную (тот же дом, квартира и количество), это она же
export function dropEchoes(cards) {
  const key = c => { const a = parseAddress(c.addr); return [houseKey(a.street + a.house), a.p, a.kv].join("|"); };
  return cards.filter(c => c.c[0] !== "?" || !cards.some(o => o !== c && o.c[0] !== "?" && key(o) === key(c) && (!c.q || o.q === c.q || o.c.startsWith("hub"))));
}

// дата маршрута из шапки приложения: «29 декабря, МСК_…»
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
export function shotDate(pages, now = new Date()) {
  for (const line of pages.flatMap(p => p.lines)) {
    const m = line.text.match(new RegExp("(\\d{1,2})\\s+(" + MONTHS.join("|") + ")", "i"));
    if (!m) continue;
    const month = MONTHS.indexOf(m[2].toLowerCase());
    const year = now.getFullYear() + (month === 0 && now.getMonth() === 11 ? 1 : 0);
    return new Date(year, month, +m[1]).toLocaleDateString("sv");
  }
  return "";
}

export async function buildRoute(files, progress) {
  const pages = await readShots(files, progress);
  const first = parseCards(pages);
  const { cards, expected } = first;
  // второй проход в другом масштабе: добирает пропущенное и проверяет этаж с квартирой
  const more = parseCards(await readShots(files, t => progress("Перепроверяю. " + t), 2400));
  let all = unite(cards, more.cards);
  await verify(all, more.cards);
  progress("Перепроверяю адреса по карте…");
  await recheck(all);
  all = dropEchoes(all);
  first.expected ||= more.expected;
  if (!all.length) throw new Error("на скринах не нашлось заказов");
  const groups = group(all);
  for (const b of bitmaps.values()) b.close();
  bitmaps.clear();
  progress("Ищу дома на карте…");
  await locate(groups);
  progress("Строю маршрут…");
  const same = new Map(), merged = [];
  for (const g of [...groups].sort((a, b) => b.a.length - a.a.length)) {
    const key = g.ll && g.ll.join();
    if (key && same.has(key)) same.get(key).a.push(...g.a);
    else { if (key) same.set(key, g); merged.push(g); }
  }
  merged.sort((a, b) => groups.indexOf(a) - groups.indexOf(b));
  let houses = merged;
  try { houses = await order(merged, shotDate(pages)); } catch (e) {}
  const noMap = merged.filter(g => !g.ll).length;
  let n = 0;
  return {
    expected: first.expected, count: all.length, noMap, date: shotDate(pages),
    houses: houses.map((h, i) => ({
      name: h.name, ll: h.ll || null, ...(h.s && { e: h.e, s: h.s }),
      a: h.a.sort((x, y) => x.p - y.p || y.fl - x.fl).map(({ p, fl, ...a }) => ({ ...a, n: ++n, h: i })),
    })),
  };
}
