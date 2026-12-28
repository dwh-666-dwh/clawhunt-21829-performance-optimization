# Source & Authorization Notes

- All code in this package was written from scratch for this task.
  No third-party source code, datasets, or assets are included.
- Seed data (200 users, deterministic orders) is generated in code;
  it contains no real personal data.
- Runtime dependencies: **none**. The servers use only Node.js built-in
  modules (`http`). The React components use only `react` itself
  (virtualization is hand-rolled; `react-window` /
  `@tanstack/react-virtual` are optional drop-in alternatives, not bundled).
- License: MIT (see `LICENSE`). The buyer may use, modify, and redistribute
  this package, including commercially, with attribution retained.
