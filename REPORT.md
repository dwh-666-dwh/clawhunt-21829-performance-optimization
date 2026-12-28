# Performance Report — Before / After (measured)

All numbers below were **measured by running `verifier/verify.js`** on
2026-12-28 (Node v24.22.1, local machine). Raw samples: `verifier/results.json`.
The simulated DB charges ~3 ms per query, standing in for a real database
round-trip; absolute milliseconds will differ on real infrastructure, but
query counts and the shape of the improvement are exact.

## Methodology

1. **Semantic equivalence is the gate, asserted first.** The verifier
   byte-compares the full 200-row payload from initial, solution-cold and
   solution-warm *before* evaluating any performance assertion, and aborts
   the performance phases if they differ. A faster wrong answer is a bug,
   not an optimization.
2. **Repeated sampling, percentiles — not single runs.** Initial n=5,
   solution cold n=10 (distinct cache keys, so every sample is a genuine
   cache miss), solution warm n=20. P50/P95/P99 are nearest-rank over the
   measured samples. Tails (P95/P99) are what users actually feel; a mean
   or a best run hides them.
3. **Concurrency is tested, not assumed.** 20 simultaneous cold requests
   for one key (raw HTTP, wide socket pool so the client does not
   serialize the burst) must cost exactly one computation.
4. **Cache bounds are tested.** The verifier runs the solution with
   `CACHE_MAX_ENTRIES=8` and requests 12 distinct keys; size must stay
   at the cap with evictions recorded.
5. **Measure production builds, not dev mode.** React dev builds and
   unminified bundles distort frontend timings; profile the production
   bundle (React DevTools Profiler / Lighthouse on the built assets).
   No browser frame timings are claimed here — they depend on the client
   device and were not fabricated.

## API: `GET /api/users` (200 users)

| Metric | Initial | Solution (cold cache) | Solution (warm cache) |
|---|---|---|---|
| Queries per request | **201** (N+1) | **2** (batch) | **0** (cache hit) |
| Latency P50 | 658.3 ms (n=5) | 5.9 ms (n=10) | 2.5 ms (n=20) |
| Latency P95 | 665.2 ms | 11.5 ms | 5.8 ms |
| Latency P99 | 665.2 ms | 11.5 ms | 6.3 ms |
| 20 concurrent cold requests | 20 × 201 queries | **2 queries total** (single-flight + cache) | — |
| Cache memory | unbounded growth risk if naively added | bounded LRU, cap enforced (size 8/8, 6 evictions in test) | — |

Speedup at P50: **~112× cold, ~263× warm** in the run tabulated above.
Repeated verifier runs pass all 11 checks with the same shape (initial
P50 ≈650–666 ms, solution cold/warm P50 in single-digit ms); the exact
latest samples are always in `verifier/results.json`, regenerated on
every run.

## Why (principles)

1. **N+1 → batch.** The initial handler awaits one orders query per user:
   latency grows linearly with row count (200 users ≈ 201 round-trips).
   The solution fetches users and orders in 2 queries and groups in memory
   with a `Map` — O(1) round-trips regardless of N. In SQL this is
   `SELECT user_id, COUNT(*), SUM(amount) FROM orders GROUP BY user_id`
   or an `IN (...)` batch load (the DataLoader pattern). Wrapping the
   per-row queries in `Promise.all` is *fake batching* — still N+1
   round-trips, just parallel ones; the verifier's exact query-count
   assertion (== 2) exists to catch that.
2. **Bounded TTL cache.** The list changes rarely relative to read volume,
   so a 30 s TTL cache removes the database from the hot path. Two guards
   matter as much as the cache itself: an **LRU cap**
   (`CACHE_MAX_ENTRIES`, default 128) so memory cannot grow without
   bound, and **frozen cached values** so a caller mutating a returned
   array cannot pollute later responses. Trade-off: data can be up to
   30 s stale — that staleness bound is a product decision; shorten TTL
   or invalidate on writes if freshness matters. For multiple server
   instances, move the cache to Redis so all instances share it.
3. **Single-flight (stampede protection).** When a hot key expires, every
   concurrent request misses at once and stampedes the database. The
   solution coalesces concurrent cold requests for the same key onto one
   in-flight promise: the 20-request burst above cost 2 queries total
   (some requests joined the in-flight computation, the rest hit the
   just-filled cache). In multi-instance production this needs a
   distributed lock / Redis `SET NX` equivalent.
4. **No sequential awaits.** The two batch queries run concurrently via
   `Promise.all` — parallelism *across* the 2 queries, not across rows.

## Frontend: 5,000-row list

| Metric | Initial | Solution |
|---|---|---|
| DOM rows rendered | 5,000 | ~25 (15 visible + 2×5 overscan) |
| Re-render on row select | all 5,000 rows | 0 unchanged rows (`React.memo` + stable handler) |
| Filter/sort recompute | every render | only when data/keyword change (`useMemo`) |
| Row identity | — | stable `key={u.id}` (never array index) |

DOM-row and re-render counts follow directly from the windowing math in
`solution/src/App.jsx` (viewport 540 px ÷ row 36 px = 15 visible rows).
The verifier statically checks memo/useMemo/useCallback/windowing are
present, keys are stable ids (index keys break row identity under
sort/filter), and the handler is passed by reference — an inline
`onSelect={() => ...}` prop would defeat `React.memo` on every render.

## Common pitfalls this package guards against

- Fake batching (`Promise.all` over N queries) — caught by exact query count.
- Dirty reads beyond the agreed staleness bound — TTL is explicit and
  configurable; `CACHE_ENABLED=0` disables caching without a redeploy of logic.
- Mutating cached objects — values are frozen before caching.
- Inline props / index keys defeating memoization — statically checked.
- Benchmarking dev builds or single runs — methodology above.

## Verifier result (11/11 PASS)

```
PASS semantic equivalence first (identical payload)
PASS initial query count = N+1 per request (201, then 402)
PASS solution cold query count = 2 (batch, not fake-batched N+1)
PASS solution warm query count = 0 new queries (cache hit)
PASS single-flight: 20 concurrent cold requests = 2 queries total
PASS LRU cache bounded by cap (evictions happen)
PASS solution cold P95 beats initial P50
PASS solution warm P95 beats initial P50
PASS solution frontend: memo + useMemo + useCallback + windowing
PASS solution frontend: stable keys, no inline handler props
PASS initial frontend: no memo/virtualization (problem reproduced)
```
