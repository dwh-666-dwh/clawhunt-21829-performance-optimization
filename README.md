# B5 Performance Optimization — React + Node (Task Data Package)

A self-contained task package: a deliberately slow React + Node example,
an optimized reference solution with **identical behavior**, and an
automated verifier that proves functional consistency and measures the gain.

## Scenario

A user list page backed by `GET /api/users` (200 users, each with order
count and total amount). The frontend expands the result to a 5,000-row list.

**Problems in `initial/`**

| Layer | Problem |
|---|---|
| Node API | N+1 queries: 1 query for users + 1 query **per user** for orders, awaited sequentially |
| Node API | No caching: every request pays the full query cost again |
| React | All 5,000 rows rendered into the DOM (no virtualization) |
| React | Row component not memoized; inline handlers recreated per render |
| React | Filter/sort recomputed on every render (no `useMemo`) |

**Fixes in `solution/`**

| Layer | Fix |
|---|---|
| Node API | Batch query: exactly **2 queries** total, grouped in memory (real SQL: `WHERE user_id IN (...)` or `JOIN ... GROUP BY`) |
| Node API | Bounded LRU + TTL cache (30 s, cap 128 entries, env-tunable): repeat requests run **0 queries**, memory cannot grow unbounded |
| Node API | Single-flight: concurrent cold requests for one key share **one** computation (no cache stampede); cached values frozen against caller mutation |
| React | Virtualized list (windowing, hand-rolled, zero dependencies): only visible rows + overscan exist in the DOM |
| React | `React.memo` row + stable `useCallback` handler passed by reference, stable `key={id}` (no index keys, no inline props) |
| React | `useMemo` for filter/sort |

## Layout

```
initial/    server.js (Node, zero deps) + src/App.jsx  — the slow version
solution/   server.js (Node, zero deps) + src/App.jsx  — the optimized version
verifier/   verify.js — automated checks; results.json — measured numbers
REPORT.md   performance report with measured before/after data
ROLLBACK.md how to revert safely
LICENSE     MIT; SOURCE.md — provenance / authorization notes
```

## Run it

Requires Node.js ≥ 18 (uses built-in `fetch` in the verifier). No `npm install` needed.

```bash
node initial/server.js     # http://127.0.0.1:3101/api/users
node solution/server.js    # http://127.0.0.1:3102/api/users
node verifier/verify.js    # starts both, checks consistency + speed, exit 0 = pass
```

The React components (`src/App.jsx`) drop into any React 18 + Vite/CRA app
that proxies `/api` to the Node server; they are intentionally dependency-free.

## Acceptance criteria

1. `/api/users` payload from `solution/` is **identical** to `initial/`
   (asserted first — performance claims are void if semantics changed).
2. Query count per request drops from N+1 (201) to 2 cold / 0 warm;
   20 concurrent cold requests still cost 2 queries total (single-flight).
3. Cache is bounded: size never exceeds `CACHE_MAX_ENTRIES` (LRU eviction).
4. API latency P50/P95/P99 (repeated sampling) improves by at least an
   order of magnitude; see `REPORT.md` methodology.
5. Frontend renders O(viewport) DOM rows instead of O(total) rows.
6. `node verifier/verify.js` exits 0 with all 11 checks PASS.
7. Rollback available at three levels (runtime switch / config+artifact /
   git tag) with no data migration; see `ROLLBACK.md`.

Two revision rounds are included after delivery.
