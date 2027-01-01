// Дорога по своему графу из OpenStreetMap (roads.json): дворы в приоритете, большие улицы дороже.
// Публичный OSRM веса дорог не настраивает, поэтому порядок, линия на карте и время считаются здесь.

// классы дорог: 0 двор, 1 тихая улица, 2 районная, 3 большая, 4 проспект/шоссе, 5 грунтовка
const SPEED = [15, 25, 40, 50, 60, 8].map(v => v / 3.6); // м/с без пробок: для времени
const PREF = [1, 1, 1.25, 1.5, 1.6, 3];                 // «цена» метра: для выбора дороги
const HOME = [2.5, 2.2, 1, 1, 1, 5];                   // обратно на склад едем поздно: по улицам, не дворами
const SEC = 0.12;                                       // сек за метр «цены» (около 30 км/ч)
const ARCH = 60;                                        // надбавка за арку (сек): лучше объехать снаружи, даже на 300 м дальше
const CLOSED = 5;                                       // проезд с запретом в OSM: во сколько раз дороже
const GATE = [0, 90, 400, 3000];                        // штраф в цене: ничего, шлагбаум/ворота, закрытые, столбики
const WAIT = [0, 20, 40, 120];                          // сколько на них теряется времени, сек

const meters = (a, b) => Math.hypot((a[0] - b[0]) * 111200, (a[1] - b[1]) * 62600);

export function router(data) {
  const V = data.v.length / 2, at = i => [data.v[2 * i] / 1e5, data.v[2 * i + 1] / 1e5];
  const out = Array.from({ length: V }, () => []), degree = new Uint8Array(V);
  // направленные отрезки: 2i по ходу ребра, 2i+1 обратно
  const E = data.e.map(([a, b, cls, flags, ...rest], i) => {
    const line = [at(a)];
    for (let k = 0, [la, lo] = [data.v[2 * a], data.v[2 * a + 1]]; k < rest.length; k += 2) line.push([(la += rest[k]) / 1e5, (lo += rest[k + 1]) / 1e5]);
    line.push(at(b));
    const along = [0];
    for (let k = 1; k < line.length; k++) along.push(along[k - 1] + meters(line[k - 1], line[k]));
    const len = along.at(-1), closed = flags & 2 ? CLOSED : 1, arch = flags & 4 ? ARCH : 0;
    out[a].push(2 * i); degree[a]++; degree[b]++;
    if (!(flags & 1)) out[b].push(2 * i + 1);
    return { a, b, cls, flags, line, along, len, cost: len * PREF[cls] * closed * SEC + arch, home: len * HOME[cls] * closed * SEC + arch, time: len / SPEED[cls] };
  });
  const from = d => d & 1 ? E[d >> 1].b : E[d >> 1].a, to = d => d & 1 ? E[d >> 1].a : E[d >> 1].b;
  const bearing = (p, q) => Math.atan2((q[1] - p[1]) * 62600, (q[0] - p[0]) * 111200);
  const head = E.map(e => [bearing(e.line[0], e.line[1]), bearing(e.line.at(-1), e.line.at(-2))]);
  const tail = E.map(e => [bearing(e.line.at(-2), e.line.at(-1)), bearing(e.line[1], e.line[0])]);
  const ban = new Set(data.ban), only = new Map(data.only);
  // склеивать ключи на каждом шаге дорого: запреты проверяем только там, где они есть
  const ruled = new Set([...data.ban, ...data.only.map(x => x[0])].map(k => +k.split(",")[1]));

  // поворот с отрезка d на n: [цена, время] или null, если так ехать нельзя
  function turn(d, n) {
    const v = to(d), i = d >> 1, j = n >> 1;
    if (i === j && degree[v] > 1) return null; // разворот только в тупике
    if (ruled.has(v) && (ban.has(i + "," + v + "," + j) || (only.has(i + "," + v) && only.get(i + "," + v) !== j))) return null;
    const gate = data.bar[v] || 0;
    let cost = GATE[gate], time = WAIT[gate];
    if (i === j) { cost += 40; time += 30; }
    else if (degree[v] > 2) {
      let angle = head[j][n & 1] - tail[i][d & 1];
      if (angle > Math.PI) angle -= 2 * Math.PI; else if (angle < -Math.PI) angle += 2 * Math.PI; // по часовой (направо) плюс
      if (Math.abs(angle) > 0.8) {
        const left = angle < 0 && Math.max(E[i].cls, E[j].cls) >= 2;
        cost += left ? 30 : 8; time += left ? 20 : 5;
      }
    }
    return [cost, time];
  }

  // сетка для поиска ближайшего проезда
  const CELL = 0.003, grid = new Map(), key = (a, b) => a + ":" + b;
  E.forEach((e, i) => {
    for (let k = 1; k < e.line.length; k++) {
      const [p, q] = [e.line[k - 1], e.line[k]];
      for (let a = Math.floor(Math.min(p[0], q[0]) / CELL); a <= Math.floor(Math.max(p[0], q[0]) / CELL); a++)
        for (let b = Math.floor(Math.min(p[1], q[1]) / CELL); b <= Math.floor(Math.max(p[1], q[1]) / CELL); b++) {
          const c = key(a, b);
          grid.has(c) ? grid.get(c).push([i, k]) : grid.set(c, [[i, k]]);
        }
    }
  });
  // точка на графе: к дому подъезжают со двора, поэтому большие улицы берём неохотно
  function snap(p) {
    let best = null;
    const a = Math.floor(p[0] / CELL), b = Math.floor(p[1] / CELL);
    for (let x = a - 2; x <= a + 2; x++) for (let y = b - 2; y <= b + 2; y++) for (const [i, k] of grid.get(key(x, y)) || []) {
      const e = E[i], s = e.line[k - 1], q = e.line[k];
      const dx = (q[0] - s[0]) * 111200, dy = (q[1] - s[1]) * 62600, px = (p[0] - s[0]) * 111200, py = (p[1] - s[1]) * 62600;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      const dist = Math.hypot(px - t * dx, py - t * dy), score = dist + (e.cls >= 2 ? 40 : 0) + (e.flags & 2 ? 25 : 0) + (e.flags & 4 ? 40 : 0) + (e.cls === 5 ? 60 : 0);
      if (!best || score < best.score) best = { score, dist, i, frac: (e.along[k - 1] + t * (e.along[k] - e.along[k - 1])) / (e.len || 1), point: [s[0] + t * (q[0] - s[0]), s[1] + t * (q[1] - s[1])], seg: k };
    }
    return best && best.dist < 400 ? best : null;
  }

  // Дейкстра по отрезкам (так учитываются повороты) от одной точки сразу до нескольких
  const N = 2 * E.length, D = new Float64Array(N), T = new Float64Array(N), M = new Float64Array(N), P = new Int32Array(N);
  function search(src, targets, w = "cost") {
    D.fill(Infinity);
    const heap = [], push = (c, d) => {
      let i = heap.length;
      for (let up; i && heap[up = (i - 1) >> 1][0] > c; i = up) heap[i] = heap[up];
      heap[i] = [c, d];
    }, pop = () => {
      const top = heap[0], last = heap.pop();
      let i = 0;
      for (let k; (k = 2 * i + 1) < heap.length; i = k) {
        if (k + 1 < heap.length && heap[k + 1][0] < heap[k][0]) k++;
        if (heap[k][0] >= last[0]) break;
        heap[i] = heap[k];
      }
      if (heap.length) heap[i] = last;
      return top;
    };
    const best = targets.map(() => null), wanted = new Map();
    targets.forEach((t, n) => {
      for (const d of [2 * t.i, 2 * t.i + 1]) if (!(d & 1 && E[t.i].flags & 1)) (wanted.get(d) || wanted.set(d, []).get(d)).push([n, d & 1 ? 1 - t.frac : t.frac]);
    });
    const offer = (n, cost, time, len, prev, d) => { if (!best[n] || cost < best[n].cost) best[n] = { cost, time, len, prev, d }; };
    const e = E[src.i];
    for (const d of [2 * src.i, 2 * src.i + 1]) {
      if (d & 1 && e.flags & 1) continue;
      const done = d & 1 ? 1 - src.frac : src.frac, rest = 1 - done;
      for (const [n, f] of wanted.get(d) || []) if (f >= done) offer(n, e[w] * (f - done), e.time * (f - done), e.len * (f - done), -1, d);
      D[d] = e[w] * rest; T[d] = e.time * rest; M[d] = e.len * rest; P[d] = -1; push(D[d], d);
    }
    while (heap.length) {
      const [c, d] = pop();
      if (c > D[d]) continue;
      if (best.every(b => b && b.cost <= c)) break;
      for (const n of out[to(d)]) {
        const x = turn(d, n);
        if (!x) continue;
        const s = E[n >> 1], cost = c + x[0], time = T[d] + x[1];
        for (const [k, f] of wanted.get(n) || []) offer(k, cost + s[w] * f, time + s.time * f, M[d] + s.len * f, d, n);
        if (cost + s[w] < D[n]) { D[n] = cost + s[w]; T[n] = time + s.time; M[n] = M[d] + s.len; P[n] = d; push(D[n], n); }
      }
    }
    return best;
  }

  // кусок ребра от доли a до доли b (a > b: в обратную сторону)
  function slice(i, a, b) {
    const e = E[i], point = f => {
      const s = f * e.len;
      let k = 1;
      while (k < e.line.length - 1 && e.along[k] < s) k++;
      const t = (s - e.along[k - 1]) / (e.along[k] - e.along[k - 1] || 1);
      return [0, 1].map(j => e.line[k - 1][j] + t * (e.line[k][j] - e.line[k - 1][j]));
    };
    const mid = e.line.filter((_, k) => e.along[k] > Math.min(a, b) * e.len && e.along[k] < Math.max(a, b) * e.len);
    return [point(a), ...(a > b ? mid.reverse() : mid), point(b)];
  }

  function snapAll(points) {
    const s = points.map(snap);
    return s.every(Boolean) ? s : null;
  }

  // путь в точку home (склад) выбирается по крупным дорогам
  const isHome = (p, home) => !!home && p[0] === home[0] && p[1] === home[1];

  return {
    // матрица «откуда → куда» [lat, lon]: time сек без пробок, cost с предпочтением дорог. null: точка вне графа
    table(starts, ends, home) {
      const a = snapAll(starts), b = snapAll(ends);
      if (!a || !b) return null;
      const homes = ends.map(p => isHome(p, home));
      const rows = a.map(from => {
        const row = search(from, b.filter((_, i) => !homes[i])), back = homes.includes(true) ? search(from, b.filter((_, i) => homes[i]), "home") : [];
        let i = 0, j = 0;
        return homes.map(h => h ? back[j++] : row[i++]);
      });
      if (rows.some(r => r.some(x => !x))) return null;
      return { time: rows.map(r => r.map(x => x.time)), cost: rows.map(r => r.map(x => x.cost)), meters: rows.map(r => r.map(x => x.len)) };
    },
    // путь через точки по порядку: legs {time, meters, line, barriers}
    path(points, home) {
      const s = snapAll(points);
      if (!s) return null;
      const legs = [];
      for (let k = 1; k < s.length; k++) {
        const a = s[k - 1], b = s[k], [r] = search(a, [b], isHome(points[k], home) ? "home" : "cost");
        if (!r) return null;
        const chain = [];
        for (let d = r.prev; d >= 0; d = P[d]) chain.unshift(d);
        const end = d => d & 1 ? 0 : 1, start = d => d & 1 ? 1 : 0;
        let line;
        if (r.prev < 0) line = slice(a.i, a.frac, b.frac);
        else {
          line = slice(chain[0] >> 1, a.frac, end(chain[0]));
          for (const d of chain.slice(1)) line.push(...slice(d >> 1, start(d), end(d)));
          line.push(...slice(r.d >> 1, start(r.d), b.frac));
        }
        const used = [...chain, r.d], barriers = used.slice(1).filter(d => data.bar[from(d)]).map(d => ({ level: data.bar[from(d)], ll: at(from(d)) }));
        legs.push({ time: r.time, meters: r.len, line, barriers, classes: used.map(d => E[d >> 1].cls) });
      }
      return legs;
    },
  };
}

let ready = null;
// null, если файла нет или он не скачался: тогда считаем по OSRM, как раньше
export const loadRoads = () => ready ??= fetch(new URL("roads.json", import.meta.url))
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(router)
  .catch(() => { ready = null; return null; });
