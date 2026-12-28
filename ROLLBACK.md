# Rollback Plan (three levels, fastest first)

The optimization is behavior-preserving (identical API payload, identical
UI — asserted by the verifier before any performance check), so every
level below is a configuration or code swap with **no data migration**:
no schema, stored data, or API contract changed at any point.

## Level 1 — Runtime switch (seconds, no redeploy of code)

Disable or retune the cache via environment, restart the process:

```bash
CACHE_ENABLED=0 node solution/server.js     # cache off; batch query + single-flight stay
CACHE_TTL_MS=5000 node solution/server.js   # tighten the staleness bound to 5 s
CACHE_MAX_ENTRIES=32 node solution/server.js # shrink cache memory footprint
```

Use when: stale data (≤ TTL) is suspected, or cache memory pressure is
reported. Expected effect: every request pays the 2-query batch cost
(~6 ms P50 measured) instead of 0 queries — still ~100× faster than the
initial version. This is the first lever; it isolates "is the cache the
problem?" without giving up the batch-query fix.

## Level 2 — Configuration / artifact rollback (minutes)

Restore the previous release configuration and artifact:

1. Revert `.env` / process-manager config to the pre-optimization values
   (remove `CACHE_*` overrides, restore previous `PORT`/start command).
2. Point the service back to the previous release artifact (the
   `initial/` build) and redeploy the previous static frontend bundle.
3. Verify: `GET /health` returns `{"ok":true,"version":"initial"}` and
   `GET /api/users` returns the same payload (spot-check row count = 200).

Use when: Level 1 did not resolve the issue, or the batching/grouping
logic itself is suspected. Expected effect: latency returns to the
pre-optimization baseline (~658 ms P50 measured); functionality unchanged.

## Level 3 — Git tag rollback (full source revert)

```bash
git tag pre-optimization          # tagged before this change was merged
git checkout pre-optimization     # or: git revert <optimization-commit>
# redeploy from the tagged tree, then verify as in Level 2
```

Use when: a clean, auditable revert of the exact change set is required
(e.g. compliance, or bisecting a regression). Prefer `git revert` on a
shared branch (keeps history); `checkout` of the tag is for emergency
redeploy. After rollback, run `node verifier/verify.js` against the
restored pair to confirm the baseline still reproduces, and keep the
verifier in the repo — it is the regression test for re-applying the fix.

## Partial rollback (disable one fix at a time)

| Fix | How to disable | When |
|---|---|---|
| TTL cache | Level 1: `CACHE_ENABLED=0` | Stale data (≤30 s) causes issues |
| LRU capacity | Level 1: lower `CACHE_MAX_ENTRIES` | Memory pressure |
| Batch query | Level 2/3 revert to `initial/server.js` | Grouping logic suspected of a bug |
| Single-flight | Remove the `inflight` coalescing in `getUsersWithOrderTotals` | Debugging request coalescing (expect stampede risk to return) |
| Virtualized list | Render `visible.map(...)` directly (initial `App.jsx`) | Scroll behavior conflicts with a design change |
| memo/useMemo | Remove wrappers; behavior identical, only slower | Debugging render issues |

## Safety notes

- Cache and in-flight map are in-process memory only; restarting the
  process clears both. No cache invalidation is needed during rollback.
- Rollback never touches stored data: this package performs no writes.
  In a production adaptation, these read-path changes still require no
  write-path rollback.
- Roll back in level order and re-check after each level — jumping
  straight to Level 3 discards the batch-query win even when only the
  cache was at fault.
