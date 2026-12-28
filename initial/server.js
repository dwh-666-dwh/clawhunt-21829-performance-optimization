// Initial (unoptimized) version — intentionally contains performance problems:
//  1. N+1 queries: one query for users, then one query PER user for orders.
//  2. No caching: every request re-runs all queries.
//  3. Sequential awaits inside a loop (no parallelism, no batching).
// Run: node server.js   (PORT env optional, default 3101)
'use strict';
const http = require('http');

// ---- deterministic seed data (identical in solution/) ----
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
    const count = (u.id % 5) + 1; // 1..5 orders per user, deterministic
    for (let k = 0; k < count; k++) {
      orders.push({ id: oid++, userId: u.id, amount: ((u.id * 37 + k * 13) % 500) + 10 });
    }
  }
  return orders;
}
const USERS = seedUsers(200);
const ORDERS = seedOrders(USERS);

// ---- simulated DB: every query costs ~3ms and is counted ----
const stats = { queryCount: 0, cacheHits: 0, requests: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function dbQuery(fn) {
  stats.queryCount++;
  await sleep(3); // simulated round-trip latency
  return fn();
}

async function getUsersWithOrderTotals() {
  const users = await dbQuery(() => USERS); // query #1
  const result = [];
  for (const u of users) {
    // N+1: one extra query per user, awaited sequentially
    const orders = await dbQuery(() => ORDERS.filter((o) => o.userId === u.id));
    result.push({
      id: u.id, name: u.name, city: u.city,
      orderCount: orders.length,
      totalAmount: orders.reduce((s, o) => s + o.amount, 0),
    });
  }
  return result;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (url.pathname === '/health') return json(200, { ok: true, version: 'initial' });
  if (url.pathname === '/api/stats') return json(200, { ...stats });
  if (url.pathname === '/api/users') {
    stats.requests++;
    const t0 = Date.now();
    const data = await getUsersWithOrderTotals(); // no cache: full cost every time
    return json(200, { data, meta: { version: 'initial', ms: Date.now() - t0, queryCount: stats.queryCount } });
  }
  return json(404, { error: 'not found' });
});

const PORT = process.env.PORT || 3101;
server.listen(PORT, () => console.log(`initial listening on ${PORT}`));
