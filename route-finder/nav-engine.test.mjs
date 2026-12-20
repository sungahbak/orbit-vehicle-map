// 실행: node --test route-finder/nav-engine.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import './nav-engine.js';
const N = globalThis.NavEngine;

// 시험용 격자 도로. 교차로 간격 약 100m, 일부는 일방통행
function grid(n, extra = []) {
  const id = (r, c) => r * 1000 + c + 1, at = (r, c) => ({ lat: 37.5 + r * .0009, lon: 127 + c * .00113 }), elements = [];
  let w = 1;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) for (const [dr, dc] of [[0, 1], [1, 0]]) {
    if (r + dr >= n || c + dc >= n) continue;
    const fast = (dr ? c : r) % 5 === 0, oneway = !fast && (r * 7 + c * 3) % 4 === 0;
    elements.push({ type: 'way', id: w++, nodes: [id(r, c), id(r + dr, c + dc)], geometry: [at(r, c), at(r + dr, c + dc)], tags: { highway: fast ? 'primary' : 'residential', ...(oneway ? { oneway: 'yes' } : {}) } });
  }
  return { elements: [...elements, ...extra] };
}
// 답을 아는 느린 방법 (벨만-포드). 회전 규칙이 없을 때의 정답
function bellman(g, s, t, w) {
  const d = new Array(g.nodes.length).fill(Infinity); d[s] = 0;
  for (let moved = true; moved;) { moved = false; for (const e of g.edges) if (d[e.from] + e[w] < d[e.to] - 1e-9) { d[e.to] = d[e.from] + e[w]; moved = true; } }
  return d[t];
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, b), `${a} != ${b}`);

test('다익스트라와 A* 가 벨만-포드의 정답과 같다', () => {
  const g = N.buildGraph(grid(15));
  for (const [s, t] of N.randomPairs(g, 60, 1)) for (const by of ['time', 'dist']) {
    const want = bellman(g, s, t, by === 'time' ? 'sec' : 'len');
    near(N.search(g, s, t, { by }).cost, want);
    near(N.search(g, s, t, { by, astar: true }).cost, want);
  }
});
test('회전 규칙을 켜도 두 방법의 비용이 같고 규칙을 어기지 않는다', () => {
  const rel = []; for (let i = 0; i < 40; i++) rel.push({ type: 'relation', id: i, tags: { type: 'restriction', restriction: i % 5 ? 'no_left_turn' : 'only_straight_on' }, members: [] });
  const base = grid(15), g0 = N.buildGraph(base);
  rel.forEach((r, i) => { const e = g0.edges[(i * 37) % g0.edges.length], f = g0.edges[g0.nodes[e.to].out.find(x => x !== e.rev)]; if (f) r.members = [{ type: 'way', role: 'from', ref: e.way }, { type: 'node', role: 'via', ref: g0.nodes[e.to].id }, { type: 'way', role: 'to', ref: f.way }]; });
  const g = N.buildGraph({ elements: [...base.elements, ...rel] });
  assert.ok(g.rules > 30);
  let found = 0;
  for (const [s, t] of N.randomPairs(g, 100, 2)) {
    const d = N.search(g, s, t, { by: 'time', rules: true }), a = N.search(g, s, t, { by: 'time', rules: true, astar: true });
    assert.equal(!d, !a); if (!d) continue;
    found++; near(a.cost, d.cost); near(d.sec, d.cost);
    assert.equal(N.violations(g, d.path), 0); assert.equal(N.violations(g, a.path), 0);
  }
  assert.ok(found > 80);
});
test('A* 는 다익스트라보다 적은 도로를 살펴본다', () => {
  const g = N.buildGraph(grid(25)); let d = 0, a = 0;
  for (const [s, t] of N.randomPairs(g, 50, 3)) { d += N.search(g, s, t, { by: 'dist' }).order.length; a += N.search(g, s, t, { by: 'dist', astar: true }).order.length; }
  assert.ok(a < d);
});
test('일방통행을 거꾸로 가지 않는다', () => {
  const P = [[37.5, 127], [37.501, 127], [37.501, 127.001]], way = (id, a, b, tags) => ({ type: 'way', id, nodes: [a, b], geometry: [a, b].map(i => ({ lat: P[i][0], lon: P[i][1] })), tags });
  const g = N.buildGraph({ elements: [way(1, 0, 1, { highway: 'primary', oneway: 'yes' }), way(2, 1, 2, { highway: 'primary' }), way(3, 2, 0, { highway: 'primary' })] });
  const at = i => g.nodes.findIndex(n => n.id === i);
  assert.equal(N.search(g, at(0), at(1), { by: 'dist' }).path.length, 1);
  assert.equal(N.search(g, at(1), at(0), { by: 'dist' }).path.length, 2);
});
test('왼쪽은 음수, 오른쪽은 양수', () => { assert.equal(N.angle(0, 90), 90); assert.equal(N.angle(0, -90), -90); assert.equal(N.angle(170, -170), 20); });
test('겹침 비율', () => {
  const a = [{ lat: 37.5, lng: 127 }, { lat: 37.51, lng: 127 }], far = a.map(p => ({ ...p, lng: 127.01 }));
  near(N.overlap(a, a, 30), 1); assert.equal(N.overlap(a, far, 30), 0);
  assert.ok(Math.abs(N.overlap(a, [a[0], { lat: 37.505, lng: 127 }], 5) - .5) < .02);
});
test('탐색 과정 선은 살펴본 도로만 지난다', () => {
  const g = N.buildGraph(grid(8)), [s, t] = N.randomPairs(g, 1, 5)[0], r = N.search(g, s, t, { by: 'time' }), line = N.exploredLine(g, r, r.order.length);
  const ok = new Set(); r.order.forEach(e => g.edges[e].pts.forEach((p, i, l) => { if (i) { const k = [l[i - 1], p].map(q => q.lat + ',' + q.lng); ok.add(k.join('|')); ok.add(k.reverse().join('|')); } }));
  for (let i = 1; i < line.length; i++) { const k = [line[i - 1], line[i]].map(q => q.lat + ',' + q.lng); assert.ok(k[0] === k[1] || ok.has(k.join('|'))); }
});
test('루토 문서의 응답 예시를 읽는다', () => {
  const r = N.readRouto([{ PosList: [{ X: 126.97, Y: 37.55, index: 0 }, { X: 126.98, Y: 37.56, index: 1 }], Summary: { TotalDistance: 4439, TotalFee: 0, TotalTime: 813 }, TraInfo: [{ StartIndex: 0, EndIndex: 1, Speed: 7 }] }]);
  assert.equal(r.sec, 813); assert.equal(r.links[0].pts.length, 2); assert.equal(N.readRouto({ status: 401 }), null);
});
