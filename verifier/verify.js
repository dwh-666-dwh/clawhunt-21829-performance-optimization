// Verifier: starts initial/ and solution/ servers, then checks — in order:
//  1. Semantic equivalence FIRST: /api/users payloads are byte-identical.
//     Performance numbers are meaningless if the answer changed, so this
//     gate is asserted before any latency/query assertion is evaluated.
//  2. Query counts: initial N+1 per request; solution 2 cold / 0 warm.
//  3. Single-flight: 20 concurrent cold requests -> exactly 2 queries.
//  4. Bounded LRU: cache size never exceeds the configured cap.
//  5. Latency percentiles: repeated sampling, P50/P95/P99 reported
//     (a single run is an anecdote; tails are what users feel).
//  6. Frontend patterns: memo/useMemo/useCallback/windowing, stable keys,
//     no inline handler props defeating memo.
// Usage: node verifier/verify.js   (exit code 0 = all checks pass)
// Writes verifier/results.json with the measured numbers.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORTS = { initial: 32101, solution: 32102 };
const CACHE_CAP = 8; // small cap so LRU eviction is exercised in seconds

function start(name) {
  const env = { ...process.env, PORT: String(PORTS[name]) };
  if (name === 'solution') env.CACHE_MAX_ENTRIES = String(CACHE_CAP);
  return spawn(process.execPath, [path.join(ROOT, name, 'server.js')], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(name) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORTS[name]}/health`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error(`${name} server did not start`);
}

async function timed(name, pathName) {
  const t0 = performance.now();
  const r = await fetch(`http://127.0.0.1:${PORTS[name]}${pathName}`);
  const body = await r.json();
  return { ms: performance.now() - t0, body };
}
const statsOf = async (name) => (await timed(name, '/api/stats')).body;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return +sorted[Math.max(0, idx)].toFixed(1);
}
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: samples.length,
    samplesMs: samples.map((v) => +v.toFixed(1)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    min: +sorted[0].toFixed(1),
    max: +sorted[sorted.length - 1].toFixed(1),
  };
}

(async () => {
  const children = [start('initial'), start('solution')];
  const checks = [];
  const check = (label, pass, detail) => {
    checks.push({ label, pass, detail });
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${label} — ${detail}`);
  };
  try {
    await waitHealth('initial');
    await waitHealth('solution');

    // ============ Phase 1: semantic equivalence (the gate) ============
    const init1 = await timed('initial', '/api/users');
    const initStats1 = await statsOf('initial');
    const init2 = await timed('initial', '/api/users');
    const initStats2 = await statsOf('initial');

    const solCold = await timed('solution', '/api/users');
    const solStatsCold = await statsOf('solution');
    const solWarm = await timed('solution', '/api/users');
    const solStatsWarm = await statsOf('solution');

    const rowCount = init1.body.data.length;
    const reference = JSON.stringify(init1.body.data);
    const samePayload =
      reference === JSON.stringify(solCold.body.data) &&
      reference === JSON.stringify(solWarm.body.data);
    check('semantic equivalence first (identical payload)', samePayload,
      `${rowCount} rows, byte-identical across initial/solution-cold/solution-warm`);
    if (!samePayload) {
      throw new Error('payloads differ — performance assertions not evaluated');
    }

    // ============ Phase 2: query counts ============
    check('initial query count = N+1 per request',
      initStats1.queryCount === rowCount + 1 &&
      initStats2.queryCount === 2 * (rowCount + 1),
      `request1=${initStats1.queryCount}, after request2=${initStats2.queryCount}, N=${rowCount}`);
    check('solution cold query count = 2 (batch, not fake-batched N+1)',
      solStatsCold.queryCount === 2, `cold=${solStatsCold.queryCount}`);
    check('solution warm query count = 0 new queries (cache hit)',
      solStatsWarm.queryCount === 2 && solStatsWarm.cacheHits === 1,
      `total=${solStatsWarm.queryCount}, cacheHits=${solStatsWarm.cacheHits}`);

    // ============ Phase 3: single-flight under concurrency ============
    const beforeBurst = await statsOf('solution');
    // Raw http with a wide socket pool: fetch's connection pool can
    // serialize the burst and hide the stampede this phase exists to test.
    const agent = new http.Agent({ maxSockets: 50 });
    const burstGet = () => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: PORTS.solution, path: '/api/users?burst=1', agent }, (res) => {
        let buf = '';
        res.on('data', (c) => { buf += c; });
        res.on('end', () => resolve({ body: JSON.parse(buf) }));
      }).on('error', reject);
    });
    const burst = await Promise.all(Array.from({ length: 20 }, burstGet));
    agent.destroy();
    const afterBurst = await statsOf('solution');
    const burstQueries = afterBurst.queryCount - beforeBurst.queryCount;
    const burstJoins = afterBurst.singleFlightJoins - beforeBurst.singleFlightJoins;
    const burstSame = burst.every((b) => JSON.stringify(b.body.data) === reference);
    check('single-flight: 20 concurrent cold requests = 2 queries total',
      burstQueries === 2 && burstSame,
      `queries=${burstQueries}, joined-inflight=${burstJoins}, payloads identical=${burstSame}`);

    // ============ Phase 4: bounded LRU cache ============
    for (let i = 0; i < 12; i++) await timed('solution', `/api/users?k=${i}`);
    const lruStats = await statsOf('solution');
    check('LRU cache bounded by cap (evictions happen)',
      lruStats.cacheSize <= CACHE_CAP && lruStats.cacheEvictions > 0,
      `cacheSize=${lruStats.cacheSize}, cap=${CACHE_CAP}, evictions=${lruStats.cacheEvictions}`);

    // ============ Phase 5: latency percentiles (repeated sampling) ====
    const initialSamples = [init1.ms, init2.ms];
    for (let i = 0; i < 3; i++) initialSamples.push((await timed('initial', '/api/users')).ms);

    const coldSamples = [solCold.ms];
    for (let i = 0; i < 9; i++) {
      coldSamples.push((await timed('solution', `/api/users?cold=${i}`)).ms);
    }
    const warmSamples = [solWarm.ms];
    for (let i = 0; i < 19; i++) {
      warmSamples.push((await timed('solution', '/api/users?cold=0')).ms);
    }
    const lat = {
      initial: summarize(initialSamples),
      solutionCold: summarize(coldSamples),
      solutionWarm: summarize(warmSamples),
    };
    check('solution cold P95 beats initial P50',
      lat.solutionCold.p95 < lat.initial.p50,
      `initial p50=${lat.initial.p50}ms p95=${lat.initial.p95}ms | cold p50=${lat.solutionCold.p50}ms p95=${lat.solutionCold.p95}ms p99=${lat.solutionCold.p99}ms (n=${lat.solutionCold.n})`);
    check('solution warm P95 beats initial P50',
      lat.solutionWarm.p95 < lat.initial.p50,
      `warm p50=${lat.solutionWarm.p50}ms p95=${lat.solutionWarm.p95}ms p99=${lat.solutionWarm.p99}ms (n=${lat.solutionWarm.n})`);

    // ============ Phase 6: frontend patterns (static) ============
    const solApp = fs.readFileSync(path.join(ROOT, 'solution/src/App.jsx'), 'utf8');
    const initApp = fs.readFileSync(path.join(ROOT, 'initial/src/App.jsx'), 'utf8');
    check('solution frontend: memo + useMemo + useCallback + windowing',
      /memo\(/.test(solApp) && /useMemo/.test(solApp) &&
      /useCallback/.test(solApp) && /OVERSCAN/.test(solApp),
      'all four patterns present in solution/src/App.jsx');
    check('solution frontend: stable keys, no inline handler props (memo not defeated)',
      /key=\{u\.id\}/.test(solApp) && !/key=\{(index|i)\}/.test(solApp) &&
      /onSelect=\{onSelect\}/.test(solApp) && !/onSelect=\{\(/.test(solApp),
      'key={u.id}, onSelect passed by reference');
    check('initial frontend: no memo/virtualization (problem reproduced)',
      !/memo\(/.test(initApp) && !/OVERSCAN/.test(initApp),
      'initial/src/App.jsx renders all rows without memo');

    const results = {
      measuredAt: new Date().toISOString(),
      node: process.version,
      rows: rowCount,
      methodology: {
        semanticGate: 'payload byte-identity asserted before any perf assertion',
        sampling: 'initial n=5, solution cold n=10 (distinct cache keys), warm n=20',
        percentiles: 'nearest-rank P50/P95/P99 over measured samples',
        simulatedDbMsPerQuery: 3,
        note: 'measure production builds, not dev mode; absolute ms are machine-dependent, query counts exact',
      },
      latency: lat,
      queries: {
        initialPerRequest: rowCount + 1,
        solutionCold: solStatsCold.queryCount,
        solutionWarmNew: solStatsWarm.queryCount - solStatsCold.queryCount,
        singleFlightBurst20: burstQueries,
        singleFlightJoins: burstJoins,
      },
      cache: {
        capInVerifier: CACHE_CAP, sizeAfter12Keys: lruStats.cacheSize,
        evictions: lruStats.cacheEvictions, ttlMs: lruStats.cacheTtlMs,
      },
      speedupP50Cold: +(lat.initial.p50 / lat.solutionCold.p50).toFixed(1),
      speedupP50Warm: +(lat.initial.p50 / lat.solutionWarm.p50).toFixed(1),
      checks,
      allPass: checks.every((c) => c.pass),
    };
    fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(results, null, 2));
    console.log('\n' + JSON.stringify(results, null, 2));
    process.exitCode = results.allPass ? 0 : 1;
  } finally {
    for (const c of children) c.kill();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
