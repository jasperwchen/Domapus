# Benchmark harness

Measures cold-load cost under pinned conditions so before/after claims are
defensible. Built **before** any optimisation work, so the baseline is measured
by the same instrument as every later result.

## Files

| File | Purpose |
|---|---|
| `run.mjs` | one build, N cold loads, median + p95 → `results/<label>.json` |
| `compare.mjs` | 2 files → before/after table · 3+ files → timeline table |
| `history.mjs` | builds and benchmarks historical commits from git worktrees |
| `serve.mjs` | static server that mimics GitHub Pages (gzip + Range) |

## Quick start

    npm run build
    node bench/serve.mjs dist Domapus 4319 &
    node bench/run.mjs --url http://localhost:4319/Domapus/ --label baseline

    node bench/compare.mjs bench/results/baseline.json bench/results/candidate.json

Pass the base path **without slashes** (`Domapus`, not `/Domapus/`). Git Bash
rewrites arguments beginning with `/` into Windows paths.

## Pinned conditions

    CPU throttle   4x        (mobile is where the main-thread cost shows)
    Network        slow4g    1.6 Mbit/s down, 150 ms RTT  (or `cable`)
    Viewport       1440x900
    Cache          disabled, fresh browser context per run
    Runs           10 + 1 discarded warm-up; report MEDIAN and p95
    Map view       PINNED via ?lat=39.5&lng=-98.35&zoom=4&metric=zhvi

On Apple M-series hardware, `--cpu 4` behaves like a decent laptop. Use `--cpu 10` to `--cpu 15` as a low-end phone proxy.

**View pinning is not optional.** PMTiles fetches by HTTP range request, so tile
traffic depends on the viewport. Unpinned, tile volume swamps every other signal
and runs are not comparable.

**CPU throttling is not optional either.** Unthrottled, main-thread costs look
almost fine and you under-report your own improvement by roughly an order of
magnitude.

## Two harness bugs worth knowing about

Both were found by sanity-checking the harness against reality rather than
trusting its output — the same technique that found the property-type bug.

**1. Transfer was under-reported 2.3×.** The first version summed
`performance.getEntriesByType("resource")` on the main thread. But
`zip-data.json` is fetched **inside the Web Worker**, and worker-initiated
requests do not appear in the main thread's resource timing. Reported 2.25 MB;
the truth is 5.27 MB. Now collected from Playwright's `response` events, which
do see worker traffic.

**2. `networkidle` fires too early.** A delayed data request can start after the
network first goes quiet. The harness waits for full ZIP colour and for the
details store, then lets the resource count settle before totaling transfer.

## Metrics

Each run needs `map:allZipColour` and `data:storeReady` to be valid. Historical
builds without those marks need their original harness.

| Metric | Why |
|---|---|
| **TBT** | headline. Sum of long-task time beyond 50 ms — the blocked main thread |
| LCP | payload → first meaningful paint |
| First ZIP colour | first render with a coloured ZIP |
| All ZIP colour | first render with the class writes done and the ZIP source loaded for the view |
| Hover ready | the ZIP details store is ready |
| max long task | worst single stall |
| transfer + by kind | payload work, split js / data-json / pmtiles / basemap |
| JS heap | in-memory model cost |
| metric switch | interaction cost — the choropleth re-application path |
| CLS | layout stability |

The harness also collects `performance.measure` entries when present.

## Historical benchmarking

Run the historical checkpoints from a checkout of the harness used for those
builds.

    node bench/history.mjs
    node bench/compare.mjs bench/results/era*.json

Each commit is checked out into its own worktree and built with **the data it
shipped**. This is "lived experience" mode and it is the only coherent option
across the project's three architectural eras: the geometry format changed with
the architecture (GeoJSON → PMTiles), so there is no "same app, different data"
to hold constant. A Leaflet build cannot consume PMTiles.

A code-only comparison — holding today's data fixed — is still valid, but only
*within* era 3, where the data contract is stable. Use it to isolate the
optimisation work from data growth.

Reasoning in `docs/ENGINEERING-LOG.md` Part 5, which is local-only (gitignored) and so
not present in a clone; `docs/CHANGES.md` carries the decisions that came out of it.

## Caveats to state alongside any number

- The default launch is Playwright's headless shell, which draws WebGL in software
  (SwiftShader). Frame and TBT numbers from it describe a machine with no GPU. Pass
  `--channel chrome` to use the installed Chrome, which uses the real GPU even headless.
  On 2026-09-24, same build and conditions: `pan.z4` dropped 60 frames in software and 1 on
  an integrated AMD Radeon. The two are not comparable, and `compare.mjs` says so.

- After a Playwright version bump the headless shell is missing until reinstalled, and
  `run.mjs` stops with "Executable doesn't exist ... chrome-headless-shell". Run
  `npx playwright install chromium-headless-shell`, or pass `--channel chrome`.

- A local server is not GitHub Pages: no Fastly CDN, no real RTT variance. Fine
  for **relative** comparison when the harness is identical on both sides; the
  headline before/after should come from prod vs a PR preview, which share a CDN.
- Cross-origin basemap tiles report 0 bytes without `Timing-Allow-Origin`, so
  `basemap` transfer is understated. It is constant across compared builds.
- Old commits may fail `npm ci` (yanked packages, Node drift). `history.mjs`
  skips and reports them rather than silently omitting them.
- View pinning needs URL-state support, which not every era has. `run.mjs`
  records `pinnedViewApplied` and warns when it did not take.

## On every PR and push to main

`.github/workflows/bench.yml` builds the before commit (the PR's base, or the previous
main) and the after commit, serves both, and runs this harness against each with 3 runs.
The after checkout's harness measures both sides, so a harness change cannot pass for an
app change. `compare.mjs --check` prints a headline (`Speed` judged on LCP, first and
all ZIP colour, hover ready, TBT and metric switch; `Download` on transfer) and exits 1 on
a regression. A PR gets one comment, edited on each push; main gets the run summary and a
failed check, which GitHub emails. Runs on GitHub's machines draw WebGL in software, so
frame numbers there are for spotting a jump, not for quoting.

A change counts only past its row's noise floor: 10% or 50 ms for timings, exact for
bytes before first colour and requests, 2 KB for transfer, 10% or 2 MB for heap.

## Baseline (era 3 HEAD, local, 2026-08-29)

    LCP             7016 ms   (p95 7024)
    TBT             4178 ms   (p95 4238)
    max long task    740 ms
    transfer        5.27 MB   (data-json + pmtiles + js)
    JS heap         73.8 MB
    metric switch   2650 ms
