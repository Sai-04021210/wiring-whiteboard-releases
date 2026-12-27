// Works out the voltages in a circuit (nodal analysis, direct current).
// Elements: R resistor {a,b,r}; V supply {a:plus,b:minus,v,r}; D diode or LED {a,b,vf,r}; S switch {a,b,r,test(V)}.
const LEAK = 1e-9, OFF = 1e-9, MAX_ROUNDS = 40;

const conducts = e => e.k === 'R' || e.k === 'V' || e.on;

function gauss(G, I, n) {
  for (let c = 0; c < n; c++) {
    const d = G[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = G[r * n + c] / d; if (!f) continue;
      for (let k = c; k < n; k++) G[r * n + k] -= f * G[c * n + k];
      I[r] -= f * I[c];
    }
  }
  const V = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = I[r]; for (let k = r + 1; k < n; k++) s -= G[r * n + k] * V[k]; V[r] = s / G[r * n + r]; }
  return V;
}

/** Returns {V: voltage per node, i: current per element, on: which elements conduct}. */
export function solve(n, elements) {
  const els = elements.map(e => ({ ...e, on: false }));
  let V = new Float64Array(n);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const G = new Float64Array(n * n), I = new Float64Array(n);
    for (let k = 0; k < n; k++) G[k * n + k] = LEAK;
    for (const { k, a, b, r, v, vf, on } of els) {
      const g = k === 'R' || k === 'V' || on ? 1 / r : OFF, e = k === 'V' ? v : k === 'D' && on ? vf : 0;
      G[a * n + a] += g; G[b * n + b] += g; G[a * n + b] -= g; G[b * n + a] -= g;
      I[a] += g * e; I[b] -= g * e;
    }
    V = gauss(G, I, n);
    let settled = true;
    for (const e of els) {
      const was = e.on;
      if (e.k === 'D') e.on = V[e.a] - V[e.b] > e.vf - (was ? 1e-9 : -1e-6);
      else if (e.k === 'S') e.on = !!e.test(V);
      // Late rounds only switch things off, so a circuit that flips back and forth still settles.
      if (round > MAX_ROUNDS / 2 && !was) e.on = false;
      if (e.on !== was) settled = false;
    }
    if (settled) break;
  }
  const i = els.map(e => (e.k === 'V' ? (e.v - V[e.a] + V[e.b]) / e.r : conducts(e) ? (V[e.a] - V[e.b] - (e.k === 'D' ? e.vf : 0)) / e.r : 0));
  return { V, i, els };
}

/** The nodes with a real path to `ground`. Anything else floats. */
export function connected(n, els, ground) {
  const next = Array.from({ length: n }, () => []), seen = new Set([ground]), todo = [ground];
  for (const e of els) if (conducts(e) && e.r < 5e6) { next[e.a].push(e.b); next[e.b].push(e.a); }
  while (todo.length) for (const m of next[todo.pop()]) if (!seen.has(m)) { seen.add(m); todo.push(m); }
  return seen;
}
