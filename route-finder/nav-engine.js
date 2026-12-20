// 길찾기 엔진. OpenStreetMap 도로로 그래프를 만들고 다익스트라와 A* 로 경로를 찾는다.
// 화면 코드와 섞이지 않아 Node 로도 시험할 수 있다: node --test route-finder/nav-engine.test.mjs
(function (root) {
  'use strict';

  // 제한속도 표기가 없는 도로에 쓰는 기본값 (km/h). 실시간 교통이 아니다
  const DEFAULT_SPEED = { motorway: 100, trunk: 70, primary: 50, secondary: 50, tertiary: 40, unclassified: 30, residential: 30, living_street: 20 };
  // 회전할 때 더하는 시간 (초). 측정값이 아니라 가정이다
  const TURN = { left: 15, right: 5, uturn: 30 };

  const RAD = Math.PI / 180;
  function meters(aLat, aLng, bLat, bLng) {
    const s = Math.sin((bLat - aLat) * RAD / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin((bLng - aLng) * RAD / 2) ** 2;
    return 12742000 * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    return Math.atan2((b.lng - a.lng) * Math.cos(a.lat * RAD), b.lat - a.lat) / RAD;
  }
  // 두 방향의 차이. 양수면 오른쪽, 음수면 왼쪽
  const angle = (from, to) => ((to - from + 540) % 360) - 180;

  // ── 1. 도로 받기 ──
  function overpassQuery(b, small) {
    const kinds = 'motorway|trunk|primary|secondary|tertiary' + (small ? '|unclassified|residential|living_street' : '');
    return `[out:json][timeout:60];way[highway~"^(${kinds})(_link)?$"][access!~"^(no|private)$"](${b.s},${b.w},${b.n},${b.e})->.w;.w out geom;relation(bw.w)[type=restriction];out body;`;
  }

  function speedOf(tags) {
    const m = parseFloat(tags.maxspeed);
    if (m > 0) return /mph/.test(tags.maxspeed) ? m * 1.609 : m;
    const kind = tags.highway.replace('_link', '');
    const v = DEFAULT_SPEED[kind] || 30;
    return tags.highway.endsWith('_link') ? Math.min(v, 40) : v;
  }
  function directionOf(tags) {
    if (tags.oneway === '-1' || tags.oneway === 'reverse') return -1;
    if (tags.oneway === 'yes' || tags.oneway === '1' || tags.oneway === 'true') return 1;
    if (tags.oneway === 'no') return 0;
    return tags.junction === 'roundabout' || tags.highway === 'motorway' ? 1 : 0;
  }

  // ── 2. 그래프 만들기 ──
  // 노드는 교차로와 도로 끝, 간선은 그 사이의 도로 한 방향이다
  function buildGraph(osm) {
    const ways = osm.elements.filter(e => e.type === 'way' && e.nodes && e.geometry && e.nodes.length === e.geometry.length);
    const used = new Map();
    for (const w of ways) w.nodes.forEach((n, i) => used.set(n, (used.get(n) || 0) + (i === 0 || i === w.nodes.length - 1 ? 2 : 1)));

    const index = new Map(), nodes = [], edges = [];
    const nodeOf = (id, p) => {
      if (!index.has(id)) { index.set(id, nodes.length); nodes.push({ id, lat: p.lat, lng: p.lon, out: [] }); }
      return index.get(id);
    };
    const addEdge = (from, to, pts, len, way, speed) => {
      const n = pts.length;
      edges.push({ from, to, pts, len, way, sec: len / (speed / 3.6), speed, rev: -1, inB: bearing(pts[0], pts[1]), outB: bearing(pts[n - 2], pts[n - 1]) });
      return edges.length - 1;
    };
    for (const w of ways) {
      const dir = directionOf(w.tags), speed = speedOf(w.tags);
      let start = 0;
      for (let i = 1; i < w.nodes.length; i++) {
        if (used.get(w.nodes[i]) < 2) continue;
        const pts = w.geometry.slice(start, i + 1).map(p => ({ lat: p.lat, lng: p.lon }));
        let len = 0;
        for (let k = 1; k < pts.length; k++) len += meters(pts[k - 1].lat, pts[k - 1].lng, pts[k].lat, pts[k].lng);
        const a = nodeOf(w.nodes[start], w.geometry[start]), b = nodeOf(w.nodes[i], w.geometry[i]);
        start = i;
        if (!(len > 0)) continue;
        const f = dir >= 0 ? addEdge(a, b, pts, len, w.id, speed) : -1;
        const r = dir <= 0 ? addEdge(b, a, pts.slice().reverse(), len, w.id, speed) : -1;
        if (f >= 0 && r >= 0) { edges[f].rev = r; edges[r].rev = f; }
      }
    }
    edges.forEach((e, i) => nodes[e.from].out.push(i));
    const g = { nodes, edges, vmax: edges.reduce((m, e) => Math.max(m, e.speed), 1) / 3.6, ban: new Map(), only: new Map(), rules: 0 };

    // 회전 제한. 교차점(via)이 노드 하나인 것만 읽고, 도로(way)를 거치는 제한과 시간대별 제한은 읽지 않는다
    for (const r of osm.elements) {
      const kind = r.type === 'relation' && r.tags && r.tags.restriction;
      if (!kind || kind === 'no_u_turn') continue;   // 유턴은 search 에서 모두 막는다
      const pick = role => r.members.filter(m => m.role === role);
      const via = pick('via').filter(m => m.type === 'node')[0], from = pick('from'), to = pick('to');
      if (!via || !index.has(via.ref) || !from.length || !to.length) continue;
      for (const f of from) {
        const key = f.ref + '|' + index.get(via.ref), table = kind.startsWith('only_') ? g.only : kind.startsWith('no_') ? g.ban : null;
        if (!table) continue;
        if (!table.has(key)) table.set(key, new Set());
        to.forEach(t => table.get(key).add(t.ref));
      }
      g.rules++;
    }
    markMain(g);
    return g;
  }

  // 서로 오갈 수 있는 가장 큰 덩어리(강한 연결 요소)에만 출발·도착을 붙인다. 끊긴 도로에 붙으면 길이 없다
  function markMain(g) {
    const n = g.nodes.length, seen = new Uint8Array(n), order = [], into = Array.from({ length: n }, () => []);
    g.edges.forEach(e => into[e.to].push(e.from));
    for (let s = 0; s < n; s++) {
      if (seen[s]) continue;
      const stack = [[s, 0]]; seen[s] = 1;
      while (stack.length) {
        const top = stack[stack.length - 1], out = g.nodes[top[0]].out;
        if (top[1] < out.length) { const t = g.edges[out[top[1]++]].to; if (!seen[t]) { seen[t] = 1; stack.push([t, 0]); } }
        else { order.push(top[0]); stack.pop(); }
      }
    }
    const comp = new Int32Array(n).fill(-1); let best = -1, size = 0, c = 0;
    for (let i = n - 1; i >= 0; i--) {
      if (comp[order[i]] >= 0) continue;
      const stack = [order[i]]; comp[order[i]] = c; let k = 0;
      while (stack.length) { const v = stack.pop(); k++; for (const u of into[v]) if (comp[u] < 0) { comp[u] = c; stack.push(u); } }
      if (k > size) { size = k; best = c; }
      c++;
    }
    g.main = []; for (let i = 0; i < n; i++) if (comp[i] === best) g.main.push(i);
  }

  function nearestNode(g, p) {
    let best = -1, d = Infinity;
    for (const i of g.main) { const m = meters(p.lat, p.lng, g.nodes[i].lat, g.nodes[i].lng); if (m < d) { d = m; best = i; } }
    return { node: best, dist: d };
  }

  // ── 3. 탐색 ──
  // 가장 작은 값을 먼저 꺼내는 이진 힙
  class Heap {
    constructor() { this.k = []; this.v = []; }
    get size() { return this.k.length; }
    push(key, val) {
      const { k, v } = this; let i = k.length; k.push(key); v.push(val);
      while (i) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    pop() {
      const { k, v } = this, top = v[0], key = k.pop(), val = v.pop(), n = k.length;
      if (n) {
        let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= key) break; k[i] = k[c]; v[i] = v[c]; i = c; }
        k[i] = key; v[i] = val;
      }
      return top;
    }
  }

  // 간선 e 다음에 간선 f 로 갈 수 있는가
  function allowed(g, e, f) {
    const a = g.edges[e], b = g.edges[f];
    if (a.rev === f && g.nodes[a.to].out.length > 1) return false;   // 막다른 길이 아니면 제자리 유턴 금지
    const key = a.way + '|' + a.to, only = g.only.get(key), ban = g.ban.get(key);
    if (only && !only.has(b.way)) return false;
    return !(ban && ban.has(b.way));
  }
  function turnSec(g, e, f) {
    const a = g.edges[e], b = g.edges[f];
    if (g.nodes[a.to].out.length < 2) return 0;   // 갈림길이 아니면 회전으로 보지 않는다
    const d = angle(a.outB, b.inB);
    return Math.abs(d) > 150 ? TURN.uturn : d < -45 ? TURN.left : d > 45 ? TURN.right : 0;
  }

  // 노드가 아니라 "간선" 단위로 탐색한다. 어느 길로 교차로에 들어왔는지 알아야 회전 제한을 지킬 수 있다
  // opt: { astar, by: 'time' | 'dist', rules }
  function search(g, s, t, opt) {
    const byTime = opt.by !== 'dist', m = g.edges.length;
    const cost = new Float64Array(m).fill(Infinity), prev = new Int32Array(m).fill(-1), done = new Uint8Array(m);
    const goal = g.nodes[t], heap = new Heap(), order = [];
    // A* 가 쓰는 남은 비용의 어림값. 직선거리를 최고 속도로 갈 때라 실제보다 클 수 없고, 그래서 최적해를 놓치지 않는다
    const rest = n => !opt.astar ? 0 : meters(g.nodes[n].lat, g.nodes[n].lng, goal.lat, goal.lng) * (1 - 1e-9) / (byTime ? g.vmax : 1);
    const relax = (e, c, from) => { if (c < cost[e]) { cost[e] = c; prev[e] = from; heap.push(c + rest(g.edges[e].to), e); } };
    const weight = e => byTime ? g.edges[e].sec : g.edges[e].len;

    if (s === t) return { path: [], order, prev, cost: 0, sec: 0, len: 0 };
    for (const e of g.nodes[s].out) relax(e, weight(e), -1);
    while (heap.size) {
      const e = heap.pop();
      if (done[e]) continue;
      done[e] = 1; order.push(e);
      if (g.edges[e].to === t) {
        const path = []; for (let x = e; x >= 0; x = prev[x]) path.push(x);
        path.reverse();
        return { path, order, prev, cost: cost[e], ...measure(g, path, opt.rules) };
      }
      for (const f of g.nodes[g.edges[e].to].out) {
        if (done[f] || (opt.rules && !allowed(g, e, f))) continue;
        relax(f, cost[e] + weight(f) + (opt.rules && byTime ? turnSec(g, e, f) : 0), e);
      }
    }
    return null;
  }
  function measure(g, path, rules) {
    let sec = 0, len = 0;
    path.forEach((e, i) => { sec += g.edges[e].sec + (rules && i ? turnSec(g, path[i - 1], e) : 0); len += g.edges[e].len; });
    return { sec, len };
  }
  // 경로에서 회전 제한이나 제자리 유턴을 어긴 횟수
  function violations(g, path) { let n = 0; for (let i = 1; i < path.length; i++) if (!allowed(g, path[i - 1], path[i])) n++; return n; }

  // ── 4. 그리기와 비교 ──
  function points(g, path) { const out = []; path.forEach((e, i) => out.push(...(i ? g.edges[e].pts.slice(1) : g.edges[e].pts))); return out; }

  // 살펴본 도로를 선 하나로 잇는다. 탐색 나무를 갔다가 되돌아오며 훑으므로 도로 밖으로 나가지 않는다
  function exploredLine(g, r, count) {
    const kids = new Map(), roots = [];
    for (let i = 0; i < count; i++) { const e = r.order[i], p = r.prev[e]; if (p < 0) roots.push(e); else { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(e); } }
    const out = [], stack = roots.map(e => [e, 0]);
    while (stack.length) {
      const top = stack[stack.length - 1], pts = g.edges[top[0]].pts, k = kids.get(top[0]) || [];
      if (top[1] === 0) out.push(...pts);
      if (top[1] < k.length) stack.push([k[top[1]++], 0]);
      else { for (let i = pts.length - 1; i >= 0; i--) out.push(pts[i]); stack.pop(); }
    }
    return out;
  }

  // a 경로 가운데 b 경로와 tol 미터 안에 있는 비율
  function overlap(a, b, tol) {
    if (a.length < 2 || b.length < 2) return 0;
    const kx = 111320 * Math.cos(a[0].lat * RAD), ky = 111320, T = tol * tol;
    const B = b.map(p => [p.lng * kx, p.lat * ky]);
    let hit = 0, all = 0;
    for (let i = 1; i < a.length; i++) {
      const x0 = a[i - 1].lng * kx, y0 = a[i - 1].lat * ky, dx = a[i].lng * kx - x0, dy = a[i].lat * ky - y0, len = Math.hypot(dx, dy), n = Math.max(1, Math.round(len / 20));
      for (let k = 0; k < n; k++) {
        const x = x0 + dx * (k + .5) / n, y = y0 + dy * (k + .5) / n; let near = false;
        for (let j = 1; j < B.length && !near; j++) {
          const ux = B[j][0] - B[j - 1][0], uy = B[j][1] - B[j - 1][1], q = ux * ux + uy * uy;
          const f = q ? Math.max(0, Math.min(1, ((x - B[j - 1][0]) * ux + (y - B[j - 1][1]) * uy) / q)) : 0;
          near = (x - B[j - 1][0] - f * ux) ** 2 + (y - B[j - 1][1] - f * uy) ** 2 <= T;
        }
        all += len / n; if (near) hit += len / n;
      }
    }
    return all ? hit / all : 0;
  }

  // 같은 시드면 항상 같은 출발·도착 쌍이 나온다
  function randomPairs(g, n, seed) {
    let s = seed >>> 0; const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const out = [], pick = () => g.main[Math.floor(rnd() * g.main.length)];
    while (out.length < n && g.main.length > 1) { const a = pick(), b = pick(); if (a !== b) out.push([a, b]); }
    return out;
  }

  // ── 5. 루토 경로 탐색 (v1/directions/basic) ──
  function routoBody(a, b, by) {
    const P = (p, name) => ({ XPos: p.lng, YPos: p.lat, Name: name });
    return { RPOption: [{ RouteOption: by === 'dist' ? 2 : 0, RoadOption: 0, FeeOption: 0 }], CarType: 1, StartPoint: P(a, '출발지'), GoalPoint: P(b, '도착지'), CoordType: 2 };
  }
  function readRouto(j) {
    const r = Array.isArray(j) ? j[0] : j;
    if (!r || !r.Summary || !Array.isArray(r.PosList) || r.PosList.length < 2) return null;
    const pts = r.PosList.slice().sort((a, b) => a.index - b.index).map(p => ({ lat: +p.Y, lng: +p.X }));
    if (!pts.every(p => p.lat > 32 && p.lat < 40 && p.lng > 123 && p.lng < 133)) return null;
    const links = (r.TraInfo || []).map(t => ({ speed: +t.Speed, pts: pts.slice(t.StartIndex, t.EndIndex + 1) })).filter(t => t.pts.length > 1);
    return { pts, links, sec: +r.Summary.TotalTime, len: +r.Summary.TotalDistance, fee: +r.Summary.TotalFee || 0 };
  }

  root.NavEngine = { meters, angle, overpassQuery, buildGraph, nearestNode, search, violations, points, exploredLine, overlap, randomPairs, routoBody, readRouto, DEFAULT_SPEED, TURN };
})(typeof window !== 'undefined' ? window : globalThis);
