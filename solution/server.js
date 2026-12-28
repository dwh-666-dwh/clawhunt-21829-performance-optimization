// Optimized version — same API, same payload, fixes:
//  1. Batch query: 2 queries total (users + all orders), grouped in memory.
//     In real SQL: SELECT ... WHERE user_id IN (...)  or a JOIN + GROUP BY.
//     (Beware "fake batching": Promise.all over per-row queries is still N+1.)
//  2. Bounded LRU cache with TTL: repeat requests within TTL run 0 queries;
//     the cache can never grow past CACHE_MAX_ENTRIES (oldest evicted).
//  3. Single-flight: concurrent cold requests for the same key share ONE
//     in-flight computation instead of stampeding the database
//     (cache-stampede / thundering-herd protection).
//  4. Cached values are frozen: callers cannot mutate the shared cached
//     object and pollute later responses.
//  5. No sequential per-row awaits.
// Runtime switches (rollback level 1, see ROLLBACK.md):
//   CACHE_ENABLED=0  or  CACHE_TTL_MS=0   -> cache off, batch query stays
//   CACHE_TTL_MS=<ms>                     -> staleness bound
//   CACHE_MAX_ENTRIES=<n>                 -> LRU capacity
// Run: node server.js   (PORT env optional, default 3102)
'use strict';
const http = require('http');

// ---- deterministic seed data (identical in initial/) ----
function seedUsers(n) {
  const users = [];
  for (let i = 1; i <= n; i++) {
    users.push({ id: i, name: `User ${i}`, city: ['Wuxi', 'Shanghai', 'Nanjing', 'Suzhou'][i % 4] });
  }
  return users;
}
function seedOrders(users) {
  const orders = [];
  let oid = 1;
  for (const u of users) {
    const count = (u.id % 5) + 1;
    for (let k = 0; k < count; k++) {
      orders.push({ id: oid++, userId: u.id, amount: ((u.id * 37 + k * 13) % 500) + 10 });
    }
  }
  return orders;
}
const USERS = seedUsers(200);
const ORDERS = seedOrders(USERS);

const stats = {
  queryCount: 0, cacheHits: 0, cacheMisses: 0, cacheEvictions: 0,
  singleFlightJoins: 0, requests: 0,
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function dbQuery(fn) {
  stats.queryCount++;
  await sleep(3);
  return fn();
}

// ---- bounded LRU + TTL cache (swap for Redis in multi-instance production;
//      single-flight then needs a distributed lock or Redis SET NX) ----
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS ?? 30_000);
const CACHE_MAX_ENTRIES = Math.max(1, Number(process.env.CACHE_MAX_ENTRIES ?? 128));
const CACHE_ENABLED = process.env.CACHE_ENABLED !== '0' && CACHE_TTL_MS > 0;
const cache = new Map();    // key -> { value, expiresAt }; Map order = LRU order
const inflight = new Map(); // key -> Promise (single-flight)

function cacheGet(key) {
  if (!CACHE_ENABLED) return null;
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) { cache.delete(key); return null; }
  cache.delete(key); cache.set(key, entry); // refresh recency
  return entry.value;
}

function cacheSet(key, value) {
  if (!CACHE_ENABLED) return;
  cache.delete(key);
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  while (cache.size > CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value); // evict least-recently-used
    stats.cacheEvictions++;
  }
}

async function computeUsersWithOrderTotals() {
  // Batch: exactly 2 queries regardless of user count
  const [users, orders] = await Promise.all([
    dbQuery(() => USERS),
    dbQuery(() => ORDERS), // real SQL: SELECT user_id, COUNT(*), SUM(amount) ... GROUP BY user_id
  ]);
  const byUser = new Map();
  for (const o of orders) {
    const agg = byUser.get(o.userId) || { orderCount: 0, totalAmount: 0 };
    agg.orderCount++;
    agg.totalAmount += o.amount;
    byUser.set(o.userId, agg);
  }
  const result = users.map((u) => Object.freeze({
    id: u.id, name: u.name, city: u.city,
    orderCount: byUser.get(u.id)?.orderCount ?? 0,
    totalAmount: byUser.get(u.id)?.totalAmount ?? 0,
  }));
  // Freeze before caching: a shared mutable cached object is a correctness
  // bug waiting for the first caller that sorts/splices it in place.
  return Object.freeze(result);
}

// Not async on purpose: the cache/inflight check-and-set must happen
// synchronously so concurrent callers cannot both miss and both compute.
function getUsersWithOrderTotals(key) {
  const hit = cacheGet(key);
  if (hit) { stats.cacheHits++; return Promise.resolve(hit); }
  const pending = inflight.get(key);
  if (pending) { stats.singleFlightJoins++; return pending; }
  stats.cacheMisses++;
  const promise = computeUsersWithOrderTotals()
    .then((value) => { cacheSet(key, value); return value; })
    .finally(() => { inflight.delete(key); });
  inflight.set(key, promise);
  return promise;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (url.pathname === '/health') return json(200, { ok: true, version: 'solution' });
  if (url.pathname === '/api/stats') {
    return json(200, {
      ...stats,
      cacheEnabled: CACHE_ENABLED, cacheTtlMs: CACHE_TTL_MS,
      cacheSize: cache.size, cacheMaxEntries: CACHE_MAX_ENTRIES,
      inflight: inflight.size,
    });
  }
  if (url.pathname === '/api/users') {
    stats.requests++;
    const t0 = Date.now();
    // Cache key = full path+query, as in real HTTP caches. (This demo's
    // payload does not vary by query; a real handler keys on every input
    // that can change the response — keying on less serves wrong data.)
    const data = await getUsersWithOrderTotals(url.pathname + url.search);
    return json(200, { data, meta: { version: 'solution', ms: Date.now() - t0, queryCount: stats.queryCount } });
  }
  return json(404, { error: 'not found' });
});

const PORT = process.env.PORT || 3102;
server.listen(PORT, () => console.log(`solution listening on ${PORT}`));
