# Domapus change history and decision record

This record preserves why the project changed: the problem, the chosen approach,
alternatives rejected, measured evidence, and later corrections. Give a complex decision
the space it needs. Do not reduce it to an outcome or impose a few-line limit.

Keep one substantive account of each change. Remove duplicate summaries and routine
session handoffs; do not remove the reasoning or measurements they refer to. Working
state belongs in docs/TODOS.md (local, not in git) and raw verification logs belong in ignored build/.
Historical conclusions below describe their date, not necessarily today's behavior.
Use AGENTS.md and docs/METHODOLOGY.md for current rules and implementation contracts.

The original before the October 23 editing is preserved in
build/map-road-fix/CHANGES-before-20261023.md, including its uncommitted entries.
Committed versions remain available through git history.

## August 29-September 1: architecture review and corrections

  ### Verified during review (new facts, do not re-derive)
  - Redfin **county** tracker EXISTS at
    `.../redfin_market_tracker/county_market_tracker.tsv000.gz`, 241,131,599 B,
    Last-Modified 2026-06-02 (same publish as the ZIP file). BUT:
    **`PERIOD_DURATION` = 30, not 90** and **`REGION` is a NAME string**
    ("Pulaski County, MO"), no FIPS column. So a county<->ZCTA zoom swap would
    (a) silently change the time window under the user and (b) need a
    name->FIPS crosswalk (a third source). Both P2 and P3 assume otherwise.
  - `dropped_by_rate` in the pmtiles metadata is a COUNT: z3=99, tiny_polygons=5225.
    All three proposals agree the brief's "1% at z3" is wrong. But P1 and P2 then
    still use "~340 features at z3" in their frontend arithmetic (= 33771 x 1%),
    contradicting their own geometry sections. P3 measured 38,077 feature
    *instances* at z3 (ZCTAs duplicate across tiles) : the only self-consistent one.
  - Lag-1 high-pass K estimate is provably attenuated. With 90-day windows the
    noise autocorrelation is ~2/3 at lag1, ~1/3 at lag2. Var of the lag-1 filter
    = sigma^2 (1.5 - 2*rho1 + 0.5*rho2) = 0.333 sigma^2 vs 1.5 assumed
    => attenuation sqrt(0.333/1.5) = 0.471 => K_true ~= 0.2315/0.471 = 0.49.
    P3's measured 0.5395 is consistent. **K=0.240 (P1, P2) is ~2.2x too small.**
    Plausibility: K=0.54 -> within-ZIP p75/p25 price ratio 1.79x (realistic);
    K=0.24 -> 1.29x (implausibly homogeneous).
  - Local env is Python 3.13.5 / pyarrow 19.0.1 / pandas 2.2.3 / scipy 1.18.1.
    CI pins '3.14'. cp314-wheel arguments in the dossiers are real but only bite in CI.

  ### Review conclusion (feasibility + interview-defensibility lens)
  - Ranking: **P1 > P3 > P2**. P1 is the only one with a working-at-every-step path.
  - Effort (15 finished LOC/hr, student, school in session):
    consensus core ~45 h · P1 ~250-345 h · P3 ~450-600 h · P2 ~500-680 h.
    At 8 h/week: 6 weeks vs 8-10 months vs 14-18 months vs 15-20 months.
  - **The 45 h consensus core carries ~90% of the interview value**:
    (1) All-Residential filter + PK grain assertion + 30309 regression test  ~10 h
    (2) constant `match` over a class index; never setPaintProperty again    ~15 h
    (3) diff-sanity gate calibrated from the panel's own 170 transitions     ~12 h
    (4) delete zip-data-lite (both files are fetched today), temp file out
        of the working tree, deploy.yml as workflow_call                     ~8 h
  - Best measured headline available: **metric switch 2650 ms -> ~100 ms**
    (baseline already captured by bench/, 4x CPU throttle, slow4g, pinned view).
  - Beware ratio inflation: measured total transfer is 5,531,204 B; the two
    JSONs are 2,886,170 B gz = 52% of it. So "311x smaller critical path"
    (P2) is at best a ~2.1x cut in bytes actually on the wire. Bundle+tiles
    floor is ~2.65 MB and no proposal moves it.
  - Do NOT do `git filter-repo` in v1. 540 SHAs, ~20 bot PRs, ~15 MiB payoff,
    orthogonal to every other change. The live risk is **gh-pages at
    800.70/1024 MiB**, which already has a prepared cleanup commit awaiting a push.
  - Graft into P1: P3's K=0.54 correction + measured-vs-nominal coverage table;
    P2's direct-indexed paint byte (~10 h, biggest first-paint win per hour);
    P3's full-set chunked feature-state writes (correct, and simpler than scoping).
  - Drop as decoration: Mann-Whitney on n=9, sticky PR-comment bench workflow,
    Getis-Ord alongside LISA, the 1024-bin quantile sketch, the confidence hatch
    + nibble-pack mobile fallback, the 5.7 MB time-scrubber slabs, the anomaly
    variance constant 1.795 (fitted nuisance param with no theory behind it,
    unlike K which has the order-statistic result).
  VERIFIED (ops lens, 2026-08-29), do not re-derive:
  * Fresh single-branch clone of main = **361.94 MiB** (3531 objs). Total blob bytes in
    history 768.25 MB; **715.66 MB (93%) is generated junk** (pmtiles 267.5 MB across 3
    blobs incl. the old `data/` path, zip-data.json 159.6 MB x17, geojson.gz 85.4 MB x4,
    leaked dist/* ~59 MB, show.png 10.6 MB). Non-generated content = 52.6 MB.
  * GH Pages Range semantics, measured in Chrome at the live origin:
      .pmtiles (application/octet-stream) -> 206, NO content-encoding,
        Content-Range denominator = 92,590,855 (TRUE size), bytes byte-exact vs local.
        6/6 mid-file probes correct. Range tier is SOUND for octet-stream.
      .json  (application/json)           -> 206, content-encoding: gzip,
        denominator = 2,201,079 (COMPRESSED size), **body decodes to 0 bytes**. BROKEN.
    => byte-offset addressing works only on content types Pages does not compress.
    BUT `curl -r` from CI negotiates the gzip variant and FAILS (exit 61,
    CURLE_BAD_CONTENT_ENCODING) even on .pmtiles. Any curl-based range smoke test
    is a false alarm. Test ranges with a real browser, not curl.
  * Whole-file GET of .pmtiles IS gzipped by Pages (92,590,855 -> 85,469,781). Do not
    pre-compress binaries.
  * cp314 wheels: **the whole concern is false.** Latest on PyPI all ship cp314
    manylinux x86_64: pyarrow 25.0.1, pandas 3.0.5, numpy 2.5.2, scipy 1.18.1,
    statsmodels 0.15.0 : and pyogrio 0.13.0 / pyproj 3.7.2 do too (geopandas,
    libpysal, esda are pure-python). Any design justified by "no cp314 wheels"
    is justified by a false premise.
  * REAL dep risk instead: CI pins python 3.14, this machine runs 3.13.5;
    requirements.txt is `pandas>=1.5.0` unpinned and **PyPI latest pandas is 3.0.5**
    vs 2.2.3 installed locally. Next cron installs a pandas MAJOR bump (CoW +
    PyArrow-backed str default) into the exact `sort_values/drop_duplicates` path
    that caused the headline bug. Pin exact versions before anything else.
  * pyarrow stream of the real 1.5 GB gz, measured here: 9,725,026 rows read,
    3,298,202 kept (33.91%) in **22.8 s**, table 541 MB. PK assert on
    (PERIOD_END, REGION, PROPERTY_TYPE_ID) = **1.45 s, 0 duplicate keys** :
    confirms that IS the true primary key. Core pipeline is feasible with ~13x
    memory headroom. Actions 6h cap / 7GB RAM / 14GB disk are all non-issues.
  * Per-zoom tile bytes measured independently from the PMTiles dir (matches the
    geometry dossier): z3 0.84 / z4 1.00 / z5 1.37 / z6 2.04 / z7 3.12 / z8 4.91 /
    z9 7.90 / z10 12.66 / z11 20.49 / z12 37.78 MB. **z11+z12 = 58.3 MB = 63%.**
    Cutting to z10 is the cheapest deploy-size win available.
  * Upstream HEADs today: redfin zip 1,548,403,907 B LM 2026-06-02 (88 days stale,
    ETag is a plain MD5 -> verifiable); **redfin county_market_tracker.tsv000.gz
    EXISTS, 241,131,599 B, same publish batch** (de-risks the county low-zoom layer
    for any design that wanted it); zillow ZHVI ETag is `...-12` = MULTIPART, so
    **MD5-vs-ETag integrity checks are impossible for Zillow** : scope that check
    to Redfin only.
  * Bandwidth is NOT a constraint: ~3.4 MB/cold visit today (2.20 MB gz zip-data +
    ~0.75 lite + ~0.45 tiles) = ~29k visits/mo against the 100 GB/mo soft cap.
  * LFS: `lfs: true` in deploy.yml AND preview.yml pulls all 14.45 MiB of
    public/data/archive on every checkout, but prune-dist.mjs deletes archive/ from
    dist : it is 100% waste. 1 GiB/mo free quota / 14.45 MiB = **70 checkouts/mo**,
    and shrinking ~2 MB per new archive. Deleting two `lfs: true` lines is a
    zero-risk fix available today, independent of any redesign.
  * A 100-day dead-feed hard-fail (all 3 designs propose it) trips **2026-09-10**
    and then pages every month forever with no possible remediation. Make it
    warn-once-per-fingerprint, not a monthly hard failure.
- 2026-08-29 critique agent [STATS LENS] CONCLUSIONS (all verified by re-running on
  datap/, scripts in scratchpad: k.py tiers.py lisa.py acf.py zhvi.py bt.py misc.py):
  * K DISPUTE SETTLED. High-pass lag sweep on the full All-Res panel reproduces
    Proposal 3 to 4dp: K(lag1..7)=0.2315 0.3915 0.5395 0.5619 0.5823 0.5923 0.5897.
    Lag-1 is biased by the 90-day window overlap; theory predicts the lag-1 estimator
    recovers only sqrt((1.5-1.75*rho1)/1.5)=0.43 of K at rho1=0.70 -> 0.5395*0.43=0.232,
    observed 0.2315. USE K=0.54 (or the refined rse=sqrt(0.51^2/n + 0.008^2)).
    K=0.240 (analytics dossier, Proposals 1 and 2) is WRONG by 2.33x.
    Consequence, latest period (20,010 reporting ZIPs): K=0.240 gives tiers
    38.4/14.8/17.8/29.0 %; K=0.5395 gives 3.8/15.7/23.2/57.3 %.
  * REDFIN MOM/YOY SEMANTICS CONFIRMED on ZIP 30309 / 2026-05-31:
    MOM = 407500/418000-1 (1-period change of a 3-month rolling window).
    YOY = 407500/420000-1 (12-period lag, non-overlapping). YoY lag is 12, NOT 4.
    Pooled MoM ACF = -0.123 -0.049 -0.278 -0.010 -0.012 -0.008 (theory for
    differencing an MA(3): 0,0,-0.5). Redfin median VR(h)=0.797/0.425/0.209/0.122
    at h=3/6/12/24 -> ~88% of one-period variance is transitory. Do not ship MoM.
  * sqrt(h) INTERVALS ARE A STRAW MAN. Own 82-origin walk-forward on ZHVI
    (11,583 complete-history ZIPs): nominal-80% coverage = 78.4/40.1/27.4/22.0 under
    sqrt(h)-Gaussian; 78.4/68.6/70.9/78.6 under the AR(1)'s OWN closed-form h-step
    variance sqrt(sum_k (sum_j rho^j)^2); 81.1/78.7/80.8/87.4 under empirical
    quantiles. ~90% of the "sqrt(h) fails" gap is using a random-walk variance for an
    AR(1); empirical calibration adds ~8-10pp (non-normality). Also MISSING from all
    three: drift-estimation variance h^2*Var(mu_hat), which is first-order at h=12.
    AR(1) MAE(log x100) h=1/3/6/12: 0.255/1.090/2.437/4.961 vs naive 0.675/1.947/
    3.625/6.594. P1's claimed 0.24/1.03/2.07/3.45 is optimistic at h=6,12.
    ZHVI monthly growth ACF(1)=0.9065 (not 0.869).
  * LISA IS A LOW-n DETECTOR. Reproduced exactly (k=8, 999 perms, BH q=0.05):
    I=0.6596, n=19,536, HH 2467 LL 2120 LH 38 HL 133, raw p<.05 = 7290, BH = 4758.
    BUT median homes_sold by class: HH 38, ns 22, LL 5, LH 6, HL 2. 79.7% of the
    133 "price islands" have <10 sales. The spatial-outlier classes are sampling
    noise. Gate LISA on n>=30 or use a measurement-error-corrected z.
    Global I is k-dependent: 0.687/0.660/0.623/0.582 at k=4/8/16/32.
    8th-NN distance p50 12.8km for n>=30 ZIPs vs 24.2km for n<5 ZIPs (scale varies).
  * LOG-EQUAL-INTERVAL CLASSING MUST BE ANCHORED. 7 classes over min..max
    (1,500 .. 22,437,500) puts 95% of ZIPs in 2 classes (counts 1/28/498/10283/8699/
    480/21). With p1..p99 anchors it is usable. No proposal specifies anchors.
  * RELIABILITY-FILTERED BREAKS SHIFT THE SCALE. n>=6 break set median price
    $370,000 vs excluded $272,900; n>=30 break set $389,900 vs excluded $305,000 and
    only 42.7% of reporting ZIPs set the scale. 11.3% of thin ZIPs land in the bottom
    class vs 4.2% of reliable ones.
  * COVERAGE ARITHMETIC: P3 is right. meta 33,771; Redfin ever 24,572, latest 20,010;
    ZHVI 26,269; both 18,691; redfin_only 845; zhvi_only 7,571; NO DATA 6,664 (19.7%);
    Redfin orphans (no ZCTA) 474 latest but 1,506 EVER - nobody quotes the 1,506.
  * OTHER GROUPING KEYS CHECKED (full-file awk): REGION parses to 5 digits for 100%
    of rows; (PROPERTY_TYPE_ID,PROPERTY_TYPE) is exactly the 5 expected pairs
    (-1:3,298,202 / 6:3,241,190 / 3:1,213,079 / 13:1,024,876 / 4:947,679);
    PARENT_METRO_REGION never changes for a ZIP across periods (0 ZIPs); 0 duplicate
    (zip,period) All-Residential rows. So after the filter the key IS unique.
  * UNFLAGGED BY ALL THREE: the Zillow file is
    Zip_zhvi_uc_sfrcondo_TIER_0.33_0.67_sm_sa - a 33rd-67th-percentile, SFR+condo,
    smoothed, SA STOCK index. Redfin's median is an untrimmed all-residential
    (incl. 2-4 unit) TRANSACTION FLOW statistic. Different universes and different
    estimands; the property-type fix was applied to Redfin only.
  * ALSO UNFLAGGED: metro-based growth/shrinkage. Median metro has 10 reporting ZIPs
    (p25=6), 23% of metros have <=5, and 596 reporting ZIPs have NO metro at all.
    "w=0 on own, all weight on metro" was fit with the ZIP's own value inside the
    metro aggregate - needs leave-one-out, and a fallback for the 596.
  * RANK (stats lens): P3 > P1 > P2. Every P3 number I checked reproduced; P1 and P2
    inherit the wrong K, and P1's YoY lag is written as 4 periods (must be 12).
  CONCLUSION (ops lens): rank **P1 > P3 > P2**. All three share the same correct
  pipeline core (verified feasible above). They differ almost entirely in surface
  area: P1 invents 0 wire formats / 1 data job; P3 invents 3 formats + hard-fails
  the cron on a statistical constant; P2 invents 4 formats + 6 workflows incl. a
  Playwright A/B harness, and its own cost numbers are off (dist 28 MB claimed vs
  ~119 MB real; 9 min claimed vs ~13.5 min real once 3 redundant pip installs and a
  180 MB artifact round-trip are counted). Actions limits (6h / RAM / disk) and
  Pages bandwidth are NON-issues for all three; the binding constraints are
  maintainability, dep pinning, and alarm hygiene.
  DO FIRST, independent of which design wins (each is minutes, zero risk):
   1. Pin exact versions in requirements.txt + add .python-version matching CI.
   2. Delete `lfs: true` from deploy.yml and preview.yml.
   3. Move the pipeline temp download out of public/ and gitignore *.tsv*.gz.
   4. Delete zip-data-lite.json fetch (both files are fetched every visit today).

- 2026-08-30 CHIEF ARCHITECT (synthesis) CONCLUDED. Wrote `docs/FINAL-SPEC.md`
  (2631 lines, 148 KB, 12 sections). That file is now THE plan; this file stays THE progress.
  ### Architecture locked
  P1 skeleton (one grain / one file / one expression) + P2's direct-indexed paint byte
  + P3's statistics. 7 phases, 157 h total, **phases 0-3 = 49 h and carry ~90% of the value**.
  ### Fatal flaws from the critiques, and how the spec ACTUALLY fixes each
  1. P1's YoY lag=4 -> lag 12, ASSERTED against Redfin's shipped *_YOY column (rtol 1e-6).
  2. P1/P2's K=0.240 -> K=0.5395 via lag-3 high-pass + committed lag-sweep plateau test.
     Reliability tiers become 3.8/15.7/23.2/57.3 % (were 38.4/14.8/17.8/29.0).
     Tier cuts: n>=182 / >=81 / >=30.
  3. "~340 features at z3" (P1+P2, = the debunked 1% premise) -> DELETED. Full 33,771-ZIP
     feature-state write, chunked 8,000/rAF. Simpler AND immune to the pan-back stale-state trap.
  4. County overview layer (P2+P3) -> **CUT**. Feed is PERIOD_DURATION=30 + REGION is a name
     string with no FIPS. Replaced by the tiny-ZIP inner-point dot layer + honest disclosure.
  5. P3's hard-fail on K -> TWO ASSERTION TIERS. CONTRACT (PK, constants, ranges, round-trip,
     paint==snapshot) blocks. DRIFT (K, Moran I, coverage, MASE) records+warns, never blocks.
     Only the diff gate blocks on a statistical check, and it is calibrated from the panel.
  6. 100-day dead-feed hard fail -> warn ONCE per unchanged fingerprint + visible site banner.
  7. Zillow MD5-vs-ETag -> scoped to Redfin only (Zillow ETag `-12` = multipart).
  8. LISA is a low-n detector (HL median n = 2) -> GATED on n>=30; publish median-n-by-class
     and Moran I at k=4/8/16/32.
  9. sqrt(h) straw man -> publish THREE coverage rows: RW sqrt(h) 78/40/27/22,
     AR(1) closed-form 78/69/71/79, empirical 81/79/81/87. Add the missing h^2*Var(mu_hat) drift term.
  10. Log-equal classing unanchored (95% of ZIPs in 2 classes) -> anchored p1..p99.
  11. Two class authorities -> ONE live at a time (PaintTable fixed-scale | ZipTable auto-scale),
      + build-time, commit-time and dev-runtime equality assertions.
  12. ZHVI/Redfin estimand mismatch -> tier token asserted in the source contract; distinct UI labels.
  13. Metro growth fit with target inside predictor -> metro YoY is a DISPLAYED REFERENCE only
      in v1; LOO refit required before any shrinkage ships. 596 metro-less ZIPs fall back to state.
  14. Ratio inflation -> honest numbers only: bytes-to-first-color 2,886,170 -> ~32,000 (~90x);
      TOTAL wire 5.53 MB -> ~2.9 MB (1.9x). Headline is metric switch 2650 ms -> <150 ms.
  ### Also CUT (see spec section 10)
  DMPS/DMRC/ZGEO binary containers · panel.bin + all HTTP-Range artifacts · time scrubber ·
  property-type selector · anomaly detector (var const 1.795) · Getis-Ord · 1024-bin quantile
  sketch · confidence hatch · bench.yml + Mann-Whitney · git filter-repo (DEFERRED, not
  cancelled) · 4-job data workflow · --require-hashes · integer MVT feature id (keeps
  promoteId; >5,000 ZIPs have leading zeros) · MinT · per-ZIP seasonality · HUD crosswalk.
- 2026-09-01 main session: FULL REVIEW of docs/FINAL-SPEC.md against the working tree.
  Verdict: architecture is sound, the 11 bugs are real, the measurements that could be
  re-checked here all held (zcta-meta.csv 2,067,563 B, pmtiles 92,590,855 B, both exact).
  Line-number citations into MapLibreMap.tsx (142 / 412-422 / 499-578 / 564 / 573),
  spatial-index.ts:25 and export/PrintStage.tsx:180-186 are all still accurate.
  ### 8 blocking defects IN THE SPEC : ALL FIXED IN THE DOC 2026-09-01
  B1 S8.1 vs S2.5 contradict: S2.5 says "S1..S12 is one job", S8.1 and S8.2 assume separate
     `run` (read) and `publish` (write) jobs. Pick one. Recommend separate publish + upload
     only build/publish/** (~45 MB, not the 180 MB S2.5 rejected) so the untrusted-parse job
     stays read-only.
  B2 S8.2 deploy.yml would FAIL EVERY MONTH: called via workflow_call it checks out
     github.sha (pre-pointer-commit), so `jq .geometry_tag` reads the OLD manifest and
     `sha256sum -c` verifies NEW release assets against OLD hashes. Add `ref: main` (or pass
     the pointer SHA as an input).
  B3 S8.2 the sha256sum jq is broken: `.assets | to_entries[] | .value.sha256` hits the
     `paint` entry, which is a map of plain strings with no .sha256/.file -> "null  ...null".
     Make manifest.assets.paint a map of objects, or iterate the two shapes separately.
  B4 S4.3 `scales` keys do not match column names (`rse` vs `msp_rse`/`dom_rse`, `yoy` vs
     `msp_yoy`/`zhvi_yoy`/`hs_yoy`/`msp_yoy_se`, no key for `sal`/`om2`/`f_sigma`).
     ZipTable.valueAt() looks scales up BY COLUMN NAME, so every one of those decodes
     unscaled : an rse of 0.0046 renders as 46. Silent wrong-number bug.
  B5 S4.3 says "the 30 columns" and `f` has 30 names, but the column list enumerates 34.
     The encoder asserts d.length === f.length, so this must be resolved before Phase 4.
  B6 S8.6 goldens reference `snapshot_50.bin` + `header.json` (magic/offsets) : leftovers
     from the binary container S4.1/S10.1 REJECTED. Nothing produces a .bin in v1. Also
     `paint_50.u8 ~50 B` cannot be read by PaintTable.from(), which asserts exactly
     100,000 bytes, and a real paint table breaks the 64 KB golden-file cap. Redefine the
     golden as JSON + a documented sparse paint fixture.
  B7 S6.5/S11.3 LISA numbers are all UNGATED (n=19,536, I=0.660, HH2467/LL2120/LH38/HL133,
     BH 4,758, bonferroni 0.05/19536=2.56e-6) but S6.5 then gates LISA to the 8,544 n>=30
     set. Gating changes the KNN graph itself (8th-NN median 12.8 km -> much larger), so
     Moran's I, every class count and the Bonferroni arithmetic must be recomputed on the
     gated set. Do not ship the ungated figures on the methodology page or in the interview
     answer.
  B8 S9 Phase 3 has no class authority. Phase 3 ships the constant `match` over
     feature-state `k`, but PaintTable (the thing that supplies `k`) ships in Phase 4, and
     S7.6 claims PaintTable is available "from first paint". Phase 3 needs a named interim
     ClassSource computing `k` client-side from zip-data.json. Currently unspecified.
  ### Numeric inconsistencies : ALL FIXED IN THE DOC 2026-09-01
  - S6.2 says the lag-1 filter variance factor is 0.333 -> recovery 0.471. S1.1 says 0.275
    -> 0.43, and only 0.43 reproduces the measured 0.2315 (0.5395*0.43=0.232). S6.2 is wrong.
  - S6.6 anchored class counts sum to 19,612; the unanchored ones sum to 20,010. Same
    population, so 398 ZIPs are unaccounted for. Recheck.
  - S1.1 Bug 2 uses 33,780 as the ZCTA total (elsewhere 33,771; A1 warns against 33,791) and
    says ~1,933 missing at z3 when 33,780-31,828 = 1,952. Pick ONE denominator.
  - manifest `noise.tiers_pct: [3.8,15.7,23.2,57.3]` is ordered high->low while tier CODES
    are 0=low..3=high. Make it an object keyed by tier name.
  - S6.8 `Var(mu_hat) = (sigma_g^2/W)(1+rho)/(1-rho)`: sigma_g is undefined. The code's
    `sig` is the INNOVATION sd; that formula needs the MARGINAL sd. At rho=0.9065 the gap is
    1/(1-rho^2) = 5.7x, on a term the spec itself calls first-order at h=12.
  - S8.3 bomb guard: "12 GiB (2.5x the observed 4.48 GiB; ratio 3.10:1)". 1.548 GB x 3.10 =
    4.80 GB and 12/4.48 = 2.68. Numbers do not close.
  - S5.5/A5 assert bbox offsets fit int16 and clamp Alaska. Vestigial: S4.3 puts them in JSON
    and S7.7 reads them into Int32Array, so int16 buys nothing and clamping reintroduces a
    small version of Bug 3. Drop the constraint.
  - S7.3 boot script serialises TWO round trips before first paint (manifest -> paint), and
    the paint filename is hash-derived so it cannot be preloaded. "~32,000 bytes to first
    color" is true; "< 3 ms" ignores ~2 RTT on slow 4G. Either inline the paint pointer at
    build time or use a stable filename + ?v= hash.
  - scripts/update_market_data.py has TWO drop_duplicates calls (:155 and :157, the
    `best_so_far` merge path). Spec S1.1 cites only one at :158-160. Both are the same bug.

- 2026-09-01 main session: applied the review to docs/FINAL-SPEC.md. Backup of the pre-fix
  version is in the session scratchpad as FINAL-SPEC.bak.md (not committed). All 35 edits
  asserted a unique anchor match before applying. Verified afterwards: `f`, `scales` and the
  prose column list are now all exactly 34 names with identical sets; code-fence count is even;
  the new deploy.yml jq walk was executed against a sample manifest and emits all three
  file/sha256 pairs where the old `to_entries[]` form emitted `null  public/data/null`.
  Every superseded figure is kept in the doc as an explicit "an earlier draft said X, and X does
  not reproduce" note rather than deleted, so the corrections stay auditable.

---
---

## 2026-09-03 session : decisions locked, and what they change in the spec

Answers to the open design questions raised this session. Each one is a spec edit
that has NOT been applied to `docs/FINAL-SPEC-08-2026.md` yet.

### D1 Tile zoom range -> `-Z2 -z10` (NOT 2-13)
Underzoom and overzoom are not symmetric. MapLibre **overzooms** past a source
maxzoom natively (z10 tiles serve z11/z12 fine, 0.25 px error) but **does not
underzoom** : below the source minzoom nothing renders at all. So:
- Add z2. Costs ~0.2-0.3 MB (z3 is 0.84 MB and each level down is ~4x fewer tiles).
  Fixes the Alaska export inset, which today renders blank below z3 and is worked
  around by a hand-tightened bbox that literally cuts off the Aleutians
  (`PrintStage.tsx:28-34`).
- Do NOT add z11/z12/z13. z11+z12 alone are 58.3 MB = 63% of the archive and buy
  nothing overzoom does not already give.
- FREE FIX AVAILABLE TODAY, no tileset rebuild: the offscreen inset map div is
  `w-56 h-36` = 224x144 px (`PrintStage.tsx:654,664`) but is drawn into a 400x260
  slot. Rendering at 400x260 fits ~70 deg lon / ~23 deg lat at z3, which already
  covers 51-71N. Do this first; `-Z2` is the durable version.

### D2 Census boundary file : CB 500k is correct AND is the only option
`cb_2020_us_zcta520_500k.zip` returns 200; `_5m` and `_20m` both **404** : Census
does not publish coarser ZCTA cartographic boundaries. So the only alternative is
TIGER, which is wrong here (water blocks -> ocean blobs on every coastal ZIP).
Spec 5.1 stands. The `-info` vertex-spacing check (S12 item 5) still applies.

### D3 Upstream feeds : Redfin is 93 days stale, Realtor.com is fresher than both
Measured 2026-09-03 by HEAD:
- Redfin `zip_code_market_tracker.tsv000.gz` 1,548,403,907 B, **LM 2026-06-02**.
  Still the correct file : there is only one ZIP-level tracker, and seasonal
  adjustment is a *column* (uniformly false), not a separate file.
  **93 days stale. The 100-day dead-feed alarm trips 2026-09-10.**
- Zillow: all four ZHVI variants exist and 200 (`..._tier_0.33_0.67_sm_sa_month`,
  `..._tier_0.33_0.67_month`, `..._sfrcondo_sm_sa_month`, `..._sfr_tier_..._sm_sa_month`).
  Keep `sm_sa` : it is the forecasting target and smoothed+SA is what you extrapolate.
  Note the consequence: Zillow already removed seasonality, so any per-ZIP
  seasonality work on ZHVI is measuring the smoother (consistent with the S10 cut).
- Realtor.com `RDC_Inventory_Core_Metrics_Zip.csv` 7,393,242 B, **LM 2026-09-03**
  (history file 829,650,423 B, LM 2026-09-02). 45 columns, listing-side.

### D4 Add Realtor.com. Do NOT add Zillow's Market Heat Index.
- Realtor.com is a third **estimand**, not a third copy of the same number:
  sold-side (Redfin) / stock (Zillow) / **listing-side supply** (Realtor).
  It carries `price_reduced_share`, `pending_ratio`, `active_listing_count` and a
  `quality_flag` : none of which the other two have. And it is currently the only
  feed that is not stale. 7.4 MB/month for the current-month file.
- Zillow Market Heat Index is a black-box 0-100 composite with no published recipe.
  It cannot be given an error bar, which is the one thing this project promises
  about every number it displays. Reject.

### D5 MoM : the spec's argument only proves half of what it claims
`update_market_data.py:119-129` passes Redfin's own `*_MOM` straight through;
`:99` **computes** `zhvi_mom` here from two adjacent ZHVI columns. So they are
two different things and Bug 9 only indicts the first:
- **Redfin MoM is theirs and is genuinely broken** : one-period change of a 90-day
  rolling window, so it compares a window against itself across two shared months.
- **ZHVI MoM is ours and is not broken** : no window overlap. It is just very low
  value: ~0.12% noise sd on a series Zillow already smoothed, so it mostly reports
  the smoother.
Drop both, but S6.4's "Not shipped. Ever." needs a second sentence giving the
second, weaker reason. As written the interview answer overclaims.

### D6 Legend anchors : keep p1/p99, RECOMPUTE each release, ship the breaks
**REVERSED after user pushback on 2026-09-03. The first version of this entry said FREEZE.
That was wrong; the reasoning is kept here because the correction is the interesting part.**

The freeze argument assumed cross-release comparison happens **by color**. It does not : it
happens by value, and every artifact already carries its own legend. What freezing actually
produces is a *stale* legend: as prices drift, fixed anchors swallow more ZIPs into the end
classes and the legend stops describing the map it is painting. That is the exact failure the
user said they did not want.

Policy now in S6.6:
- Recompute p1/p99 each release on that release's own `n >= 30` population.
- Ship the 8 boundary values in `snapshot.json` + `manifest.classing.<metric>.breaks`.
- Keep every release's breaks in manifest history -> cross-release comparison by value.
- Diff gate reports break movement (a quiet month moves anchors ~1%; a 20% jump must be seen).
- CONTRACT: `sum(class_counts) == non-null count for that metric`. Also closes the 398-ZIP gap.

**Exception: `*_yoy` diverging scales are FIXED at +/-25% symmetric with explicit clamping.**
Different failure mode. Prices drift slowly in one direction so a recomputed scale always fits;
YoY *swings* (p99 ~ +40% in a boom, +3% flat), so recomputing renders every regime equally
dramatic and erases the thing YoY exists to show. A clamp is not stale when the legend states it
("`>= +25%`" is true in every regime). S12 item 18 makes picking +/-25% an empirical exercise
rather than a guess.

### D7 No-data rendering : grey. No stripes. Three states, three channels.
1. No data (ZCTA exists, neither source reports), 6,664 ZCTAs -> solid `#E8E8E8`
   + its own legend entry. Never transparent.
2. No polygon (ocean, park, unpopulated) -> nothing painted, basemap shows through.
3. Below reliability floor -> real color at 0.38 opacity.
Hatching is rejected for the same reason S7.9 already rejected it for reliability:
illegible below ~8 px, which is most of the map at z3-z5. It also needs `addImage`
+ a raster pattern, which breaks the single constant paint expression that the
whole Phase 3 fix depends on.

### D8 Uncertainty fade stays ON. Not a toggle.
It is the honesty layer; making it optional invites turning it off, and it is
another piece of state that would have to survive the URL, the export and the
archived snapshot. If a control is wanted, put a before/after demo on the
methodology page, not a switch on the map.

### D9 Benchmarking in `deploy.yml` : NO browser bench, YES a size/RSS trend line
Two different things were conflated:
- Throttled-Chrome LCP/TBT in CI: rejected, and S10.4 already gives the reasons.
  Shared-runner CPU variance swamps the signal, it adds ~5 min to every deploy, and
  a graph of noisy numbers is worse than no graph.
- **Deterministic build facts are worth recording every deploy** because they are
  exact, not sampled: dist bytes, gz bytes per chunk, tile bytes, pipeline peak RSS,
  rows read/kept, source ETag. Append one JSON line per deploy to
  `bench/history.jsonl` and render it on the methodology page. Zero flake.

---
---

## 2026-09-03 : spec updated

All of D1–D9 applied to `docs/FINAL-SPEC-08-2026.md`: **22 anchored edits**, each asserting a
unique match before applying (backup at `scratchpad/FINAL-SPEC.bak2.md`). Verified after:
code-fence count even (102), no `-Z3` left anywhere including the mermaid diagram, all edited
tables well-formed. 2,821 -> 2,964 lines.

Sections touched: 2.3 · 3.3 · 5.1 · 5.3 · 5.6 · 5.7(A7) · 6.1a(new) · 6.4 · 6.6 · 7.9 · 8.7 ·
9(Phase 5, Phase 6) · 10.4 · 10.9 · 12(items 12, 16–19 added).

**D6 reversed** vs the entry above it : see that entry. Everything else landed as written.

---
---

## 2026-09-03 (later) : spec fork resolved, feed migration merged

### What happened
Another agent worked in `docs/FINAL-SPEC.md` (the OLD filename) instead of
`docs/FINAL-SPEC-08-2026.md`, so the tree briefly held two divergent specs. Resolved by
merging, not by picking a side.

- `FINAL-SPEC-08-2026.md` was **never damaged** : byte-identical to the 22-edit version.
- `FINAL-SPEC.md` was the **pre-2026-09-01-review base** plus one large new section. It had
  silently reverted ~12 earlier fixes. Not used as the merge base for that reason.

### Reverted-in-the-agent-file fixes that were NOT carried over (deliberately)
Each of these was fixed on 2026-09-01 and had regressed. The good file keeps the fix:
B1 three-jobs split · B3 manifest asset leaves carry `file`+`sha256` · **B4 `scales` keyed by
column name** (without it an `rse` of 0.0046 renders as **46** : silent wrong number) · B5
34-not-30 columns · B7 gated Bonferroni 5.85e-6 · §5.5 + A5 no-clamp bbox rule (clamping
re-creates a small Bug 3) · the two-`drop_duplicates` finding · the 33,771 denominator ·
`tiers_pct` as an object · the §6.2 K-attenuation derivation.

### What WAS carried over
- **§1.5 Upstream feed migration (246 lines), verbatim.** Independently verified before porting:
  new URL 200 at 1,331,318,985 B; `.csv.gz` 403; `index.json` 10,174 B; `property_types`
  2.86 GB; CSV header is exactly the 8 identifiers + 14 metrics x 3 it describes. All claims hold.
- The §0 supersession pointer, and the `Implementer:` line.
- §2.3 gets a supersession note explaining **why** the warn-once reasoning flipped to a 45-day
  CONTRACT hard-fail: warn-once was justified by "no available remediation", and a live
  replacement feed is exactly that remediation appearing.

### THE HEADLINE: Redfin replaced the feed. The old one did not 404 : it froze at 200 OK.
`redfin_data_center/housing_market/monthly/all_zips.csv`, 1.33 GB plain CSV (NOT gzipped),
refreshed 2026-09-02, period-descending so a `Range: bytes=0-20000000` gets the whole newest
period. 29,738 ZIPs latest vs 20,010 on the old feed. 14 metrics, up from 11.
**The All-Residential filter and the 5-pair PROPERTY_TYPE contract are now dead code** : the
new file *is* the aggregate. Delete them; do not port them.

### Two of my earlier answers were corrected by this
- **MoM.** I said ZHVI MoM was ours-but-worthless and should be dropped. §1.5.6 is right and
  I was wrong: `zhvi_mom` **stays**, because `sm_sa` is smoothed + SA on true calendar months,
  which is the one place MoM means what a reader thinks. And Redfin MoM is no longer a judgement
  call at all : it is **0 of 29,738 non-null**, i.e. the series does not exist at ZIP level.
  That is a strictly stronger interview answer than the Bug 9 argument.
- **Realtor.com (D4).** Materially weakened, flagged `[RECONSIDER]` in §6.1a and as §12 item 20.
  The freshness argument is dead, and `ACTIVE LISTINGS`, `MONTHS OF SUPPLY` and price cuts all
  now come from Redfin. Only `median_listing_price` over *all* active inventory (vs Redfin's
  new-listings-only), `pending_ratio` and `quality_flag` remain unique. **Open decision.**

### New §12 items: 20-24 (21 and 24 are the dangerous ones)
21 : §2, §4 and §6 still describe the dead TSV. §1.5 must stay first-read until they are rewritten.
24 : delete the `* 100` in `_coerce_value()`; the new feed already ships percent. Silent 100x.
22 : every coverage number keyed to 20,010 is now suspect, incl. the 19.7% no-data share.

### Housekeeping
- `docs/FINAL-SPEC.md` deleted and re-untracked (the agent had re-added it to the index).
  Its full text is preserved at `scratchpad/FINAL-SPEC.agent-version.md`. `.gitignore:129`
  (`docs/FINAL-SPEC*.md`) covers both names, so this cannot recur through git.
- **ONE spec file only: `docs/FINAL-SPEC-08-2026.md`.** 3,265 lines, 106 fences (even).
- Untracked junk left in the tree by the exploration: `dl.html`, `head.csv`, `hm_head.csv`,
  `idx.json`, `zh.txt`, `temp-redfin/`. `temp-redfin/` is exactly what Phase 0.3 says must never
  sit in the working tree. Left in place, not deleted : `temp-redfin/` holds the saved Redfin
  methodology page that §1.5.4's legacy-name table cites as its source. Move it, do not lose it.

---

## 2026-09-05 : PHASE 1 LANDED: feed migration, correctness fix, and the panel

`scripts/update_market_data.py` and `scripts/tests/` are deleted. `pipeline/` replaces them:
`contracts.py units.py sources.py redfin.py zhvi.py dim.py panel.py serialize.py __main__.py`.
Tests moved to `tests/`, fixtures cut from the real feed, 21 passing. Frontend moved in the
same change, because `KEY_ORDER` changed and the site would otherwise render undefined.

### Verified against the real 1.33 GB file, not a sample

Full run, `python -m pipeline --redfin-csv <local> --zhvi-csv <local> --skip-probe`:

- **4,930,000 rows · 173 periods (2012-03-31..2026-07-31) · 33,952 ZIPs** : every figure
  matches the spec's independent measurement.
- **0 duplicate `(PERIOD END, REGION NAME)`** across all 4.93M rows.
- `panel.parquet` is **274.1 MB**, 173 x 33,952, **83.9% filled** (the panel is ragged; not
  every ZIP reports in every period). Spec estimated ~262 MB.
- Latest period 2026-07-31 has **29,738 ZIPs**, against 20,010 on the dead feed.
- Coverage against `zcta-meta.csv`: both 25,604 · redfin_only 3,315 · zhvi_only 658 ·
  no_data 4,194 · **819 orphans** (Redfin ZIPs with no ZCTA polygon; written to
  `build/orphans.json` rather than silently dropped).
- Ingest is ~35 s for the whole file. pyarrow, streamed to parquet; the uniqueness check
  reads back only the two key columns, so peak memory is bounded.

### Two bugs found DURING implementation, both caught by contracts, not by review

**1. The RANGES in spec section 8.4 reject real rows, and not only the two the spec knew about.**
The contract fired on the first smoke run. Measured over all 4,930,000 rows:

| column | spec bound | measured | verdict |
|---|---|---|---|
| `median_dom` | (0, 3650) | 0..**18,504** | bound was a 10-year cap; real data is 50 years |
| `median_sale_price` | (1e3, 1e8) | **1.00**..65,900,010 | a real $1 sale exists in history |
| `median_ppsf` | (1.0, 1e5) | 0..**2,175,007** | |
| `median_list_price` | : | 100..**999,999,999** | an upstream sentinel; **0 in the latest period** |
| `avg_sale_to_list_ratio` | (0.5, 2.0) | **exactly 50.00..200.00** | Redfin clamps it; the spec's percent-scale (50,200) is exactly right |
| `sold_above_list` | (0.0, 1.0) | 0..100.04 | percent scale confirmed |

Bounds in `pipeline/contracts.py` are now measured and commented with the measurement. They
are the **snapshot** contract (latest period); full-file extremes are noted where they differ.

**2. `units.coerce` ran twice, so the `/100` was applied twice.** `redfin.latest_records`
coerced, then `serialize.assemble` coerced the same values again. `median_dom_yoy` for 30309
shipped as **0.17 days instead of 16.55**. Caught by comparing against real lag-12 levels, not
by reading the code. `latest_records` now passes raw values through; `assemble` is the ONE
coercion point, and the docstring says so.

### The `/100` on `median_dom_yoy` / `months_of_supply_yoy` is now PROVEN, not asserted

`tests/fixtures/redfin_sample.csv` is 13 periods x 11 ZIPs cut from the real feed : 13 is the
minimum that makes a lag-12 comparison possible. Against real lag-12 levels at 2026-07-31,
`published / 100` matches the level difference on **every** row:

| ZIP | median_dom now | a year ago | published YoY | /100 | actual difference | percent change |
|---|---|---|---|---|---|---|
| 10001 | 110 | 66 | 4407.87 | **44.08** | **44.00** | 66.67 |
| 65262 | 13 | 55 | -4199.07 | **-41.99** | **-42.00** | -76.36 |
| 90210 | 50 | 84 | -3396.46 | **-33.96** | **-34.00** | -40.48 |

Independent confirmation from the full-file scan: after the division the column's range
(-18,413..18,466) is the same scale as the LEVEL column (0..18,504). A percent change would
not be. The test judges the percent hypothesis **in aggregate**, because on a few rows the two
coincide numerically : 78701 is -16 days against -16.33 percent : and a per-row
"is not a percent" assertion fails on exactly those.

### Decisions taken, with reasons

- **Phase 1 ships Redfin's PUBLISHED YoY**, with the `/100` correction for `median_dom` and
  `months_of_supply`. It does NOT recompute YoY from levels (spec section 4.3's rule). Reason:
  Phase 1's own Verify criteria test the divided-published path, and section 9 assigns "YoY at
  lag 12" to Phase 5. The panel Phase 1 builds is what makes the Phase 5 swap a small change.
- **Staleness warns; it never hard-fails.** The spec's own section 1.5.1 shows why a 45-day hard
  fail cannot work: it refuses to publish, so the manifest carrying the outage banner is never
  written and the banner can never render. `STALE_WARN_DAYS = 45` warns;
  `MAX_PERIOD_AGE_DAYS = 120` (two missed publications) is the only fatal case.
- **The dropdown offers 8 of 15 metrics** (`PAINTED_METRICS`), per the measured redundancy
  argument. All 15 ship on the wire and appear in the ZIP detail panel.
- **`formatChange` takes a unit.** `percent | ppt | days | months`. Rendering a day difference
  with a `%` would put Redfin's mislabelling back after the pipeline removed it.

### Benchmark gate : both baselines recorded, and they are NOT comparable

`bench/results/phase0-baseline.json` (pre-migration) and `bench/results/phase1-after.json`.
Same pinned conditions: slow4g / 4x CPU / 1440x900 / 5 runs / pinned view.

| | phase0-baseline | phase1-after | change |
|---|---|---|---|
| LCP | 7352 ms | 7228 ms | -1.7% |
| TBT | 5120 ms | 4053 ms | -20.8% |
| transfer | 4,793,964 B | 5,247,137 B | **+9.5%** |
| heap | 62.4 MB | 64.1 MB | +2.7% |
| metric switch | 3375 ms | 3190 ms | -5.5% |

**Transfer is up on purpose and this is the whole reason the gate exists.** The latest period
went from 20,010 reporting ZIPs to 29,738 (+48.6%), so there are far more non-null cells even
though the column count fell 43 -> 38. Every performance claim from here on must name which
baseline it is against. The 2026-08-29 figure (`LCP 7016 · TBT 4178 · transfer 5,531,204 ·
heap 73.8 MB · metric switch 2650`) measured the old feed's payload and is no longer a valid
comparand for anything.

Both runs still warn "no performance.measure marks" : `src/lib/perf.ts` is Phase 3 and lands
next, alone.

### Note for whoever runs the first CI pipeline job

`npx playwright install chromium --only-shell` was needed locally mid-session; the browser
had disappeared from the Playwright cache between two benchmark runs.

---

## 2026-09-05 : PHASE 2: diff gate, the deploy fix, fingerprinting

### The diff gate is calibrated from real data, and the spec's estimate of it was wrong

`scripts/calibrate_diff_gate.py` -> `tests/baselines/diff_gate.json`. Rule:
`max(P99 of the observed moved>25% distribution x 1.5, floor 0.01)` over the panel's own
**172** month-over-month transitions (the spec said 170; that came from the void `171 x 24,619`
shape). ZHVI is calibrated separately from its own wide monthly file, 318 transitions.

| metric | limit | observed p99 | observed max | **observed median** |
|---|---|---|---|---|
| `median_sale_price` | 0.281 | 0.187 | 0.191 | **0.141** |
| `median_list_price` | 0.296 | 0.197 | 0.204 | **0.140** |
| `median_ppsf` | 0.216 | 0.144 | 0.146 | **0.104** |
| `zhvi` | 0.010 (floor) | **0.000** | 0.000 | 0.000 |

**Correction to spec section 8.5.** It asserts "a threshold near 0.05" and predicts the
property-type bug would trip it "~6x". Both are wrong. A ZIP median over ~14 sales is genuinely
noisy: in a **normal** month **14.1%** of ZIPs move their median sale price by more than 25%.
The threshold cannot sit near 0.05 without firing every single month, so it lands at 0.281.

**The gate still catches the bug, but the margin is 1.2x, not 6x.** Measured for real by running
the gate on the previously published snapshot (`HEAD~1:public/data/zip-data.json`, the buggy
pipeline's output) against this build:

| metric | moved>25% | limit | verdict |
|---|---|---|---|
| `median_sale_price` | **33.9%** of 19,901 | 28.1% | TRIPS |
| `median_list_price` | **30.3%** of 18,885 | 29.6% | TRIPS |
| `median_ppsf` | **22.9%** of 19,753 | 21.6% | TRIPS |
| `zhvi` | 0.0% of 26,262 | 1.0% | passes |

ZHVI passing is the right answer and a useful property: the bug was Redfin-side, so the gate
localises the fault to a source rather than merely saying "something moved".

Caveat, stated because the number will be quoted: this transition confounds three things : the
property-type bug, a two-month period gap (2026-05-31 -> 2026-07-31), and the two series Redfin
redefined. It is not a clean measurement of the bug alone. It IS exactly the transition the gate
sees in production, and it trips.

**ZHVI needed a threshold floor.** `moved>25%` is exactly 0.000 in all 318 monthly transitions
: ZHVI is `sm_sa`, smoothed and seasonally adjusted : so P99 x 1.5 sets the threshold to 0.0 and
the gate would fire on a single outlier ZIP. `FLOOR = 0.01` in the calibration script, with the
measurement in the comment.

**One check the per-ZIP test cannot do alone**, kept and tested: a uniform 15% national lift
moves NO individual ZIP past the 25% per-ZIP test, so the per-ZIP check is blind to it.
`test_national_median_shift_is_caught_even_below_the_per_zip_threshold` asserts exactly that,
and asserts the per-ZIP fraction is 0.0 first so the test cannot pass for the wrong reason.

### Bug 6 : the deploy fix

`deploy.yml` gains `workflow_call` with a `ref` input; `update_data.yml` gains a `deploy` job
that calls it with the data commit's SHA. A push made with `GITHUB_TOKEN` does not trigger
workflows, so `deploy.yml`'s `on: push` never fired for the data commit.

`ref: inputs.ref || github.sha` is load-bearing. Under `workflow_call` the job inherits the
CALLER's event, so `actions/checkout` would default to the SHA as of when the cron fired :
before the data commit : and deploy LAST month's data. That symptom is indistinguishable from
Bug 6 itself, which is why the deploy job prints the SHA and `period_end` it is publishing.

**Acceptance test, still owed:** confirm a Deploy job appears in the same run graph as a
publish. YAML that parses proves nothing here.

### Fingerprinting and staleness

`sources.fingerprint()` hashes `{etag, content_length, sha256 of the first 1 MB, first data
row}`. `Last-Modified` is recorded but excluded, and `LAST UPDATED` is excluded from everything:
both are stamps the publisher controls, not properties of the bytes, and including either makes
"warn once per fingerprint" degenerate into "warn every run".

Unchanged fingerprint -> exit 0, no download, no publish. Nothing new exists; that is not a
failure. `--force` overrides.

Staleness **warns**, never fails, in both the pipeline and the workflow. Spec section 1.5.1
already contains the reason and an earlier draft contradicted itself on it: a hard fail refuses
to publish, so the manifest carrying the outage banner is never written and the banner can never
render.

### `notify` no longer opens one issue per failed run

It finds the standing `pipeline-failure` issue, reopens it if closed, and comments. The old
version created a new issue on every failure, so a persistent upstream problem buried its own
signal in duplicates. Stage reports upload as a `pipeline-reports` artifact on every run.

### BLOCKED, and not worked around

Spec Phase 2 wants an immutable `data-YYYY-MM` release plus a ~6 KB pointer commit.
**`gh release list` is empty** : there are no releases at all : and creating the first ones is an
outward action on a public repo, so it needs the user, not an agent. Until then
`update_data.yml` copies `build/` into `public/data/` after both stage reports read `ok`. The
copy is at least separated from the build, so a failed build leaves `public/data/` untouched,
which the old in-place write did not.

This also still blocks, in the order todos.md already records: the archive untrack, the
`.gitattributes` LFS rule removal, and the ZHVI vintage archive.

---

## 2026-09-05 : PHASE 3: the choropleth fix

### The bug is gone, and it is now measured rather than argued

`bench/verify-choropleth.mjs` is the committed acceptance check. Against the production
build at 4x CPU throttle:

```
tileRequestsCausedBySwitch: 0
sourceReloadCounter: { before: 0, after: 0 }
```

Both conditions the spec names. Before Phase 3, every metric change called
`setPaintProperty("zips-fill", "fill-color", <step expression>)`; maplibre-gl's
`style_layer.ts` returns `isDataDriven || wasDataDriven` as `requiresRelayout`, so `style.ts`
marked the source `'reload'` and every loaded tile was re-sent to the worker, re-parsed from
cached PBF, its fill bucket rebuilt and its GPU buffers re-uploaded. In auto-scale mode this
fired on every `moveend`.

Now both `fill-color` and `fill-opacity` are CONSTANT expressions set once at `addLayer`, and
only feature-state changes. `setFeatureState` does not trigger a relayout.

### Benchmarks : slow4g / 4x CPU / 1440x900 / 5 runs / pinned view

| | phase0-baseline | phase1-after | phase3-after |
|---|---|---|---|
| LCP | 7352 ms | 7228 ms | **7012 ms** |
| TBT | 5120 ms | 4053 ms | **2934 ms** |
| long task count | 40 | 38 | **22** |
| transfer | 4,793,964 B | 5,247,137 B | 5,247,137 B |
| JS heap | 62.4 MB | 64.1 MB | **55.9 MB** |
| **metric switch** | **3375 ms** | 3190 ms | **1491 ms** |

phase0 and phase1 carry the harness warning "no performance.measure marks"; phase3 does not,
because `src/lib/perf.ts` landed. Transfer is unchanged from phase1 : Phase 3 touches no payload.

### What the remaining 1491 ms actually is, measured rather than assumed

The harness's "metric switch" times a Playwright dropdown interaction, not choropleth work.
Decomposed at the same 4x throttle (`bench/verify-choropleth.mjs` marks, plus a control run
that re-selects the ALREADY-selected option so no metric change happens):

| | ms @ 4x |
|---|---|
| dropdown open + click, **no metric change at all** | **580** |
| `class:breaks` : quantile breaks over 33,771 values | 69 |
| `class:assign` : build the 33,771-entry class map | 32 |
| `map:applyChoropleth` : write 17,053 feature states | **38** |
| `map:metricSwitch` : React effect to two frames later | 416 |

So ~580 ms is the Radix Select UI and ~416 ms is React re-rendering a tree that carries 33,771
ZIPs in props. **The choropleth work itself is 139 ms.** The spec's "< 150 ms" target is met by
the choropleth; it was never scoped to the dropdown or to React.

`class:breaks` + `class:assign` are `LegacyClassSource`, the interim authority. Phase 4's
`PaintTable` is an O(1) array read and deletes both, which is the remaining 101 ms.

### Two measurements that contradicted the spec, and one of them mattered a lot

**1. `setFeatureState` costs 0.14 us, not ~30 us.** Micro-benchmarked in-page: 10,000 calls in
1.4 ms. The full 33,771-ZIP set is therefore ~5 ms of work, a third of one frame.

**This made `CHUNK = 8_000` actively harmful.** Chunking at 8,000 spread the set over five
animation frames : and that did not cost five frames of writing, it cost five frames of
WAITING, because each chunk dirties the source and MapLibre does a full map render between
them. Raising `CHUNK` to 50,000 so the set lands in one frame took `map:applyChoropleth` on a
metric switch from **579 ms to 9 ms** unthrottled (38 ms at 4x). Nothing else changed.

The chunking mechanism is kept as a safety valve above ~100k ZIPs, with the measurement in the
comment so nobody re-tunes it downward on the old assumption.

**2. Skipping no-op writes halves the work on a switch.** The painter caches the last class
written per ZIP; a metric change leaves 16,718 of 33,771 ZIPs in the same class, so only 17,053
writes are needed. This does NOT weaken the full-set guarantee : every ZIP is still visited
every epoch, and MapLibre's own feature-state store already holds the value that would have
been re-written, so a skipped write and a redundant write leave the map identical. The
invariant it depends on (nothing else clears feature state) is documented at the field.

### The palette is derived, not asserted

`scripts/palette/derive_ramp.mjs` resamples the 12-hex source at equal CIELAB arc length and
runs the Machado-2009 CVD simulation in LINEAR RGB (applying those matrices to gamma-encoded
values, a common shortcut, overstates the remaining contrast). It refuses to write a ramp whose
L* is not monotone or whose minimum adjacent dE76 under simulated CVD falls below 10.

Measured, 12 colours -> 7:

| | source | derived |
|---|---|---|
| adjacent dE76 coefficient of variation | 0.2364 | **0.0524** |
| min adjacent dE76, protanopia | 9.01 | **19.34** |
| min adjacent dE76, deuteranopia | 8.43 | **12.68** |
| min adjacent dE76, tritanopia | 7.93 | **12.04** |
| L* | 96.9 -> 12.9, monotone | 96.9 -> 12.9, monotone |

This independently reproduces the spec's ramp exactly except `#EB5D5E` where the spec wrote
`#EB5E5E` : one unit in one channel, i.e. rounding. The spec's CVD figures (7.4 -> 11.9) differ
from mine; mine are computed in linear RGB at severity 1.0 and the script is the record.

### One class authority at a time

`LegacyClassSource` exists because Phase 3 ships a paint expression reading
`["feature-state","k"]` while the artifact that supplies `k` does not ship until Phase 4.
Without it the whole map renders `NO_DATA_COLOR`. `ChoroplethPainter` never learns where
classes come from, so Phase 4 swaps the authority in one line.

The Legend now renders the SAME break values the map is painting, straight from the live
`ClassSource`, plus a no-data swatch. It previously computed its own quantiles from its own
sample, so it could describe a scale the map was not using. Its value formatter also stopped
sniffing substrings of the metric key : that read `months_of_supply` as neither price nor ratio
and would have read any future `*_price_ratio` as a price.

### Already done, so not redone

Phase 3 lists "code-split the jsPDF/html2canvas export path". It is already split:
`ExportSidebar` is `React.lazy`, and `pdf-export` (403 KB) and `html2canvas` (199 KB) are
separate chunks. `grep -c "jsPDF\\|html2canvas" dist/assets/index-*.js` returns 0.

### Tests

`src/lib/__tests__/choropleth-painter.test.ts`, 12 cases, including the two the spec calls
mandatory: switch -> pan away -> pan back shows the correct class, and an aborted metric change
never applies stale feature state. The rAF stub queues callbacks and drains on demand rather
than running them synchronously : a stub that registers a frame it never runs wedges the
painter in a way a real browser never does, and the first version of the test failed for
exactly that reason rather than for a real defect.

---

## 2026-09-05 : the before/after the spec asked for, and it is worse than the example

Phase 1's Verify says "publish the before/after for 30309, 10001, 90210, 60614, 78701 in the PR
description". There is no PR, so it goes here. Both columns are real: the LEFT is what the site
actually published (`ed533dd:public/data/zip-data.json`, the last commit of the broken
pipeline), the RIGHT is the all-residential aggregate from the new feed at the same
`PERIOD END = 2026-05-31`.

| ZIP | published (buggy) | truth (all residential) | error on the price |
|---|---|---|---|
| 30309 | $360,000 / **105** sales | $402,500 / **146** sales | −10.6% |
| 10001 | $2,637,500 / 30 sales | $2,637,500 / 30 sales | 0.0% |
| 90210 | $1,840,000 / **7** sales | $6,400,000 / **75** sales | **−71.3%** |
| 60614 | $1,240,000 / **5** sales | $849,500 / **368** sales | **+46.0%** |
| 78701 | $541,000 / 72 sales | $537,000 / 75 sales | +0.7% |

The sales counts are the tell. 90210 published a median computed over **7** transactions when
75 existed; 60614 over **5** when 368 existed. 10001 matching exactly is not the bug being
absent : it is the coin landing on the aggregate row that month.

**The spec's own example numbers no longer reproduce, and that is a confirmation rather than a
discrepancy.** It quotes 30309 as $575,000 across 9 sales (a Townhouse row). The published value
today is $360,000 across 105. Both are wrong and they are wrong *differently*, because
`drop_duplicates` on an unproven key delegates the choice to quicksort's pivot, and the pivot
depends on the values inside each 100,000-row chunk. The defect re-randomizes on every run. Any
test written against one of those observed values would have been testing the coin, not the code.

`tests/test_pipeline.py::test_30309_reports_the_all_residential_truth` therefore asserts the
aggregate ($402,500 / 146) and asserts the published figure is not reachable from that row.
`test_every_fixture_zip_has_exactly_one_row_per_period` is the general form: the old feed had
five rows per (ZIP, period) and the code deduplicated on ZIP alone, so a second row appearing
here would make every downstream number a coin flip again.

---

## 2026-09-05 : copyright year automation

`scripts/update_license_year.mjs` rolls the END year of `Copyright 2025-2026 Jasper Chen`. The
start year never moves: 2025 is a statement of fact about when the work was first published,
while the end year is the last year it was modified, and only the second one has to advance.

Three behaviours worth knowing:

- A single-year notice is **widened**, not replaced: `Copyright 2025 X` in 2027 becomes
  `Copyright 2025-2027 X`. Replacing it would shorten the term claimed rather than extend it.
- The file list is explicit, not a glob. A glob would sweep `node_modules/` and `dist/` and
  rewrite third-party notices, which is both wrong and a licence violation.
- It refuses to write a start year that is after the target year, and refuses an implausible
  target, rather than "fixing" a file into a backwards range.

Two triggers, deliberately:

- `.github/workflows/license_year.yml`, cron `7 0 1 1 *`. Seven minutes past midnight rather
  than exactly midnight : every cron on the platform lands on `:00` and this job does not care.
- A CI step (`--check`) so a failed or disabled cron shows up instead of leaving a stale year on
  a public repo for a year. There is a ~7-minute window on 1 January where CI could go red
  before the cron fires; that is the cost of the backstop being real.

It does NOT call `deploy.yml`. Unlike `update_data.yml` that is not an oversight:
`deploy.yml` carries `paths-ignore: ['**.md', 'docs/**']`, so a LICENSE-only commit would not
deploy from a human push either, and nothing in `dist/` reads the year.

---

## 2026-09-05 : the spec is now tracked, on purpose

`docs/FINAL-SPEC-08-2026.md` was untracked by convention (`.gitignore` carries
`docs/FINAL-SPEC*.md`) but `docs/FINAL-SPEC.md` had been tracked all along, and a previous
session staged a `git mv` to the new name. Phase 1's `git add -A` carried that rename into
`1249f88`, so the spec has been in git since then.

Untracked again on request: `git rm --cached`, and the `.gitignore` rule that already covered
it now does its job. The last tracked copy is at `1249f88..d5b662f` if it is ever needed, which
is more recovery than the convention promised : it said explicitly "no git history and no
recovery".

---

## 2026-09-05 : react-router 6 -> 7, and why the advisories were not the reason

`npm audit` reported two moderate advisories against `react-router@6.30.6`.

**Neither is reachable in this codebase**, checked rather than assumed:

| advisory | why it does not apply here |
|---|---|
| GHSA-337j-9hxr-rhxg : arbitrary constructor injection via `deserializeErrors()` in **SSR hydration** | This is a static SPA on GitHub Pages. No `createBrowserRouter`, no `RouterProvider`, no `HydratedRouter`, no `hydrateRoot`. The hydration path does not exist. |
| GHSA-wrjc-x8rr-h8h6 : open redirect via backslash in `<Link>` / `useNavigate` | `useNavigate` appears **nowhere**. There is exactly one `<Link>`, `to="/"`, a hardcoded literal. No user input reaches a navigation target. |

So the upgrade was not a fix for an exploitable hole. It was taken anyway, for a
different reason: **an audit that always reports something is an audit nobody reads.**
Same argument as a contract that fires every month.

**It cost nothing, and that was verified rather than hoped.** Zero source changes :
`BrowserRouter`, `Routes`, `Route`, `Link`, `useLocation` and `useSearchParams` are the
entire surface and all keep their v6 API in v7. `tsc`, lint, 75 vitest, 34 pytest and
the production build all pass untouched.

**Runtime-checked on both versions, same script, same three surfaces** : because
`useSearchParams` carries the app's whole URL state (zip, metric, lat, lng, zoom) and a
silent regression there would look like a map bug, not a router bug:

| check | v6.30.6 | v7.18.3 |
|---|---|---|
| deep link `?metric=median_dom` read back into the UI | "Median Days on Market" | identical |
| metric change written back to the URL | `...&metric=median_sale_price` | identical |
| catch-all route renders NotFound with a working link | `404`, href `/Domapus` | identical |

**One thing the comparison caught and cleared.** The URL after a metric change is
`/Domapus?...` with no trailing slash, which looked like a v7 basename regression.
Running the identical script against a v6 build produced the same string, so it is
pre-existing behaviour and not something the upgrade introduced. Worth knowing anyway:
GitHub Pages 301s `/Domapus` to `/Domapus/`, so a copied URL costs one redirect hop.

**Cost:** the main bundle grows 402,753 -> 419,240 bytes, +16 KB uncompressed, ~+4%.
Accepted; it is a fraction of the 5.0 MB the page already transfers, and it does not
touch the critical path the phase-3 work was measured on. The choropleth acceptance
check still reports 0 tile requests and `map:sourceReload` = 0 on the v7 build.

Also dropped `d3-array` and `@types/d3-array` from `package.json`. Nothing in `src/`,
`scripts/` or `bench/` imports it; it stays installed as a transitive dependency of
`d3-scale`, so this removes a declaration, not a package.

---

## 2026-09-05 : `docs/ENGINEERING-LOG.md` untracked

Same reasoning as the spec: a local working document that churns far too fast to be
worth reviewing in diffs. `git rm --cached`, rule added to `.gitignore`, file stays on
disk. History up to `50cc65b` remains in git if an earlier version is ever wanted.

`docs/AGENT-LOG.md` and `docs/todos.md` stay tracked : they are the handoff surface
between sessions, and a handoff nobody else can read is not a handoff.

---

## 2026-09-05 : CI failed on a pin I chose badly, and the fix is a guard not a bump

**What broke.** `pip install -r requirements.txt` spent four minutes compiling and died on:

    Could not find a package configuration file provided by "Arrow"
    error: command 'cmake' failed with exit code 1
    ERROR: Failed building wheel for pyarrow

**Cause, and it was mine.** I pinned `pyarrow==19.0.1` because that is what `python -c "import
pyarrow"` reported locally. `.python-version` is **3.14**, and pyarrow 19 has no cp314 wheel, so
pip fell back to a source build. The log gives it away: `build/lib.linux-x86_64-cpython-314`.
`numpy==2.2.4` was doing the same thing directly underneath.

The trap is a two-interpreter local machine: bare `python` is **3.13.5**, bare `pip` targets
**3.14.5**. So `pip install` produced cp314 wheels while `python -c "import pyarrow"` reported
the 3.13 environment's version. Pinning what `python` reported pinned the wrong environment's
answer. `py -3.14` reaches the interpreter CI actually uses; todos.md now says so.

**Measured wheel availability** (PyPI, cp314 manylinux x86_64):

| package | first release with a cp314 wheel |
|---|---|
| `pyarrow` | **22.0.0** (19.0.1 is three majors short) |
| `numpy` | **2.3.2** (2.2.4 is short) |
| `pandas` | 2.3.3 : the existing comment was right |

**Fixes, in order of how much they matter.**

1. **`pip install --only-binary=:all:` in both workflows.** This is the real fix. It converts
   "no wheel for this Python" from a four-minute CMake error that names Arrow rather than the
   cause into an immediate one-liner that *lists the versions that would work*:

       ERROR: Could not find a version that satisfies the requirement pyarrow==19.0.1
       (from versions: 22.0.0, 23.0.0, 23.0.1, 24.0.0, 25.0.0, 25.0.1)

   Verified both ways: it rejects the old pin instantly and accepts the new file.

2. **`pyarrow==25.0.1`.** Latest, not the 22.0.0 minimum, because the version had to be
   re-verified against the real file either way and there is no reason to verify an older one.
   **The whole 1.33 GB pipeline was re-run under Python 3.14 with pyarrow 25 and
   `zip-data.json` is byte-identical** : sha256 `bd796dfe351a9b15fc4400279b0c49e12a3e267d4ed3c2f86fa6f328370198d8`
   before and after, with panel shape, coverage and orphan count all unchanged. The bump moves
   no published number. 34 pytest pass on 3.14.

3. **`numpy` removed, not bumped.** Nothing in `pipeline/`, `tests/` or `scripts/` imports it :
   `gate.py` computes its own median precisely so the gate carries no numeric dependency : and
   it arrives transitively via pandas anyway (2.5.2 on the 3.14 env). Declaring a package
   nothing imports is how you end up maintaining a pin for a dependency you do not have. Phase 5
   adds it explicitly with scipy and statsmodels.

**The general shape, again.** A constant was carried into source from whatever the local
environment happened to report, without checking it against the environment that would actually
consume it. That is the same failure as the choropleth chunk size and the inherited column
bounds: a plausible number nobody checked against the thing itself.

### Deploy acceptance test : partial result from run 33974615713

The failed run is still informative, because two of the three jobs behaved correctly:

| job | result | reading |
|---|---|---|
| `update-data` | failure | the pip build, above |
| `deploy` | **skipped** | correct : `needs.update-data.outputs.changed` is empty when update-data fails |
| `notify` | **success** | opened **#90 "Market data pipeline failure"** with the `pipeline-failure` label |

So the notify rewiring is **verified working**: one labelled issue, not one issue per run.
`deploy` skipping on a failed build is also the right behaviour, but it means the actual Bug 6
acceptance test : a Deploy job in the same run graph as a *successful* publish : is still owed
and needs a green `update-data`.

---

## 2026-09-05 : the deploy acceptance test, and the gap it exposed

Run 33985964118, after the pyarrow fix: **`update-data` succeeded**, and `deploy` was
**skipped**.

That skip is correct. `if: needs.update-data.outputs.changed == 'true'`, and the data had
not changed : same Redfin vintage, same period, already published locally : so
`data_points_changed` was 0, nothing was committed, and there was nothing to deploy.

**But it means the fix for Bug 6 could not be verified.** The bug is "the data commit never
deploys"; the acceptance test is "a Deploy job appears in the same run graph as a publish";
and until upstream data happens to change there is no publish to attach it to. A fix that
cannot be tested until the failure condition recurs naturally is a fix nobody can trust.

**Added `force_deploy`, a dispatch-only input.** `if: ... || inputs.force_deploy` runs the
Deploy job regardless of whether data changed. `ref` is then empty, and `deploy.yml` already
falls back to `github.sha` for exactly that case. It doubles as the way to redeploy current
data after a frontend-only change.

Run history so far:

| run | update-data | deploy | notify | what it proved |
|---|---|---|---|---|
| 33974615713 | failure (pyarrow build) | skipped | **success** | notify opens ONE labelled issue (#90), not one per run; deploy correctly refuses to run on a failed build |
| 33985964118 | **success** | skipped | skipped | the pipeline runs end to end on the runner; the no-change path publishes nothing, as designed |
| next, with `force_deploy` | : | : | : | the Bug 6 wiring itself |

---

## 2026-09-05 : the rest of the dependency alerts

The push warned about 5 alerts where local `npm audit` reported 0. Split by ecosystem:

**pyarrow, GHSA-rgxp-2hwp-jwgg, HIGH** : use-after-free reading an IPC file with
pre-buffering, `>= 15.0.0, < 23.0.1`. Already showed `state: fixed` by the time it was
looked at, because the CI fix had moved the pin to 25.0.1.

**This one retroactively justifies a choice that was made for a different reason.** The pin
had to clear cp314, whose minimum is 22.0.0; latest was chosen instead only because the
version needed re-verifying against the real file either way. **22.0.0 would have satisfied
the wheel requirement and kept a high-severity advisory open.** Picking the minimum that
satisfies the stated constraint is not the same as picking the right version, and here the
difference was a HIGH.

We do not read Arrow IPC files : the pipeline reads CSV and reads/writes Parquet : so the
advisory was very likely not reachable either. Fixed regardless; the cost was zero.

**requests, GHSA-gc5v-m9x4-r6x2, medium** : insecure temp file reuse in
`extract_zipped_paths()`, `< 2.33.0`. Bumped to 2.33.0. Pure-Python wheel, so no cp314
question. 34 tests pass on 3.14.

**react-router x2, medium** : fixed by `d6a1380`; the alerts predate that push and clear on
the next scan. Local `npm audit` already reports 0.

---

## 2026-09-05 : a workflow GitHub silently refused to run

**Symptom.** Three consecutive CI runs failed with no failing step, no
annotation, and no log : `gh run view` said only "This run likely failed because
of a workflow file issue". The giveaway was in `gh run list`: the workflow's name
showed as **`.github/workflows/ci.yml`** rather than **`CI`**. GitHub falls back
to the file path when it cannot parse the file well enough to read its `name:`.

**Cause.** One line:

    run: pip install --only-binary=:all: -r requirements.txt

A plain YAML scalar **may not contain ": "** : colon followed by space. Here
`--only-binary=:all:` is followed by ` -r`, so the parser sees a nested mapping
where a string was intended. Nothing about the line looks like YAML, which is
what makes it easy to write and hard to see. In a block scalar the same command
is fine:

    run: |
      pip install --only-binary=:all: -r requirements.txt

**How it got in.** I edited `ci.yml` and then validated `update_data.yml`. The
other file got the same flag but inside an existing `run: |` block, so it was
genuinely fine : and its run succeeded, which made the green "Update ZIP code
market Data" run look like evidence the change was good. Validating a file
adjacent to the one you changed is not validating your change.

**Fix, and the guard.** `scripts/check_workflows.py` strict-parses every
workflow and reports file, line and column. Verified both directions: it passes
on the corrected tree and, with the plain scalar reintroduced, reports
`ci.yml: mapping values are not allowed here (line 67, column 44)`.

Wired in **two** places, deliberately:

* `.githooks/pre-commit` : the only place that catches `ci.yml` breaking itself,
  since a workflow that will not parse never reaches the job that would check it.
  Skips silently if PyYAML is absent so it cannot block a commit on a bare
  machine.
* the `pipeline` CI job : catches every *sibling* workflow, and runs even for
  contributors who have not enabled the hook.

Neither placement covers the whole space alone. The pair does, and the docstring
says which is which so nobody later deletes one as redundant.

**Worth noting what this failure mode costs.** A broken workflow file is
invisible in every place you would normally look: no red step, no annotation, no
log line. Only the run's *name* changes. That is a worse signal than the
property-type bug's, which at least produced a wrong number somebody could check.

---

## 2026-09-05 : Bug 6 is verified fixed

Run **33986134801**, dispatched with `force_deploy=true`:

    update-data      ->  success
    deploy / deploy  ->  success      <- a Deploy job in the SAME run graph
    notify           ->  skipped

That is the acceptance criterion the spec names, and it is the one that could not be met by
reading YAML: a miswired `workflow_call` fails exactly like the bug it fixes.

The deploy job's own report closes the second half : that it deploys the RIGHT commit:

    ref input : ''
    deploying : 7880a47fdf3456752efe3bcbefde520441961d49
    period_end: 2026-07-31

`ref input` is empty because nothing was committed on a forced redeploy, `deploy.yml` fell back
to `github.sha` as designed, and the published period is current. Both branches of
`ref: inputs.ref || github.sha` are now exercised : the commit SHA path will run on the next
month with real data.

Three runs, three different things learned:

| run | what it proved |
|---|---|
| 33974615713 | `notify` opens ONE labelled issue (#90), and `deploy` refuses to run on a failed build |
| 33985964118 | the pipeline runs end to end on the runner; the no-change path publishes nothing |
| **33986134801** | **the `workflow_call` wiring, the `ref` fallback, and the published period** |

CI itself is green again on `d7fa515`, and its run is named `CI` rather than its own file path,
which is the other half of the workflow-parse fix.


---

## Phases 4 and 5 : LANDED 2026-09-05, commit `477acd1`, pushed to `main`

Paint byte, typed-array store, real bboxes, and the whole statistics layer, in one
commit. They cannot be separated: the paint byte is
`(reliability_tier << 4) | (class_index + 1)` and both fields come from Phase 5
modules, so splitting them ships a file whose every byte is undefined. The wire
format change is one commit for the same reason : pipeline, worker, `types.ts` and
the frontend all read the same positional contract.

### Measured, `bench/results/phase5-after.json`, 3 runs, slow4g / 4x CPU / 1440x900

| | phase3 baseline | phase5-after | |
|---|---|---|---|
| **bytes before first colour** | **2,570,348 B** | **27,780 B** | **92.5x** |
| metric switch | 1,848 ms | 647 ms | 2.9x |
| LCP | 7,240 ms | 6,212 ms | -14.2% |
| TBT | 3,914 ms | 2,695 ms | -31.1% |
| long task count | 26 | 18 | -30.8% |
| transfer | 5.01 MB | 5.17 MB | +3.1% WORSE |
| requests | 41 | 45 | +9.8% WORSE |
| JS heap | 56.0 MB | 63.7 MB | +13.8% WORSE |

The three regressions are structural and expected: the snapshot went 38 -> 50
columns, and the manifest and paint table are two more requests. None is on the
path to first colour. `class:assign` (48 ms) and `class:breaks` (94 ms) disappear
entirely : the pipeline does that work now : and `store:construct` is 5 ms.

`GATES_FIRST_COLOR` in `bench/run.mjs` changed with the architecture, which is the
metric working rather than cheating: the snapshot no longer gates paint, so
counting it would report 2.5 MB and claim the phase changed nothing.
`gatingBytesLegacy` still reports the old definition alongside.

### The five numbers that moved, and why each mattered

**K = 0.5598, not 0.5395.** Refitted on the migrated `173 x 33,952` panel. The
method reproduced on a completely different file : same plateau shape, same lag-1
attenuation (`0.5598 * 0.43 = 0.241` predicted vs `0.2369` measured) : which is
better evidence for the estimator than the original fit was.

**The rankable gate is `rse < 10%` = n >= 32, not `n >= 30`.** This is the one to
remember. `n >= 30` was never a chosen threshold; it was `0.5395/sqrt(30) = 9.85%`
rounded to a nice integer. At the new K, n = 30 gives 10.22% and is *not* rankable.
Hardcoding 30 would have quietly made the "one threshold, explained once" property
false : the map would gate on one number while the methodology page explained a
different one. `noise.py` derives it from the fitted K and publishes
`rankable_n_implied`. Rankable population: **9,456 of 25,603 reporting ZIPs**,
superseding both the dead feed's 8,544/20,010 and the 9,781 the paint-table
experiment used.

**The selection effect is four times worse than the spec estimated.** Rankable
ZIPs have a median price of $394,884 against $275,953 for excluded ones, and
**24.8%** of thin ZIPs land in the bottom colour class against **5.5%** of reliable
ones : the spec said 11.3% vs 4.2%. Same direction, much larger. `classify.py`
publishes all four numbers so the legend copy cannot drift from them.

**Redfin publishes a +30,993,016% year-over-year change.** ZIP 12207 (Albany, NY)
recorded a $1 median sale price in 2025-07 : one $1 transaction. The published YoY
is arithmetically correct, useless, and too large for the int32 the wire format
uses. `changes.py` nulls a ratio change whose base falls below that metric's own
declared range floor: there is no honest value to clamp to, because we do not know
what that ZIP's prices did, only that its year-ago sample was one $1 sale.

**The YoY reconciliation contract needs a propagated tolerance, not a flat one.**
We recompute from *published* levels, which are rounded; Redfin computed from
unrounded ones. The base's quantisation propagates as
`(|yoy| + 100) * quant / base`, so half a cent on a $1.01/sqft base is 41
percentage points on an 8,400% change. With that: `median_sale_price` 0 of 23,738
exceed, `median_list_price` 1 of 25,625, `median_list_ppsf` 42 of 25,570,
`median_ppsf` 62 of 23,673. The survivors are ZIPs whose base Redfin has since
**restated** (31905's published YoY implies a 2025-06 level of 491,058.7 against
the 492,250.0 now in the file), which no tolerance on our side can reconcile. So
the contract is a SHARE, gated at 1% against a worst measured 0.262% : sharp
against the failure it exists to catch, since a lag or units error moves every ZIP.

### The LISA gate did what it was designed to do

This is the result worth keeping. `lisa_median_n_by_class` ungated:
`HH 38 / ns 22 / LL 5 / LH 6 / HL 2`. The spatial-outlier classes were a low-sample
detector wearing a spatial-statistics costume : sampling noise pushes a thin ZIP
away from its neighbourhood mean, which is the definition of an HL/LH outlier.

Gated to the 9,456 rankable ZIPs: **`ns 87 / HH 74 / LL 68 / LH 77 / HL 86`**. The
classes are no longer separable by sample size. The 27 HL and 20 LH survivors are
real. Moran's I on the gated set is `0.7699 / 0.7343 / 0.6862 / 0.6363` at
k = 4/8/16/32 : uniformly *higher* than ungated, because the ungated graph is
diluted by ZIPs whose value is mostly noise.

### The forecast's interval story held up

83 origins, quarterly, expanding window, 41 calibrate / 42 evaluate. Nominal 80%:

| method | h=1 | h=3 | h=6 | h=12 |
|---|---|---|---|---|
| random walk `sigma*sqrt(h)` | 81.3 | 44.0 | 30.2 | 24.7 |
| AR(1) own closed form | 89.4 | 78.2 | 75.8 | 78.6 |
| **empirical quantiles (shipped)** | **82.8** | **80.7** | **82.0** | **87.9** |

MASE 0.395 / 0.592 / 0.697 / 0.680. Most of the gap is using a random-walk variance
for a model that is not a random walk; empirical calibration closes the rest, and
that remainder is non-normality. 83 origins are worth about **20 independent** ones
at a quarterly stride with h=12, and that is the number published.

### Four bugs found by running the app, not by tests

All 85 vitest and 37 pytest passed throughout. These came from opening a browser.

1. **The painter's write-skip cache keyed on the class index alone.** Reliability
   used to be metric-invariant on the client too, so `k` was the only thing that
   could change between epochs. It is not any more: `ACTIVE_LISTINGS` is exempt
   from the reliability fade and expresses that by reporting every ZIP as tier 3.
   A ZIP whose class happened to match under both metrics was skipped, kept the
   previous metric's tier, and stayed faded on a map that must not fade anything.
   Now keyed on both, with a regression test.
2. **The map never initialised when its container measured 0x0 at mount.**
   `tryInit` gives up at zero size and the ResizeObserver only ever resized a map
   that already existed, so it never retried. Symptom: permanently blank map, no
   canvas, no style request, no failed fetch, no error anywhere : and intermittent,
   because it came down to layout timing. Pre-existing; the new load order changed
   when the container settles and made it reproducible.
3. **`loadedZips()` threw when called before the `zips` source existed.** It runs
   from the map's own `load` handler, which fires when the STYLE is ready; the
   source is added later.
4. **`<link rel="preload" as="fetch">` needs `crossorigin` even same-origin.**
   Without it the preload and the fetch land in different cache entries and the
   file downloads twice : measured 27,780 -> 55,560 B before first colour. The
   obvious repair makes it worse: `crossorigin` means credentials mode
   *same-origin*, not *omit*, so adding `credentials: 'omit'` to the fetch breaks
   the match in the other direction. The paint preload link was then dropped
   entirely, because its filename is metric-dependent and static HTML cannot read
   `?metric=`.

### Judgement calls the spec did not make

- **Section 6.6 assigns no classing scheme to three painted metrics.**
  `active_listings`, `median_dom` and `months_of_supply` appear in none of its four
  families. All three are right-skewed positives with no anchor value the way 100%
  is for a share, and rank is what a reader compares, so they joined the quantile
  family.
- **"Equal interval anchored at 100%" is a 100-pinned grid whose width comes from
  p1..p99**, not equal intervals over a literal [0, 100] domain. The literal
  reading collapses `sold_above_list` into two colours : the exact failure section
  6.6 rejects when it argues against unanchored log classing.
- **The fade carve-out lives in feature-state, not in a second paint expression.**
  Swapping expressions on a metric change calls `setPaintProperty` on a value
  MapLibre has seen as data-driven, which marks the source `reload` and re-parses
  every tile: the 3375 ms regression Phase 3 removed.

### Closed in the same pass

Section 12 items **5** (median vertex spacing **292.9 m** over 5,624,668 segments :
do NOT take the TIGER branch; the ~150 m rule was a proxy for "too coarse to draw"
and at z10 one CSS pixel is ~117 m, so the median segment is ~2.5 px), **7**
(per-metric K: `median_dom` 1.4576, `avg_sale_to_list_ratio` 0.0749), **11** (gated
LISA) and **12** (the 398-ZIP classing gap : it was two populations, not a lost ZIP).

`pytest` 8.4.2 -> **9.1.1**, which closes Dependabot alert 46: pytest through 9.0.2
puts temp directories at the predictable `/tmp/pytest-of-{user}` (CVE-2025-71176)
and the pinned 8.4.2 was inside the vulnerable range. The spec's `9.0.3` was the
patch, not an arbitrary newer number. 9.x is a major bump, so it was verified
rather than assumed: all 37 tests pass.

---

## 2026-09-06 : Phases 6 and 7

Docker Desktop was started by the user, which unblocked the only hard blocker.

### Phase 6 : geometry

`Dockerfile.tippecanoe` (felt/tippecanoe 2.78.0, built from source, committed so the
*compiler* is pinned too), `scripts/geometry/build_geometry.sh`,
`scripts/geometry/verify_coverage.mjs`, `geometry.lock.json`, `.github/workflows/geometry.yml`.
`scripts/geometry/build_sidecar.sh` is deleted : `build_geometry.sh` is a strict superset and
two copies of the same mapshaper invocation is a divergence waiting to happen.

**The coverage loss is now measured by this repo, not inherited.** `verify_coverage.mjs`
decodes the finished archive and counts distinct `ZCTA5CE20` per zoom. Against the *old*
tileset: **1,952 missing at z3 (5.8%), 841 at z4** : the default view : and only z12 complete.
The old archive's own metadata says why: it was built `--drop-densest-as-needed` with
`--no-tiny-polygon-reduction-at-maximum-zoom` (note: *at maximum zoom*, not the full flag), so
`dropped_by_rate` is 99 at z3 / 94 at z4 and `tiny_polygons` 5,225 / 2,354. Bug 2, recorded by
the tool that caused it. The rebuilt archive has **no `strategies` block at all**.

After: **z3-z10 carry all 33,780**, as polygon or dot. A1 and A4 pass exactly : 33,791 source,
33,780 kept, 11 territory features dropped, matching the lock file.

Three places the spec was wrong, all resolved by measuring:

- **A7 cannot be "100% polygons at every zoom".** At z2 one pixel is ~39 km at 40°N, so a
  smaller ZIP cannot survive quantisation however it is tiled. §5.6's dot layer is the spec's
  own answer, so A7 now asserts *represented* : polygon **or** dot : and gates from z3, the
  main map's `minZoom`. z2 exists only for the AK/HI export insets and is 75 short; all 75 are
  lower-48 (IL, MI, OH, NY) and appear in no z2 inset. Reported, not gated.
- **A6's 500 KB raw cap was written when the tileset still dropped features to stay small.**
  Carrying every ZCTA at low zoom is the point of the rebuild. Measured worst tile is
  **806,400 B raw at z2** (743,661 B stored across all three z2 tiles). Cap moved to 1,000,000 B
  : still a tripwire, ~24% headroom. The old tileset also breached 500 KB (564,080 B at z3), so
  the cap was never met by anything.
- **The archive is 46,948,252 B, not the estimated ~20 MB.** 2.0x, not 4.6x. The estimate
  assumed tippecanoe would keep dropping features.

**The honest performance result, which is not the one the spec predicted.** §3.7 claims page
weight falls to ~2.9 MB after Phase 6. Measured at the pinned view, tile transfer went
**1,052,980 -> 1,426,268 B (+35%)** and total transfer 5.42 -> 5.79 MB. Correctness cost bytes:
z4 now ships all 33,712 ZCTAs instead of dropping 841 and merging tiny ones into squares, and
the size cut came from dropping z11/z12 : zooms this view never requests. TBT 2695 -> 2997 ms
for the same reason. **Do not repeat the 1.9x page-weight claim.** The defensible claims are
the deploy footprint (92.6 -> 46.9 MB) and the coverage fix.

§12 #16 closed: the z2 tiles cost **743,661 B stored**, against the estimated 0.2-0.3 MB.
Phase 3's invariant still holds on the new tileset : `map:sourceReload` 0, no tile refetch
through a metric switch.

**A JavaScript bug worth remembering, because it looked like corrupt data.** The MVT parser
skipped length-delimited fields with `r.pos += r.varint()`. JS reads the left-hand `r.pos`
*before* evaluating the right-hand call, so the length prefix's own bytes were counted twice
and the reader landed short, then read a tag byte out of the middle of a field and threw
"unsupported wire type 7". It presented as a malformed archive.

### Phase 7 : history and sparkline

`pipeline/history.py` (stage S8), `src/lib/history.ts`, `src/components/dashboard/Sparkline.tsx`,
wired lazily into `Sidebar.tsx`. `forecast.py` now keeps `f_h1`/`f_h3`/`f_h6` : `model["f"]` was
always a 4 x Z array and `run()` discarded three rows.

**The break marker has no valid target, and that is a measured result, not a shortcut.** The
user asked for the mid-2026 discontinuity in `sold_above_list` and `median_list_price` to be
marked. Measured on the panel: the cross-sectional median of `sold_above_list` runs
**15.01 -> 16.67** across the 2026-05/06 boundary against **16.45 -> 17.33** for the same months
a year earlier, and `median_list_price` is **flat at 339,900** straight through. Redfin restated
the whole history under the new definitions rather than switching over going forward, so the
series we hold are internally continuous. Drawing an axis break inside them would invent a
discontinuity. What is true is that they no longer match what this site published before the
migration (+6.70 pp, -$8,200), so they ship as per-series *restatement notes*. The chart draws a
break line exactly when `notes[series].at` is non-null; it is null for both today. §12 #23
closes as "no splice, no break : restated upstream".

**§4.4's sizing was low by ~8x and the shape had to change.** The panel is dense: only 11.9% of
Redfin cells are null and the median series has no leading or trailing padding to trim.

- ZIP3 buckets are 37 ZIPs x 665 cells = **~124 KB raw / ~43 KB gz**, against the estimated
  45 KB / 11 KB. That misses Phase 7's own "< 200 ms on slow-4G" by an order of magnitude.
  **Bucket depth is 4**: 6,085 buckets, median **19,087 B raw / 6,382 B gz**. ZIP4 neighbours
  are a tight local cluster where ZIP3 is a whole region, so the prefetch is worth more.
- The axes, q table and notes are identical in every bucket. Inlined they were ~8.5 KB per file
  = ~52 MB of pure repetition, a third of the payload. They ship once in
  **`history/index.json` (50,303 B raw / 16,198 B gz)**. First click 22.6 KB gz, every click
  after 6.4 KB.
- **Series are §4.4's three** (`msp`, `hs`, `zhvi`). `abv` and `mlp` were added and then removed
  once the measurement above showed there was no break to draw : the only reason they were there.

`dist` is **198 MB** (history 121, tileset 45, snapshot 11). Under the 300 MiB guard.
`prune-dist.mjs` gained `data/temp-geo`: the geometry build unpacks a 162 MB Census shapefile
under `public/`, which Vite publishes wholesale : the first build after a geometry run was
**360 MB** and would have failed the deploy guard.

Verified in a real browser at the pinned view: series switching, the confidence slider moving
the band across all six levels, the band and slider appearing only for ZHVI (the only forecast
series), and : with `fetch` patched to reject every `/history/` request : the sidebar still
rendering all 15 metric cards with no error boundary. 122 tests pass (85 vitest, 37 pytest).

### Corrections to `todos.md` that were already stale

- **The gh-pages cleanup commit is obsolete and must not be pushed.** `deploy.yml` uses
  `peaceiris/actions-gh-pages@v4` with `force_orphan: true`, which replaces the branch with one
  commit per deploy. gh-pages is **1 commit, 119.88 MiB, no `pr-preview/`**. The prepared
  commit `a2e8476` is 7 commits and a **133.45 MiB** tree from 2026-08-29 : bigger and older.
  Pushing it would revert the live site and regrow the branch.
- The `data-2026-07` release exists with all seven snapshots plus the ZHVI vintage;
  `.gitattributes` is empty and `public/data/archive/**` is untracked. Phase 0.2 is finished
  and both P0 items are closed.
- The export-inset half of Phase 6 landed in Phase 4 already : `ALASKA_DEFAULT_BOUNDS` is
  `[[-168.0, 54.5], [-130.0, 70.0]]` and the "we don't want to rebuild the tileset" comment is
  gone. The spec's Phase 6 section is stale on this.

AGENT_LOG.md renamed to CHANGES.md
all temp source file (redfin, zillow, zip cb) moved to temp-data/
### 2026-09-06, later : the full pipeline run that closes Phase 7's placeholder

Both source CSVs were on disk the whole time; the earlier search only looked in `temp-data/`
and the Redfin file there is the **dead pre-migration feed**
(`zip_code_market_tracker.tsv000.gz`). The live one was in `temp-redfin/`, since moved to
`temp-data/redfin/`.

```
py -3.14 -m pipeline \
  --redfin-csv temp-data/redfin/redfin_data_center-housing_market-monthly-all_zips.csv \
  --zhvi-csv   temp-data/Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv \
  --skip-probe
```

Exit 0, all stages S0-S8. S8: **6,085 buckets, 33,458 ZIPs, 173 periods x 319 ZHVI months,
107.0 MB, median bucket 19,087 B.** The forecast paths are now real : **0 of 26,261 ZIPs have
all four horizons identical**, against 100% before (30303 declines 205,213 -> 196,930 across
h1..h12; 30305 and 30306 rise). §12 #4's history-bucket **[E]** is now **[M]**.

**The run is a clean determinism check.** Against the snapshot published 2026-09-05 from the
same inputs: **0 of 50 columns differ**, same ZIP list, same `d` arrays. Only `built_utc`,
`generated_utc` and the new `manifest.history` block moved.

**Pre-existing bug found by that comparison, NOT introduced here and NOT fixed here.**
`serialize.count_changes()` reported **28,919 changed data points against bit-identical
output**. It compares full-precision in-memory `records[z][k]` against `live[z][k]` decoded
from the snapshot, which was quantised on the way out : 0.13995 encodes to 1400 at scale 1e4
and decodes to 0.14, so the `!=` fires on quantisation, not on change. Consequences:
`update_data.yml`'s "Check for changes to commit" gate (`data_points_changed > 0`) can never
say no, and `built_utc` churns every run even when nothing moved. The fix is to compare
*encoded* integers, the way `_assert_value_round_trip` already deliberately does : it has a
comment explaining exactly why decoded comparison is the weaker test. Left alone because it is
outside Phases 6-7 and touches the publish gate.

`dist` re-measured after the real run: **198 MB**.

**DECIDED 2026-09-06 (user): the tileset stays committed in git**, rather than moving to a
`geometry-vN` release per §5.9. `deploy.yml` therefore needs no geometry download step and
cannot deploy a blank map through a silent fetch failure. Accepted cost: every geometry
rebuild adds a permanent ~47 MB blob to history. `geometry.yml` still publishes a release when
given a tag, so the §5.9 path stays available without rewriting anything.

---

## 2026-09-06, later still : the change report, the publish gate, and the paint hole

Closes the "Pre-existing bug found by that comparison" note above, and finds three more
things behind it. Verified by a full offline run against the same two local source files:
**33,771 ZIPs, 0 moved, 0 cells changed** where the old code reported 28,919.

### The 28,919 was a constant, and the earlier diagnosis named the wrong cause

The note above blamed quantisation : full-precision `records[z][k]` against a `live[z][k]`
that was decoded from a rounded int. That hazard is real but it was **not** what was firing.
`assemble()` already runs `units.coerce`, which rounds every metric to the decimals the wire
scale carries, so those cells compared equal.

The actual cause: `count_changes` iterated `SOURCE_KEYS`, which contains **`period_end`** : a
key with no wire column. `live[z].get("period_end")` was therefore `None` for every ZIP on
every run, so every Redfin-reporting ZIP read as changed by exactly one point, forever.

    28,919  =  coverage.both 25,604  +  coverage.redfin_only 3,315

and the tell was in the published file the whole time: `zip_codes_changed` and
`data_points_changed` were **equal**, which can only happen if exactly one field differs per
ZIP. A real month cannot produce that.

### What replaced it

`serialize.count_changes` and `load_live` are gone. In their place:

| | what it answers |
|---|---|
| `read_live` | the live snapshot, parsed, nothing decoded : read once per run |
| `decode_live` | native-scale values for the **diff gate**, which asks "did this move 25%" |
| `diff` | wire-int comparison for the **change report**, which asks "did this move at all" |
| `encode_columns` | the one encoder, shared by `write_snapshot` and `diff` |
| `payload_digest` / `release_digest` | the publish decision |

Both sides of `diff` now go through `encode_columns`, so quantisation cannot masquerade as
movement and a key with no column cannot be compared at all. It reports `added` / `removed` /
`changed` separately, plus a **`by_column` map sorted descending** : which is the diagnostic
that was missing. One column moving for every ZIP while nothing else moves is a lost scale or
a renamed column, and it now says so instead of printing one large number.

Three statuses replace one integer: `compared`, `no_baseline`, `format_change`. The old
version returned `(0, 0)` for a missing baseline, and `update_data.yml` gated **both** the
commit and the deploy on that number being positive : so an unreadable live snapshot would
have silently skipped publication. That direction is now impossible.

### The publish gate is a digest, not a count

`manifest.content_digest` is a sha256 over the snapshot's content columns (`f`, `z`, `d`,
`dicts`, `scales`, `breaks`, `classing`, the period fields) **plus every paint table's own
hash**, with timestamps excluded. Rebuilding over unchanged input reproduces it exactly, so
the answer no longer depends on what a developer last left lying in `public/data/`.

That separates two questions the old count conflated, and the verification run demonstrates
both at once: **0 cells moved** (the data is identical) and **content CHANGED** (the
`zhvi_yoy` paint table and its breaks are not). A single count could not express that.

A missing or unreadable live digest means CHANGED. A redundant deploy is cheap; a skipped one
looks exactly like the deploy bug this repo already spent a phase fixing.

### An ordering trap, found by running the thing

The first draft called `diff` at S3, next to the gate. Seven wire columns : `rel`, `msp_rse`,
`dom_rse`, `f_h12`, `f_sigma`, `f_tier`, `lisa` : are written by S5/S5b/S5c, which is *after*
the gate, so the diff compared this build's empty statistics against the live snapshot's real
ones and called every ZIP changed. The same shape of false positive as the bug it replaces, in
a new place. `diff` now refuses a build whose records all carry a null `rel`, with a test.

### `build/paint/` was never published : the worst of the four

`update_data.yml` copied `zip-data.json`, `last_updated.json`, `manifest.json` and
`orphans.json` into `public/data/`, and staged those four. It never touched `build/paint/`,
and `public/data/paint` was not in the `git add` list.

Paint filenames carry a content hash, so a data change renames all nine. The workflow was
therefore committing a manifest naming files that were not in the repo. `vite.config.ts`
inlines `manifest.assets.paint` into `index.html` at build time precisely so the 24 KB paint
fetch starts in the same tick as the manifest fetch : so this is not a 404 on a background
asset, it is a 404 on the critical path, and the map renders grey.

It has not fired yet only because the count above could never say "unchanged" while the paint
hashes happened to still match a hand-copied local build.

Fixed three ways: the publish step replaces `public/data/paint` wholesale (so last month's
hashed files disappear rather than accumulating), a new step runs `sha256sum -c` over every
`manifest.assets.paint` entry **before** the commit, and the commit stages
`git add -A public/data/paint` so deletions are staged too. Accepted cost: ~900 KB of new
blobs per release, ~11 MB/year, against a 131 MiB repo. The alternative : paint on the data
release, fetched at deploy time : reintroduces the silent-fetch-failure mode already rejected
for the tileset.

The `sha256sum -c` that `vite.config.ts`'s comment claims verifies the deploy now exists. It
did not when that comment was written.

### An unchanged upstream made the workflow go red

S0 exits 0 without downloading when the fingerprint matches the live manifest, and its module
docstring says in as many words that this "is not a failure and must not be reported as one".
But it writes no `build/manifest.json`, and the very next step ran
`jq -r '.validation.period_age_days.redfin' build/manifest.json`. Every step after the
pipeline failed on a missing file.

A `Did upstream change?` step now reads `build/s0_probe_report.json` and every build-dependent
step is guarded on it. A `force_rebuild` dispatch input was added too, wired to the `--force`
flag that already existed and that nothing called: after a PIPELINE change, S0 short-circuits
and the fix would otherwise not reach the site until Redfin happens to publish.

### The diverging colour scale was asymmetric

`_diverging_breaks` computed `step = bound / (EDGES / 2 + 0.5)` = `bound / 3.5`. For six edges
symmetric about zero with the outer two landing on ±bound, the five gaps between them make it
`2 * bound / (EDGES - 1)` = `bound / 2.5`.

Shipped edges were `-20 -14.29 -8.57 -2.86 +2.86 +8.57`. Six edges, strictly increasing, and
they passed every assertion in `compute()` : which is why this survived. But the top class
meant "≥ +8.57%" on a scale whose stated design is a p95-derived ±20, and the saturation was
lopsided by 74x:

| | old (`/3.5`) | fixed (`/2.5`) |
|---|---|---|
| edges | -20 · -14.29 · -8.57 · -2.86 · +2.86 · +8.57 | -20 · -12 · -4 · +4 · +12 · +20 |
| class counts | 58 · 102 · 324 · 1971 · 11245 · 10262 · 2298 | 58 · 183 · 1402 · 14951 · 8982 · 653 · 31 |
| clamped low / high | 58 / **2,298** | 58 / **31** |

The verification run confirms the blast radius is exactly one artifact: **eight of the nine
paint hashes are byte-identical** across the fix, and only `zhvi_yoy` moved
(`5fcd2c11` to `f6970376`).

**This changes what the map shows and is not published yet.** `public/data/` still carries the
old scale. It reaches the site on the next data run, or immediately via a `force_rebuild`
dispatch.

### Also in this pass

- `decode_live`'s row-major compatibility branch is deleted : a v3 snapshot has been published,
  which is the condition its own comment named. It refuses a non-v3 payload instead, so the
  gate sees no baseline rather than a scrambled one.
- `forecast.backtest` refitted the whole `[T x Z]` panel inside the horizon loop for a value
  that does not depend on the horizon: four identical full-panel fits per run, now one.
- `forecast.run`'s `index` parameter was never passed and is gone.
- `_build_dicts` took a `zips` argument it never read.

## 2026-09-06, evening : the six "reviewed but not actioned" items, cleared

None of these was a shipped defect. They were the judgement calls left over from the
2026-09-06 read of every Python file, and each is now decided rather than deferred.
Every one was verified against the real 4.93M-row panel in `build/`, not a fixture.

### One dense reshape, not four

`noise._pivot`, `forecast.run`, `zhvi.pooled_yoy` and `history._dense` each turned the long
parquet panel into a dense matrix, and three of them did it by building a Python dict over
every key and walking it with `np.fromiter`. They now all call `panel.dense`, which does the
lookup with `pc.index_in` inside Arrow.

**MEASURED**, `median_sale_price` over 4,930,000 rows: **1.68 s → 0.30 s**, matrices identical
under `array_equal(equal_nan=True)`. Verified identical for `median_sale_price`, `homes_sold`,
the ZHVI pivot (319 × 26,269), `history._dense` in its transposed [Z × T] orientation, and
`pooled_yoy`, which returns the same 6,137,683 cells the diverging bound was derived from.

`panel.dense` raises if the axes do not cover the table. That is the bug the reshape invites:
`pc.index_in` returns null for a key outside the value set, and `astype(int64)` turns null into
an arbitrary index rather than an error, so a filtered axis list would silently scatter values
across the matrix. `history._dense` had carried that hazard unguarded.

Re-indexing per value column rather than hoisting it costs ~0.1 s a column, measured. That buys
one reshape in the codebase instead of two shapes of the same thing.

### `changes._period_map` read the whole panel three times

Each call wanted ~29k of 4,930,000 rows and read every row group to get them. The filter now
goes through the dataset API, so it reaches the row-group statistics : and it prunes well,
because `redfin.ingest` *enforces* that PERIOD END descends, which makes each period sit in one
or two of the 159 row groups.

**MEASURED: 0.40 s → 0.09 s per call**, output byte-identical. Three calls a run.

### ZHVI was parsed twice and then walked with `iterrows`

`write_panel` (S2) and `process` (S3) each called `read_csv` on the same 123 MB. There is now a
`zhvi.read` that parses once and returns the frame plus its date columns; `__main__` calls it in
S2, drops the raw bytes, and hands the frame to S3. `process` is vectorised : the `iterrows`
loop over ~26k rows is gone.

Equivalence was checked against the old row-at-a-time implementation on 4,000 synthetic ZIPs
covering every branch it had: null current value (ZIP dropped), null prev, null year-ago, zero
base on either, and a rounding tie on the level. **0 mismatches.** Two tests were added for the
zero/missing base and the long-format panel, since `write_panel` had none and its signature
changed.

### `calibrate_diff_gate.from_panel` built 4.9M dicts

It materialised one three-key dict per (period, ZIP) cell plus three `to_pylist()` copies :
roughly 3 GB and several minutes. It now uses `panel.dense`, one 47 MB array per metric.
`from_zhvi` had the same defect in the same file (`list(csv.DictReader(f))` over the 123 MB
wide file) and now parses through `zhvi.read`, so the script and the pipeline agree on what a
date column is and how a ZIP is spelled.

**The proof is that the baseline did not move**: re-running the script writes
`tests/baselines/diff_gate.json` byte-for-byte identical to the committed one, in **3.5 s**.

### `forecast.fit` warned on every run

`RuntimeWarning: Mean of empty slice` and `Degrees of freedom <= 0`, from an all-NaN column :
a ZIP with no ZHVI history in the window. `np.errstate` never suppressed them, because it
governs floating-point error states and these are Python warnings numpy raises itself
(confirmed directly: both messages escape an `errstate(invalid="ignore")` block). Now filtered
by message inside `warnings.catch_warnings`, so an unrelated `RuntimeWarning` still reaches the
log. Verified: zero warnings, the all-NaN column still forecasts NaN, real columns unchanged.

### `DIVERGING_BOUND_PCT` is deleted

Exported from `choropleth.generated.ts`, re-exported from `choropleth.ts`, read by nothing. It
duplicated `classify.DIVERGING_BOUND` on the frontend side : a second authority sitting there
waiting to be used, which is what `class-source.ts` exists to prevent. Removed from the
generator and the ramp re-derived; the diff is those three lines and nothing else.

### Measured while here: the forecast tier ladder has two empty rungs

On the shipped ZHVI panel (26,269 ZIPs, 319 months):

| tier | rule | ZIPs |
|---|---|---|
| 0 | < 12 obs, no forecast | **0** |
| 1 | 12-23, metro growth path | **0** |
| 2 | 24-59, short | 1,250 |
| 3 | >= 60, full fit | 25,019 |

The shortest ZHVI history is **31 months**, seven clear of tier 2's floor. So todos.md was
right that tier 1 is dead code, and tier 0 is dead with it. Left in place : deleting a rung is
a decision about what happens when Zillow adds a new ZIP, not a cleanup.

---

## 2026-09-06 : UI/UX pass. Contrast, the sidebar, the map, and one live bug found by arithmetic

Plan and pre-work measurements: `docs/UIUX-PLAN.md`. Developer reference for everything
below: `docs/METHODOLOGY.md`.

### The fade was a lightness channel on a lightness ramp

Reliability drove `fill-opacity` : tier 0 at 0.38, the rest at 0.8. On this release tier 0 is
**24,315 of 33,771 ZIPs (72%) and 78.5% of the drawn land area**, so the ramp was being read
through it almost everywhere.

The ramp runs light to dark, so lightness IS the value channel; compositing over a near-white
basemap also moves lightness. The two are one perceptual channel used twice. Measured by
compositing each ramp colour over Positron's `#FAFAF8` and converting to CIELAB, with the ramp
averaging 14.0 L* per class step : error on the darkest class, in class-step units:

| alpha | 0.38 | 0.62 | 0.75 | 0.85 | 0.92 | 0.95 |
|---|---:|---:|---:|---:|---:|---:|
| class steps | **3.90** | 2.43 | 1.59 | 0.94 | 0.49 | 0.30 |

At the shipped 0.38 an expensive rural ZIP rendered as a colour the eye reads as nearly four
classes cheaper. Holding it under half a step needs every alpha >= 0.92, which leaves
0.92-1.00 of range: too little to read as a signal, exactly enough to be misread as a value.
**No alpha band is both visible as uncertainty and not confusable with value.**

The bias was systematic, not random. Reliability tracks sales volume tracks urban density, and
`classing.median_sale_price.selection_effect` already measured faded ZIPs as genuinely cheaper
(median $275,953 against $394,885). Both errors pointed the same way.

**`FULL_OPACITY = 1`, flat.** Reliability moved to the popup, the detail panel and the legend.
A texture overlay gated to zoom >= 6 is the intended fill-side channel : texture is orthogonal
to lightness : and is **deferred by the user, not cancelled**.

**CORRECTION TO AN EARLIER RECOMMENDATION IN THIS SESSION.** A graded step (0.62 / 0.78 / 0.90
/ 0.97) was proposed first, before the artefact was measured. 0.62 is 2.43 class steps of
error. The proposal was wrong and the measurement is why.

### Break populations: the gate is for sampling error, so it applies only where there is any

Class boundaries were cut over the rankable set (`rel >= 1`) for every metric. Rankability is a
cut on `K / sqrt(n_sales)`, so for a **count** that means choosing the boundaries for "how many
sold here" by looking only at where a lot sold. Counts have no sampling error to gate on.

`classify.COUNT_METRICS` now exempts `homes_sold`, `active_listings`, `pending_sales`,
`new_listings`, `inventory`. Simulated against the shipped snapshot, share in the lowest of
seven classes:

| metric | gated (old) | ungated (new) |
|---|---:|---:|
| homes_sold | 68% | 12% |
| active_listings | 70% | 13% |
| pending_sales | 69% | 11% |
| new_listings | 69% | 10% |
| inventory | 66% | 10% |

`months_of_supply` and `sold_above_list` stay gated: one is inventory over the sales rate, the
other is a share OF the sales. **Code landed, NOT published : needs a data run.**

### Live bug found while computing ZCTA areas: every bounding box was 10,000x too large

`geom.offsets` pre-multiplied by 1e4 and `serialize.COLUMNS` applied its declared 1e4 on top,
so the wire carried degrees x 1e8 under a header saying x 1e4. `ZipTable.boundsOf` honoured the
header and divided once. Every ZIP claimed a box roughly 1,500 degrees wide.

Confirmed by decoding at 1e8 and recovering exactly **8.3966 degrees** as the widest longitude
span : the figure `geom.py`'s own docstring cites for Anchorage 99503 as the reason the column
is int32.

Consequence: a box that size intersects every viewport, so `visibleZipRows` accepted every
loaded ZIP and **auto-scale silently scaled to loaded tiles rather than to the view**. Nothing
caught it because that is what auto-scale looks like when it works. The sidecar exists to fix
the opposite bug : a 0.01-degree box around each centroid : and the correction overshot by
four orders of magnitude.

Fixed in the pipeline (`offsets` returns degrees; the scale belongs to `COLUMNS` alone), with
a check on **both** sides against `MAX_SPAN_DEG = 10`: `geom.assert_bbox_scale` refuses to
build, `ZipTable.checkBounds` logs and makes `boundsOf` answer null so auto-scale degrades to
the national scale rather than to a wrong viewport. The checked-in golden fixture carried the
double-scaled values and was rescaled; the checks caught it there too, independently of the
published data.

**Reaches the site only on a republish.** Until then the client-side check fires : verified in
the browser, naming ZIP 99503 at 83,966 degrees.

### Cluster overlay reframed around the 47 outliers

Measured area share: ns 80.11%, LL 13.10%, HH 5.93%, LH 0.60%, HL 0.26%. Global Moran's I at
k=8 is 0.7343, so HH and LL : 2,552 of the 2,599 significant ZIPs : restate the choropleth
underneath. HH polygons are median 40 km2 against LL's 153 km2, so an overlay painting both laid
down 2.2x as much blue as red; the reported symptom was "only blue clusters, nothing else",
which is what the geometry predicts.

The overlay is now LH and HL only : 47 ZIPs : as circle markers on a client-built GeoJSON
source, choropleth intact underneath, with a plain-English key in the legend that appears when
the overlay is on. Verified in a production build: 47 features, 20 LH + 27 HL, matching the
manifest. `map:sourceReload` still 0.

### Duplicate ZIP labels: label points, not polygons

`zips-labels` read `symbol-placement: "point"` off the POLYGON source. A polygon crossing a
vector-tile boundary is clipped into one piece per tile and gets a symbol on each; multi-part
ZCTAs get one per part. `text-allow-overlap: false` could not help : the copies sit at
genuinely different screen positions, so collision detection had nothing to suppress.

Now a client-built GeoJSON point source, one feature per ZIP, rebuilt on `moveend` above z9.5
from ZIPs whose **anchor** is in view. The anchor is the snapshot's `lat`/`lng`, which
`geom.py` sets from the mapshaper `-points inner` point, guaranteed inside the polygon.
Filtering on the anchor rather than the bbox keeps this independent of the bbox columns.

Verified at z10 over Los Angeles: **117 labels for 117 distinct ZIPs, zero duplicates**,
against 423 polygon instances : 78 of those ZIPs are split across tiles, 90022 into 4 pieces.

No tileset rebuild needed, which matters because the tileset is committed by decision.

### Interaction cost

- `loadedZips()` ran on every `moveend` : a `querySourceFeatures` over every loaded tile,
  38,077 feature instances at z3 : and its result was discarded whenever auto-scale was off,
  which is the default. `onMapMove` now takes a **thunk**, so the cost sits at the call site
  that wants it.
- The hover popup was torn down and rebuilt via `createMetricPopupContent` + `setDOMContent`
  on every animation frame the mouse moved, even inside one ZIP. Now rebuilt only when the ZIP
  under the cursor changes; movement within one is a `setLngLat`.
- Added a hover outline on `zips-border` via a `hovered` feature-state. Not performance : the
  only hover feedback was the popup, so the surface never acknowledged the pointer.

### Benchmarks: one fixed, versioned metric set

Metrics were added to `bench/run.mjs` as they became interesting, which is why phase 0 and
phase 3 share only a handful of comparable fields. Now every key in `METRIC_KEYS` and every id
in `SCENARIO_IDS` is emitted on every run, as `null` where unavailable : a null and a zero are
different claims : `SCHEMA_VERSION` (in `scenarios.mjs`, which has no side effects on import)
bumps on any change, and `compare.mjs` **refuses** to compare across a bump. Verified: it
refuses a schema-1 against a schema-2 file and still compares two schema-1 files.

Added: TTFB, FCP, Long Animation Frames (Chrome 123+, supersedes Long Tasks by covering the
whole frame rather than the script task), Event Timing as the lab stand-in for INP, heap after
interaction as the only leak signal, and `map:sourceReload` as an asserted invariant. Plus 11
scripted interaction scenarios : pan at z4/z7/z10, zoom in and out, a 200-step hover sweep,
click to panel, a full metric cycle, search fly-to, and both legend toggles : each reporting
dropped frames, worst frame, p95 frame and LoAF blocking time.

**Not yet run.** No schema-2 baseline exists, so there is nothing to compare against yet.

### Methodology

The reader-facing page was restructured into eight numbered sections in reader order, each
opening with plain language and carrying its derivations under a "Statistical detail"
disclosure. Nothing was deleted. Tables are numbered and captioned with units. New sections:
**7 Limitations** (not a valuation, ZCTA is not a ZIP, a ZIP is not a neighbourhood, the window
is three months, coverage is not universal, prices are not quality-adjusted) and **8 Notation
and glossary**. Table of contents added.

The register was the problem, not the level: the previous text built every section to a
rhetorical turn, bolded its own verdicts mid-paragraph, used headings that argued rather than
named, and ordered material the way the pipeline runs. Target register is the BLS Handbook of
Methods / Eurostat quality reports / a journal Methods section.

`docs/METHODOLOGY.md` is new and is the **developer** reference: stage-to-manifest-key map,
every constant marked fitted / derived / chosen, the wire-format contract, break-population
rules, the opacity derivation, the invariant table, and which manifest keys the reader-facing
page depends on (removing one removes a section).

### Also

- `html, body { overflow: hidden }` in `index.css` was unconditional, so the methodology page
  rendered its full length inside a body that could not scroll. Now scoped to a body class
  `Index` adds on mount and removes on unmount.
- `TopBar` split into `TopBarShell` + the map's controls, so the methodology page gets a header
  without a metric selector and a ZIP search that drive a map on another route. A Methodology
  button was added to both. The header degrades by breakpoint rather than by the binary
  `isMobile` hook : adding the button pushed the minimum width past a 900 px viewport and the
  wordmark overlapped the search field.
- Legend: three break labels instead of six (six 5-7 character values across 256 px was ~36 px
  each at 10 px type, which is why the old markup carried a negative margin to hide the
  overlap). Per-swatch ranges on hover.
- Sidebar: fifteen `<Card>`s, one number each, became grouped rows : roughly 1,400 px of scroll
  down to about a third. A hero block leads with the metric the map is painting. The history
  chart gained a pointer readout (`Jul 2027 (forecast) - $437,000 - 80% range $391k-$489k`), a
  y-axis, year ticks and an explicit forecast divider; the confidence slider was demoted to a
  select.
- Comparison: green/red good-bad colouring dropped. `isGoodHigher = key !== 'median_dom'` is
  wrong for `months_of_supply` and meaningless for `homes_sold` : which direction is better
  depends on whether the reader is buying or selling, which the panel does not know.

---

## 2026-09-09 : /methodology was unreachable in production

`https://jasperwchen.github.io/Domapus/methodology` showed the map. The address bar read
correctly, the page did not change, and every local mode looked fine. Verified live before
touching anything: the URL served `404.html`, the bounce ran, and the router stayed on `/`.

**Cause.** The restore lived in an `App.tsx` effect and called `window.history.replaceState`.
That call fires no `popstate`, and React Router reads `window.location` once while mounting.
So the address bar was fixed and the router never learned about it. The fix is not a
different effect : it is doing the restore in static HTML, before the bundle is even fetched.
The restore is now the first thing in `<head>` of `index.html`, ahead of GTM (so the pageview
reports the real path) and ahead of the paint-boot script (which reads `location.search`).

**Why no local mode caught it.** `npm run dev` and `vite preview` both serve `index.html` for
any path, so no bounce happens and the scripts never run. `bench/serve.mjs` falls back to
`index.html` too, despite its "matching GitHub Pages" comment : that fallback is about
byte measurement, but it means the harness cannot see a routing break. The chain only ever
executed in production.

**Also changed while in there.**

- `404.html` derives the base from the requested path instead of hardcoding `/Domapus/`, with
  an optional `pr-preview/pr-N` segment, so a preview deep link bounces into that preview
  rather than into production, which serves a different build.
- The path is stored **relative to the base** (`methodology`, not `/Domapus/methodology`) and
  `index.html` re-attaches it to whatever base it was itself served under. An entry left in
  `sessionStorage` by one deployment then resolves against the shell that actually loaded
  instead of naming a route that build cannot match. The restore also refuses any stored
  value starting with `/`.
- The storage key moved from `redirectPath` to `spaPath`, so during a deploy an old shell and
  a new `404.html` (or the reverse) simply miss each other and land on the map, rather than
  half-applying two formats.
- Both scripts guard `sessionStorage`, which throws under some privacy settings. The bounce
  happens either way: the map is a worse answer than the requested page and a better one than
  the 404 body.

**Regression test.** `src/lib/__tests__/base-path.test.ts` extracts the two inline scripts from
the shipped HTML and runs them, so a rewrite of one without the other fails. Verified it goes
red on the original bug (restore removed from `index.html`) and on the absolute-path format,
not just green on the fix. It also asserts the restore stays ahead of GTM and of
`__domapusBoot` in source order.

Everything checked against a server that returns `404.html` with a 404 for unknown paths, the
way Pages does : not against `vite preview`.

**Not changed, worth knowing.** The methodology links in `TopBar` and `Legend` are plain
`<a href>`, so reaching the page costs a full reload plus the 404 round trip; React Router
`<Link>` would make it a client-side transition. Separately, the boot script fetches
`zip-data.json` and a paint table on the methodology page, which needs neither.

### Same session: header navigation and the dash pass

`TopBarShell` takes a `nav` prop. The map shows Methodology; the methodology page
shows Map. The wordmark always linked back, but a `title` on a logo is not an exit a
reader looks for, and the page shipped without one.

Internal links no longer open a new tab. `IconLink` opts into `target="_blank"` with
an `external` flag that only GitHub and Sponsor set. Two routes of one site should not
each cost a window.

That change had a consequence worth naming: the new tab used to preserve the map's
state for free, because the map tab stayed alive. Same-tab navigation would have
returned the reader to the national default view. Both nav links therefore carry
`location.search` across, which is where the map already keeps metric, selected ZIP,
centre and zoom. Verified lossless: leave the map at `?metric=median_sale_price&zip=
90210&lat=34.09&lng=-118.4&zoom=9`, open the methodology page, click Map, and the
metric, the open detail panel and the viewport all come back. The methodology page
ignores the params and sets its own canonical, so the only cost is URL length.

Unchanged on the map header, because they were asked to stay: the "Housing Market
Analysis" subtitle, the "Data through" period block, and the Export button.

**Dashes.** The methodology page had 20 em dashes and 2 en dashes; it now has none.
Sentences were rejoined with a colon, a comma or a full stop depending on what the
clause was doing, and a few were tightened in passing. The register is unchanged: it
is still the BLS Handbook / Eurostat / journal Methods voice the earlier rewrite set,
and nothing was cut for length alone.

Em dashes standing in for a missing value in a table are now `n/a`. That reads
correctly aloud, which an em dash does not.

Four rendered strings elsewhere carried dashes and were fixed: the detail panel's
missing-value placeholder, the forecast band readout (`$391k to $489k` rather than an
en-dash range), the header's period tooltip, and `ZipComparison`'s city and
relative-change placeholders.

**Not done.** Roughly 110 source comments still contain em dashes. They are invisible
to users and rewriting them would be a large diff touching files this work has no
other reason to open. `bench/compare.mjs` and `src/lib/zip-table.ts` each hold one in
a developer-facing string.

### Same session: route-aware boot, and where client-side routing does and does not pay

**The boot script no longer fetches map data on a page with no map.** `index.html`
tests `/\/methodology\/?$/` against `location.pathname` and skips the paint table and
the snapshot when it matches. The route is readable there because the 404-restore
script above it has already run. Testing the tail rather than the whole path keeps it
independent of the base, which differs between production and a PR preview.

Measured against production, gzipped: the methodology page used to pull `zip-data.json`
at 2,694 KB, a paint table at 23 KB and the manifest at 4 KB. It now pulls the manifest
and nothing else. Roughly 2.7 MB that a reader arriving from search or the sitemap paid
for and never used.

Safe because both consumers already treat a missing boot as "fetch it yourself":
`HousingDashboard` does `booted?.manifest ?? await fetchManifest()` and picks
`fetchPaint` when the booted metric does not match, and the worker fetches the snapshot
from its own URL when handed no prefetched buffer. Verified by landing cold on the
methodology page and navigating to the map: manifest and paint were fetched on demand
and the map painted.

**Client-side routing is now asymmetric, on purpose.** Going to the methodology page is
a `<Link>`. Going to the map is a full page load.

Routing *into* the map looked like a win and is not. `index.html` starts the manifest
and paint fetches during head parse, which is the whole reason first paint is fast. A
client-side mount cannot do that, so it falls back to `fetchManifest` then `fetchPaint`,
two round trips in series where the boot script runs both in parallel with the bundle.
Routing into the map trades the 404 bounce for a slower first paint.

React Router cannot express the map's URL either. `useHref` returns the bare basename
for a "/" path, so `<Link to="/">` renders `/Domapus` and drops the trailing slash the
canonical URL and the sitemap both carry. Observed, not assumed: the address bar read
`http://localhost:4321/Domapus` after a routed navigation.

Going the other way has neither problem. The methodology page needs no snapshot, and
`/methodology` is a real path that `useHref` renders correctly, so the `<Link>` skips
the 404 bounce and the whole app reboot for free.

`IconLink` now takes `to` for a routed link, `href` for a full load, and `href` plus
`external` for another site, so a call site cannot set the tab behaviour independently
of the destination. External links carry `aria-label="… (opens in a new tab)"`, since a
window opening unannounced is a WCAG 3.2.5 problem.

The Legend's inline Methodology link is a `<Link>` too. It used to open a new tab to
protect the reader's map state; the query string carries that now.

### 2026-09-09 (same day) : Back out of the methodology page hung the map

Reported: on the map, click Methodology, press Back, and the map sits on its
loading state.

**Cause, and it was mine.** `index.html` prefetches the snapshot into
`window.__zipDataPromise`, and `HousingDashboard` hands that buffer to the worker
in a TRANSFER list, which detaches it. Reading it a second time yields an
ArrayBuffer with `byteLength` 0, and `postMessage` refuses it outright:

    DataCloneError: ArrayBuffer at index 0 is already detached.

There was never a second reader until the methodology page became a client-side
route in this same session. Every route change used to be a fresh document with a
fresh prefetch. Browser Back out of a `<Link>` navigation remounts the dashboard
against the same `window`, so it read the corpse of the buffer it had already given
away. Reproduced before changing anything, and confirmed the buffer's `byteLength`
was 0 while the promise still resolved.

`manifest.ts` now exports `takeSnapshotPrefetch()`, which clears the handle before
awaiting (so two mounts in one tick cannot both take it) and resolves a detached
buffer to null. Either way the caller fetches the URL instead: one round trip
slower, and correct. `boot()` is deliberately NOT one-shot, because
`PaintTable.from` takes a view over the paint buffer rather than consuming it,
which the metric-change path has always relied on. That asymmetry is now asserted
in `src/lib/__tests__/snapshot-prefetch.test.ts` rather than left implicit.

**A second, older bug was wearing the same clothes.** `useDataWorker` cleared
`isLoading` in each terminal branch but never reset `progress`, and MapLibreMap
renders its overlay on `loadingProgress.phase` alone, ungated by `isLoading`. So
the last phase string stayed on screen for the life of the page. This was NOT new:
"Building columns..." was visible after an ordinary cold load too, and it is very
likely part of what "stuck on loading" described. Every terminal state now goes
through one `settle()` that clears both.

`postMessage` throwing synchronously made that worse and is now handled: the throw
happens after `setIsLoading(true)`, so the promise rejected while the overlay
stayed up forever. A hang reads as broken where an error message reads as failed,
and the paint path is independent, so the map itself still works. The timeout path
got the same treatment for the same reason.

Verified on a build served the way Pages serves it: cold load clean, Back clean,
and three consecutive Methodology/Back round trips each keeping the map, the
canvas, the restored 90210 panel and the URL, with no console errors.

---

## 2026-09-11 : maplibre-gl 5 → 6, and the rest of `npm outdated` deliberately left alone

`npm audit` reported a **critical** XSS advisory against `maplibre-gl <= 6.4.0`
(GHSA-jrc7-96c5-q579, a `DOM.sanitize()` bypass) and the only fix is the v6 major. That is the
whole reason for this pass. The hole is not actually reachable here : popups go through
`setDOMContent`, never `setHTML` : so this clears the advisory rather than patching a live
bug, but leaving a critical open to avoid a major is the wrong trade.

**What v6 forced.**

- ESM-only, so the default import is gone: `import * as maplibregl from "maplibre-gl"` in the
  four source files and one test that use the namespace, and `import type * as maplibregl` in
  `choropleth-painter.ts`, `class-source.ts` and `HousingDashboard.tsx`.
- `setWorkerUrl()` is now required under a bundler, because v6 resolves its worker from
  `import.meta.url` and a bundler's module graph does not point at the real file. New
  `src/lib/maplibre-worker.ts` calls it once at module scope; `MapLibreMap.tsx` and
  `PrintStage.tsx` import it for the side effect, next to their existing `addPMTilesProtocol()`
  call. The URL must come in as `?worker&url` and not plain `?url` : `?url` emits the worker
  verbatim without its `maplibre-gl-shared.mjs` sibling, which dies on first import and loads
  no tiles at all. That failure only appears in `npm run build`; dev mode is forgiving of
  either, which is exactly the shape of bug that ships.

**The one behavioural change worth checking.** `zoomLevelsToOverscale` defaults to 4 in v6
instead of 0, so maplibre slices vector tiles where it used to overscale them, and that changes
what both `queryRenderedFeatures` and `querySourceFeatures` return. Those are what hover, click
and `loadedZips()` in `class-source.ts` are built on : `loadedZips()` decides the live class
source in auto-scale mode. Dedup is by a `Set` of feature ids so slicing should be harmless in
theory, and it is in practice: verified on the production build served at the real base path.
Click selection resolves a ZIP and fills the sidebar including the history sparkline, and
toggling *Adjust Contrast to View* then zooming into the Northeast moves the legend breaks from
$157k / $360k / $1.2M to $152k / $240k / $485k with the map recolouring to match, which is
`ViewportClassSource` recomputing quantiles off `querySourceFeatures`. The export preview
renders CONUS and both insets with tiles, which is `PrintStage`'s own Map instance proving it
also got the worker URL. No console errors on any of it.

Ruled out by grep, all zero hits: `styleimagemissing`, `map.transform`, `setRTLTextPlugin`,
`MapDataEvent`, the UMD/CSP bundle, `#pragma mapbox`, `JSON.parse` on feature properties, and
the `GeoJSONSource.setData` second argument. WebGL2 is now required, which is not a constraint
for this site.

**Everything else in `npm outdated` was left alone, on purpose.** After this bump the only
in-range updates left were `autoprefixer` 10.5.5 → 10.5.6, `lucide-react` 1.43.0 → 1.45.0 and
`vite` 8.2.2 → 8.3.0, all taken. What remains is nine packages where `Current == Wanted`, so
every one needs a deliberate migration and none is a security fix: React 19 (with its two
`@types` packages), TypeScript 7, Tailwind 4, ESLint 10 with `@eslint/js` 10 and
`eslint-plugin-react-hooks` 7, vitest 5, and the two testing-library majors. React 19 and
Tailwind 4 in particular are their own projects. They are a product decision, not a
housekeeping one.

Verified after the bumps: `tsc -b` clean, 117/117 vitest, lint at 0 errors and the same 8
pre-existing warnings, `npm run build` clean with the worker emitted as a self-contained
506 KB chunk referenced by hash from the maplibre bundle, and `npm audit` at 0 vulnerabilities.

---

## 2026-09-11 : the colour scale carried 2.5 bits and the legend hid it

**Seven classes was a legend rule applied to a map.** `derive_ramp.mjs` justified it as
"sequential ramps support 5-9 steps before adjacent colours stop being distinguishable",
which is true of a key you read swatch by swatch and irrelevant to a choropleth you read as
a gradient. The cost was measurable: one price class spanned a factor of 1.49, so at the
$400k mark two ZIPs $190k apart painted identically.

**The real ceiling is the ramp's arc length under colour-vision deficiency, and it is
fixed.** About 84 dE76, bounded by how far L* can travel between the palest and darkest
usable fill, because tritanopia collapses the yellow-blue axis this ramp's chroma lives on.
No choice of hues buys more. So the check is no longer "are adjacent swatches separable" :
it measures the SEPARABLE SPAN, how many classes apart two ZIPs must be before every reader
can tell them apart, and rejects any count whose span/classes ratio is worse than the 14.3%
of range seven classes gave:

    classes   span   guaranteed-visible   verdict
       7        1        14.3%            (what shipped)
      13        2        15.4%            rejected
      14        2        14.3%            TAKEN
      15        3        20.0%            rejected

14 is therefore the largest count that costs a colour-blind reader nothing: they still
resolve ~7 bands, while normal vision resolves 14 at 13.79 dE76 adjacent, far above the
~2.3 perceptual floor. 15 was asked for first and measured down. The byte imposes a second,
independent ceiling of 15 : the class field is the low nibble holding `class + 1`, so class
15 encodes as 0x10 and reads back as reliability tier 1 with no class : and `paint.py` now
raises on it rather than trusting the palette script to have caught it.

**`sold_above_list` was one colour over 97% of the drawn area.** `equal_anchored_100` pins
the grid to 100% and lays edges downward at a width taken from the p1..p99 span. That is
right for the sale-to-list ratio, which genuinely pivots at 100%, and wrong for a share of
sales, which approaches 100% from below and never straddles it. The lowest edge landed at
33.6% against a national median of 16.7%, so the grid never reached the data: 65.6% of ZIPs
in the bottom class. Now `equal_interval_0_100`, which reads no sample at all and so cannot
be tuned to the distribution in either direction. Bottom class 33.8%, of which 29.3 points
are ZIPs reporting EXACTLY zero sales above list : that floor is the data, not the classing,
and quantile classing would have spread it artificially to 31.5%.

**An even class count puts a boundary on zero.** 14 classes means 13 diverging edges, an odd
number, so the middle one is exactly 0.0. The 7-class scale had a neutral -4%..+4% band
holding 57% of ZIPs : the map's largest single block was the one that said nothing. Now every
cool colour is a decline and every warm one is a rise. `DIVERGING_COLORS` is resampled per
half so the arms stay symmetric (the RdBu halves are not the same CIELAB arc length) and no
swatch sits on neutral.

**The legend is a seamless 14-band strip, not an interpolated gradient.** At 14 bands it
reads as a ramp, and every pixel in it is a colour some ZIP is actually painted. A smooth
gradient was the easier way to get that look and would have put colours in the key the map
can never produce : invisible at 14 classes in a way it was not at 7. Same fix applied to the
PNG/PDF export, which was building a smooth canvas gradient. Five tick labels on desktop and
three on mobile, both spread across the boundary list and positioned at the boundary each one
names; the mobile strip previously spread three PERCENTILES of the value list evenly down the
bar, describing a scale the map was not painting.

**The goldens have a producer.** `scripts/make_golden.py` recomputes `tests/golden/*.json`
from a real build using the shipped `classify` and `paint`, changing only the class-dependent
parts and leaving the hand-chosen ZIP selection alone. They had been checked in by hand, which
made a class-count change a 48-ZIP-by-9-metric edit. `golden.test.ts` now derives the maximum
legal byte from the ramp length instead of the literal 0x37, and asserts the fixture still
reaches it : a fixture that quietly stops exercising the bound is a test that reads stronger
than it is.

**Measured, 2026-07 release.** Biggest single class, before -> after:

    sold_above_list 65.6% -> 33.8%   zhvi_yoy 57% -> 31.6%   months_of_supply -> 23.2%
    median_dom -> 19.7%   median_ppsf -> 16.0%   zhvi -> 14.1%   median_sale_price -> 13.5%

Neighbour class disagreement (mean |dk| over 8 nearest neighbours / shuffled baseline, where
1.00 is pure noise) is a property of the data and does not move with the class count :
identical at 7 and 15. It splits the metrics in two, and the split matters for what to do
about the speckle on the count and time maps:

    all ZIPs / restricted to ZIPs with enough sales
    median_dom 0.69 -> 0.48    months_of_supply 0.72 -> 0.58    (estimates: sampling noise)
    homes_sold 0.68 -> 0.86    active_listings 0.66 -> 0.79     (exact counts: real)

For the two estimates the roughness is thin-sample noise and the signal underneath is about
as spatially structured as price. For the two counts it goes UP among busy ZIPs, which rules
sampling noise out : there is none, a count is not estimated : so that roughness is real
heterogeneity in ZIP size and density. Neither argues for dropping a metric; what is missing
is a reliability channel on the fill, deferred since the opacity fade was removed.

---

## 2026-09-11 : "Adjust Contrast to View" was dead on click, then dishonest once it worked

Two separate defects behind one user report. Both fixed, both now covered by tests.

**1. The toggle did nothing until the next pan.** `visibleRows` : the viewport sample the
auto-scale authority cuts its breaks from : was only ever computed inside the map's `moveend`
handler, and that handler early-returned whenever auto-scale was off. So flipping the checkbox
set a boolean and nothing else; the class source stayed `PaintTableSource` and the map kept its
colours. On a map nobody had moved yet the feature looked broken, which is exactly how it was
reported. `HousingDashboard` now keeps the last move's `loadedZips` accessor next to the bounds
it already kept, and recomputes the sample the moment the toggle flips on. The old comment in
that effect ("turning it on waits for the next map move to supply one") *described* the bug.

**2. Once it fired, it swapped the classing scheme, not just the sample.**
`ViewportClassSource` cut plain quantiles for every metric. The pipeline classes prices
log-equal between their p1 and p99 anchors, counts by quantile, shares on a 100%-anchored
grid, and YoY on a fixed diverging scale. So on the FULL NATIONAL EXTENT : where the viewport
sample is the same data the pipeline classed : the toggle still repainted the country much
darker. Measured on the 2026-07 release, `zhvi`, share of ZIPs in the two darkest of seven
classes: **6.0% fixed vs 28.6% auto, a 4.8x jump**, top break $1.24M vs $567k. Quantiles put
14.3% in every class by construction; that is what "every map looks equally hot" means and
`classify.py` already rejects it in prose.

A second, quieter mismatch rode along: break population. Boundaries for an estimated statistic
are cut on the rankable set only, so a four-sale ZIP cannot move the scale for everyone else.
Auto-scale sampled every visible ZIP : for `zhvi`, 26,262 voters against the pipeline's 9,452.

`src/lib/classing.ts` now ports the pipeline's four schemes, and `ViewportClassSource` reads
the scheme name and the break gate out of `manifest.classing[metric]` rather than choosing.
The pipeline stays the authority on WHICH scheme a metric gets; the frontend only re-runs it on
a smaller sample. Where no honest cut exists : `diverging` (fixed on purpose), a sample too thin
to cut, or a scheme name this build does not know : the source now defers wholesale to the paint
table, i.e. falls back to the fixed national scale. It used to answer -1 for every ZIP in that
case, which is a blank map.

`break_gate` was already in the manifest and is now in the `Manifest` type.

**The honesty invariant, and where it is asserted.** `src/lib/__tests__/classing.test.ts` cuts
each metric's own break population out of the published snapshot and checks that `fitBreaks`
reproduces the published breaks *exactly*, all six edges, for all 8 recomputable painted
metrics including the wire-scaled ones (`ppsf`, `abv`, `mos`). It reads the real
`public/data/`, so a pipeline scheme change that the frontend does not follow fails here.

Verified live at the real national extent: breaks move $157k / $360k / $1.2M → $157k / $359k /
$1.2M and the map is visually identical. That residual 0.3% on the middle break is real and
correct : the viewport sample excludes ZIPs whose polygons lie outside the visible window
(Alaska, Hawaii, the map edges), so it is a genuinely slightly smaller sample. Zoomed to
SoCal the same toggle gives $205k / $496k / $1.9M, which is the feature doing its actual job:
the scale follows an expensive region instead of flooding the dark end of the ramp.

`tsc -b` clean, 132/132 vitest, lint 0 errors on the touched files.

**One measurement trap, recorded so the next session does not re-chase it.** Auto-scale appeared
not to update on wheel zoom. It does. Back-to-back scripted `scroll` actions keep maplibre's
scroll-zoom gesture open, so `moveend` never fires between them and the breaks look stale.
Arm a `moveend` listener first, then scroll once: the event fires and the breaks recompute.

## 2026-09-12 - the export was a different map, and now it is the same one

Full review of `src/components/dashboard/export/`, then a rebuild. Everything below was
measured against the shipped snapshot or reproduced in the browser, not inferred.

**The export cut its own class boundaries.** `PrintStage` called `computeQuantileBuckets` -
14 plain quantiles over whatever ZIPs the region contained - for every metric. The pipeline
classes prices `log_equal_p1_p99` on the rankable set and publishes the boundaries in
`manifest.classing`. On the national extent, the same ZIPs and the same release, the two
disagree for **73.0% of ZIPs on `zhvi`, 82.6% `median_sale_price`, 89.7% `median_ppsf`, 82.9%
`sold_above_list`, 75.5% `months_of_supply`, 64.4% `median_dom`**; more than half of those by
two classes or more. `homes_sold` and `active_listings` agreed at 0%, because plain quantiles
is what the pipeline uses for them. Fixed by passing `manifest.classing[metric].breaks` down
from the dashboard and calling the shared `classify()`. This was the last second class
authority in the app; the legend and the painter were fixed for the same flaw earlier.

**The same code silently shipped maps with no colour at all.** Ties make d3's quantile
thresholds repeat, MapLibre rejects a `step` whose stop values are not strictly ascending, and
`Style.addLayer` answers a rejected paint value by firing an error EVENT and returning without
adding the layer. No throw, so the `try/catch` never saw it; no `error` listener, so nothing
was logged; `trackError` was never called and the toast still said "Export Complete". The file
came out as ZIP outlines on a blank basemap. **Measured: 1,521 of 6,952 metro x metric
combinations are invalid (670 of 869 metros), and 56 of 424 state x metric (26 of 53 states).**
National is clean for all 8 metrics, which is why it went unnoticed. Reproduced live on
Pittsburgh, PA + Homes Sold; the console said `layers.zips-fill.paint.fill-color[7]:
Input/output pairs for "step" expressions must be arranged with input values in strictly
ascending order.` The fill now uses the live map's own constant `match` on a class in
feature-state, which imposes no ordering on anything, and every export map carries an `error`
listener.

**Preview and file were two layouts.** Both drew the AK/HI insets at 400 px, which is 35% of
the width of the 1200-px preview and 11% of the width of the 3600-px canvas. Every layout
number now lives in one `L` object in STAGE UNITS and the canvas multiplies by `EXPORT_SCALE`;
text is placed as a box that both renderers centre glyphs in. The maps render at a backing size
of exactly `stage units x EXPORT_SCALE` (`pixelRatio: 3` on the main map, a 3x container at
pixelRatio 1 for the insets), so `drawImage` is 1:1 - the main map used to be upscaled 1.51x
from 2272 px into a 3440 px slot.

**The attribution was painted over whenever "Include Title" was off.** It was drawn at a fixed
y=128 baseline and then the map rectangle was drawn from `mapTop`, which is 80 without a title.
The PDF still placed a clickable rectangle over the invisible text. It is now a footer strip
below the map frame that nothing can reach, and `exportToCanvas` returns the link boxes it
actually drew, so the PDF stops re-measuring the text with a throwaway canvas and guessing.
Domapus / Redfin / Zillow are blue and individually clickable in the PDF.

**Framing sampled ZIPs that can never show a colour.** Puerto Rico's 131 ZCTAs and the Virgin
Islands' 6 report nothing for any metric and dragged the mainland frame from 24.59 deg N down
to **17.73** - a fifth of a map of the lower 48 spent on ocean. Bounds are now cut from the
ZIPs that have a value for the metric being drawn, which gives CONUS exactly, and tightens
Alaska from the 46.6 degrees of longitude its ZCTAs span to the 35.1 that have data.

**Alaska could not fit its own inset.** `fitBounds` picks a zoom from the container's CSS size
and clamps it to `minZoom`, which must clear the tileset's floor of 3 or the choropleth has no
tiles. Alaska spans 0.109 of the world's Mercator height; inside the 168 stage units the inset
is displayed at, the fit asks for zoom 1.4 and gets 3, so the state was cropped to whatever the
viewport landed on. The inset now renders into a container 3x its display box, which asks for
3.14. Inset `maxZoom` went 6 -> 7 so Hawaii, which fits at 6.3, fills its box.

**Smaller, all verified:** the legend now labels the boundaries it is drawing (it printed p5 /
p50 / p95 of the values spread evenly across a strip of class bands - the same
second-authority bug `Legend.tsx` was fixed for) and formats them through the shared
`formatLegendValue` (the old substring test printed `median_ppsf` as `285.73` and
`sold_above_list` as `62.5`); `formatLegendValue` and `tickAt` moved to
`src/lib/legend-format.ts` so the key on screen and the key in the file are one
implementation; no-data is `NO_DATA_COLOR` not a fourth hardcoded `#efefef`; fill-opacity
0.9 -> 1, matching the map's decision that reliability is not an opacity channel; the PNG
downloads through `toBlob` instead of an 8.7 MB base64 data URL; Escape closes the dialog; the
metro list is buttons.

**User decisions, 2026-09-12.** The subtitle says "Data through <date>" and not
`formatRedfinWindow`'s "3 months ending Jul 31, 2026" - the rolling-window caveat is honest and
unreadable as a chart subtitle, and it belongs on the methodology page. There is a comment at
`dataDate` saying not to change it back, and a test asserting the string never appears. "Show
Cities" is disabled at national scope, where Positron's place labels stack into noise; toggling
it is now a visibility change rather than a rebuild of three maps. A successful export offers a
GitHub star, once per browser until clicked.

**Tests.** `Export.test.tsx` mocked `addLayer(){}` and `getStyle()` with no layers, so none of
the above was reachable - an export that coloured 73% of the country differently, and 670 of
869 metros not at all, passed the suite. The mock now records layers, feature-state writes and
layout calls, and there are tests for: the classes the manifest's breaks imply, the `match`
expression, a region whose values are all identical still getting a fill layer, missing breaks
holding the export back instead of inventing a scale, `pixelRatio` 3, the footer link boxes,
"Data through", and the city toggle not rebuilding maps. 142 vitest pass, `tsc -b` clean.

**Left alone deliberately:** `computeQuantileBuckets` in `src/lib/quantiles.ts` now has no
production caller (only tests and a re-export in `map/utils.ts`). Not deleted - it is
pre-existing code these changes orphaned rather than their own mess, and the call is the
user's.


---

## 2026-09-12: mobile layout and UX pass

Separate from the B1-B9 UI/UX pass, and touching none of the same code. Audited live
against the dev server at 375x812, 820x900 and 1440x900, measuring element geometry in
the page rather than eyeballing screenshots. Desktop and tablet came back clean: the
header degrades to icon-only below 1280, nothing overflows at any width tested, and the
legend never collides with the 360 px sidebar. Everything below was a mobile or
cross-cutting defect. `tsc -b`, 142 vitest and eslint green; each fix verified in the
browser.

**The continental US did not fit a phone viewport, and that was the main one.** The map
hard-coded `minZoom: 3`, so the opening `fitBounds` was clamped: fitting 57.83 deg of
longitude into 375 px needs z2.19, and the map opened at z3 with both coasts off-screen.
A housing map of the country that cannot show the country on load. `minZoom` is now
`zoomFloorFor(container.clientWidth)`, which is the zoom at which the lower 48 fills 92%
of the container width, clamped to [2, 3].

The z3 floor exists because the z2 cut of the tileset is 75 ZCTAs short of 33,780
(`geometry.lock.json`, `strict_from: 3`), so relaxing it is a real decision and it is
deliberately bounded: **every viewport at or above 715 px keeps the full-coverage floor
untouched**, measured across 320 to 1920 px. Only phones and narrow portrait tablets
reach below it, they reach at most z2, and at z2 one pixel is about 39 km, so the 75 it
loses are sub-pixel however they are tiled. If that trade is ever unwanted, raise
`FIT_WIDTH_FRACTION` or pin `TILESET_MIN_ZOOM` to 3 and the old behaviour returns.

`DEFAULT_BOUNDS` was hoisted to a module constant in the same change. It had been written
out twice already, at init and in the reset button, and the zoom floor needs its width.

**Fit padding took a quarter of a phone screen.** `min(minDim * 0.12, 100)` is 45 px a
side at 375 px wide, because on a phone the short side IS the width. Capped at 6% of
width below 700 px. Verified numerically that desktop and tablet padding is unchanged:
at 768 it was 92.2 px before and after, and 100 px at 1024 and above, so the default
framing the benchmarks pin did not move.

**The basemap attribution was completely covered on mobile.** The metric and ZIP-search
bar is `fixed` at `z-[1001]` over the bottom of the map, and `elementFromPoint` inside
the attribution box returned the bar, not the attribution. "© CARTO, © OpenStreetMap
contributors" is a condition of using those tiles. The bottom-left controls now clear the
bar below 767 px. 767 and not 768: it has to track `useIsMobile`, which renders that bar
at `innerWidth < 768`, so at 768 itself there is no bar to clear. The pre-existing
`max-width: 768px` block next to it has the off-by-one; that was left alone.

**Searching a ZIP showed no numbers.** `handleSearch` set the fly-to target and the URL,
and the panel only ever auto-opened from the once-guarded initial-URL effect, so a search
flew the map there, highlighted the polygon, and stopped. The reader then had to find the
ZIP they had just typed and click it. Search now routes through `handleZipSelect`, so
however a ZIP is picked it does the same thing, compare-mode rule included. A miss used
to be silent, which reads as a broken search box rather than as an answer; it now raises
a toast, and distinguishes "no such reporting ZIP" from "details still loading". The
`<Toaster />` in `App.tsx` had been mounted since the beginning with nothing in the app
ever calling it.

**The metric selector truncated to "Zillow Hom..." inside a 343 px bar**, because
`SelectTrigger` was a fixed `w-36` at every width. Full width below `md`, unchanged in
the desktop header where the row also has to hold the search field and five buttons.

**The cold-load spinner was unlabelled.** The caption only rendered once
`loadingProgress.phase` existed, so the wait on the map style, the first and longest one
on a cold load, was a bare spinner on white. Now always captioned, defaulting to
"Loading map...". Note `||` and not `??`: the worker reports an **empty phase string**
before it has a stage to name, and `??` passed that through as a blank caption. That was
caught only because the rendered span was inspected rather than assumed.

**Prices rendered with a ragged number of decimals.** The `price` format was
`value.toLocaleString()`, which keeps up to three fraction digits, so the per-square-foot
metrics printed `$1,744.3` directly above `$1,786.29` in the same column. Whole dollars
now. Sparkline axis labels are formatted separately and still carry their `$3.63M`
precision, which is correct for an axis.

### Noted, not changed

- `npm run dev` serves at `http://localhost:3677/` and not `/Domapus/`. `vite.config.ts`
  sets `base: "/Domapus/"` for production only, so in dev `BASE_URL` is `/` and the
  router's basename follows it. The Commands section of `CLAUDE.md` says `/Domapus/`,
  which sends you to the 404 route. Left for whoever owns that file to correct.
- `SponsorBanner` is mounted in `HousingDashboard` but `showSponsorBanner` is never set
  true, so it is unreachable. Pre-existing dead code.
- `handleResetBounds` has an eslint `exhaustive-deps` warning for `getDynamicPadding`.
  Pre-existing: HEAD already called it from a callback with an empty dep array.
- The fit padding has a discontinuity at exactly 700 px width (42 px to 84 px) where the
  narrow cap switches off. It only shows on a reset-view click at that width; smoothing
  it costs more code than the case is worth.

---

## 2026-09-12: a labelled way back from methodology, and borders that fade out

### Back to map

The methodology page's only exit was `TopBarShell nav="map"`, which renders a map
glyph whose "Map" label appears at `xl` and above. Below that it is an unlabelled
icon sitting between GitHub and Sponsor, and a reader who has scrolled into a
4,677 px document is not going to find it.

Two explicit `Back to map` links now, arrow and text, one above the `<h1>` and one
after the release-generated footnote. The top one is rendered by the page component
rather than inside `Body`, deliberately: when the manifest fetch fails this page is
one line of error text, and that is precisely when the reader most needs the exit.

Both are plain `<a href>` and not `<Link>`, for the reason `TopBar` already sets
out: `index.html` starts the manifest and paint fetches during head parse and a
client-side mount cannot, so routing into the map would trade this page's exit for
a slower first paint on arrival. Both carry `location.search`, so metric, ZIP,
centre and zoom come back with the reader. Verified: the round trip from
`/methodology?metric=zhvi&zip=90210` lands on the map with the 90210 panel open.

### ZIP borders hold their ink below the default view

The border layer draws every ZCTA's own ring, so both sides of each shared edge
get painted. `geometry.lock.json` measures 5,624,668 segments at 292.9 m median
spacing: about 1.6 million km of line over the lower 48's 8.08 million km2, or
**0.198 km of ink per km2 of country**. At 39 N a CSS pixel spans 60.8 / 2^zoom km,
so the share of the country's screen area covered by border ink is

    ink = 0.198 x line-width(zoom) px x km-per-pixel(zoom)

The default view opens near z4. Below it the ink roughly doubles per zoom step,
because the same border network is packed into a quarter of the pixels, and the
choropleth greys over. Darkening is `1 - 0.85^ink` for the 0.15-alpha stroke:

| zoom | km/px | width px | ink/px | darkening before | after | metro (5x) before | after |
|---|---|---|---|---|---|---|---|
| 2 | 15.21 | 0.30 | 0.903 | 13.7% | 4.5% | 52.0% | 20.7% |
| 3 | 7.60 | 0.30 | 0.452 | 7.1% | 4.6% | 30.7% | 21.2% |
| 4 | 3.80 | 0.40 | 0.301 | 4.8% | 4.8% | 21.7% | 21.7% |
| 5 | 1.90 | 0.50 | 0.188 | 3.0% | 3.0% | 14.2% | 14.2% |
| 6 | 0.95 | 0.60 | 0.113 | 1.8% | 1.8% | 8.8% | 8.8% |
| 10 | 0.06 | 1.50 | 0.018 | 0.3% | 0.3% | 1.4% | 1.4% |

**z4 is the reference and nothing at or above it changes.** The fade only holds
the product at the z4 level:

    opacity(z) = ink(z4) / ink(z), capped at 1

which is 1 at z4 and up, 0.67 at z3, 0.33 at z2, linearly interpolated and
clamped past both ends. Darkening then sits flat near 4.6% nationally and 21% in
a dense metro from z2 all the way to z4, instead of climbing to 13.7% and 52%.
A hovered or searched ZIP keeps a full-strength outline at every zoom, so the
interactive branch of each stop is a flat 1.

The z2 row is **new exposure**: the mobile zoom floor landed earlier the same day,
so phones now open near z2.07 where the unfaded ink was worst.

**A first attempt was rejected, and the reason is the useful part.** It ramped
0 -> 1 across z3 to z7 on the argument that a border means nothing until a ZIP is
several pixels across, which drove national darkening under 1.3% everywhere. That
is a different and more aggressive claim than the problem called for: it changed
the default view and every zoom up to z7, gutting borders at zooms nobody had
complained about. Holding the ink at the level of a view that already looks right
is the smaller and better-founded rule, and it needs two stops instead of five.

The stops are written out literally on the layer rather than generated from a
constant: MapLibre's expression types only narrow on a literal, and `["zoom"]` is
rejected anywhere but the input of a top-level `interpolate` or `step`, so the
zoom interpolation has to be the outer expression with a `case` at every stop.
That is the same shape `line-width` beside it already has.

Verified in the browser: the live layer's `line-opacity` reads back as
(2, 0.33), (3, 0.67), (4, 1) with the interactive branch at 1; the national
default view is indistinguishable from before; z8 over the New York metro still
outlines every ZCTA.

**If that layer's `line-width` ever changes, recompute the table.** Ink is linear
in it.

### 2026-09-12, later - the furniture stops standing on the data

Follow-up to the entry above, all measured with `fit` modelled exactly (bbox into the
padded rect, centred) and every ZIP centroid projected into stage units.

**The key was drawn on top of 148 to 164 Florida ZCTAs.** It floated inside the map, bottom
right, on a 324 x 94 white panel. On the national view that corner is the Atlantic east of
Florida, but the panel reached inland; at state and metro scope there is no ocean at all and
it simply covered whatever was under it. It now lives in a band below the map frame, laid out
across one row: metric name, colour bar with its boundary labels underneath, no-data swatch,
and the attribution right-aligned on the same row. Costs 42 units of map height. Covers
nothing, at any scope, by construction.

**The Hawaii inset was drawn on top of 3 to 8 Texas ZCTAs** around Big Bend, depending on the
metric. The insets were placed at a fixed margin from the frame with no idea where the data
was. The lower 48 are wider than the frame they are drawn in, so the fit is width-bound and
the leftover height is empty: `mainPadding` now spends that leftover as BOTTOM padding, which
pushes the states up off the insets and costs nothing, because the width still binds and the
map is drawn at exactly the same size. Measured after: **0 ZCTAs covered, all eight painted
metrics.** Where there is no slack, or no inset, the padding stays symmetric at 24.

**The insets now say what scale they are at** - "ALASKA · 0.23× scale", "HAWAII · 2.2× scale",
read from `map.getZoom()` against the main map's, corrected for the 3x render container. The
two boxes are the same size on the page but hold states an order of magnitude apart, and
nothing on the old export said so.

**Title and legend stay optional, and toggling either now re-fits the map.** They change the
SHAPE of the map frame; MapLibre resizes its own canvas but keeps the zoom it was fitted at,
so the view stayed framed for the old rectangle - and after this change the bottom padding
would have been computed for a height that no longer applied.

**The metro search takes the keyboard.** Enter picks the highlighted suggestion, which starts
at the top match, and the arrow keys move it with wraparound; `aria-activedescendant` and
`role="combobox"` so a screen reader follows. The state picker is a Radix `Select`, which
already had arrow keys, Enter and type-to-jump.

**Preview and file still agree by construction.** The metric name's width decides where the
colour bar starts, so it is measured ONCE in stage units and handed to both renderers rather
than measured independently in each.

---

## 2026-09-12 evening : todos reconciled against the artifacts, not against the file

Five open items in `docs/todos.md` were already finished. Each was checked against the thing
it described rather than taken on the file's word, and then deleted.

**The history buckets are on the release.** `history-2026-07-31.tar.gz`, 37,164,615 B, uploaded
to `data-2026-07` on 2026-09-06. Today's Deploy log ends that step with `Unpacked 6086 history
files from data-2026-07/history-2026-07-31.tar.gz`, so the gitignored-buckets path is proven end
to end and a standalone deploy no longer ships a dead sidebar chart.

**The deploy has run against the new wire format, repeatedly.** The 50-column column-major
snapshot, `assets.paint`, and all nine `paint/*.u8` ship on every Deploy.

**The diverging fix and B7 are both published and live.** `public/data/manifest.json` carries
14 classes and the symmetric scale `[-20 … +20]` at even 3.3333 steps, and `break_gate` reads
`all_reporting` for `homes_sold` (population 25,603) and `active_listings` (28,493).
`gh-pages` and the CDN both serve it; the Pages build sat queued for about fourteen minutes
after the Deploy job succeeded, which is what made the site look stale at 7 classes for a while.

**A schema-2 bench baseline already existed.** `bench/results/uiux.json` is `schemaVersion: 2`
and valid. The todo asking for one sat two bullets below the entry that recorded it.

**`verify-choropleth.mjs` passed against the deployed site**, which was the last item under
"verification still owed":

    BENCH_URL='https://jasperwchen.github.io/Domapus/?lat=39.5&lng=-98.35&zoom=4&metric=zhvi' \
      node bench/verify-choropleth.mjs --cpu 4

`tileRequestsCausedBySwitch: 0`, `sourceReloadCounter` 0 before and 0 after, `switchMs` 594 at
4x CPU throttle, exit 0. The `map:applyChoropleth` marks read 2063 ms on first paint then 28
and 33 ms for the switch, so the painter is demonstrably doing work rather than being skipped.

### Two things the file said that were not true

**The `sha256sum -c` paint verification is in `update_data.yml`, not `deploy.yml`.** Deploy has
no such step and trusts whatever the data run committed. The practical consequence is that a
hand-committed `public/data/paint` bypasses the check entirely.

**The bbox decode fix is published and can be verified from the wire.** Max `be - bw` in the
shipped `public/data/zip-data.json` is 83,966 raw, which at the declared 1e4 scale is 8.3966
degrees : exactly the figure `geom.py` cites for Anchorage 99503. `ZipTable.checkBounds` has
nothing left to log and auto-scale runs on real bounds.

### `featureStateWrites` now reports its skip count

`bench/run.mjs` reads `detail.skipped` off the same `map:applyChoropleth` measure it already
read `detail.writes` from, and prints `N written / M skipped`. Zero writes beside a large skip
count means the painter ran and found every ZIP already at its packed `(k, rel)`; zero beside
zero means it never ran. Those two printed identically before.

The old note also had the source wrong. The read happens after the whole scenario suite, and
`toggle.outliers` runs after `metric.cycle`, so the last measure comes from the legend toggle
rather than from the metric switch. One bench run will now say which case the observed 0 was.

### The B7 publish raised one thing nobody predicted

`homes_sold` and `active_listings` both draw **zero ZIPs in class 0**. `_quantile_breaks` takes
the (i+1)/14 percentile for thirteen edges; over 25,603 reporting ZIPs more than 7.14% sold
exactly one home, so the first edge lands on 1.0. A ZIP is class 0 only when its value is
strictly below the first edge, and no reporting ZIP has `homes_sold < 1`. Every one-sale ZIP
paints class 1 and the first swatch goes unused.

The break is right : `_quantile_breaks` is already commented *"Ties collapse classes; that is
real."* The legend is what is wrong, and it can be fixed without a data run because
`class_counts` is already in the manifest and already typed in `src/lib/manifest.ts`.

Bottom-class shares as shipped, superseding the pre-B7 figures: sold_above_list 33.8%,
active_listings 0.0%, homes_sold 0.0%, median_sale_price 10.6%, median_ppsf 12.7%, median_dom
9.1%, months_of_supply 7.1%, zhvi 7.3%, zhvi_yoy 0.2%.

### Forecast tier 1 is worse than dead code

The earlier note called it unreachable. It is also unimplemented. `pipeline/forecast.py`
documents tier 1 as *"the METRO's growth path on the ZIP's last level"*, but `_tier()` only
assigns the integer and the fill loop special-cases tier 0 alone. There is no metro-growth
branch in the file. A ZIP with 12-23 observations would receive the ordinary shrunk AR(1)
output stamped `f_tier: 1` : a weaker label on an identical forecast. Nothing in the frontend
reads `f_tier` either; it is declared in `map/types.ts` and used in no component.

That changes the decision from "delete dead code" to "the ladder documents four rungs and
implements two, and the day Zillow adds a short-history ZIP it starts lying."

### `computeQuantileBuckets` has no successor role either

The todo kept it on the theory that an auto-scale path would reach for it. Auto-scale already
exists and does not: `ViewportClassSource` calls `fitBreaks` in `src/lib/classing.ts`, which
reads the scheme and the break gate out of the manifest. Cutting plain quantiles for every
metric is the exact bug `class-source.ts` documents in its own header : it moved 28.6% of ZIPs
into the two darkest classes against the fixed scale's 6.0%. `d3-scale` is imported by nothing
else in `src/`, so deleting the function drops the dependency with it.

### And the export filename was never the problem

`ExportSidebar.tsx` builds the stem as `Domapus-{metric}-{region}`, so metric and region
survive on disk with the title off. What is missing from both the filename and an untitled
image is the **data period**. A PNG pasted into a deck six months later cannot be dated.

---

## 2026-09-12, later : the five open decisions, answered and implemented

All five were answered in one pass and all five landed the same session. `npx tsc -b` clean,
144 vitest, 54 pytest, verified in the browser on the dev server.

### `computeQuantileBuckets` is gone, and `d3-scale` with it

Deleted from `src/lib/quantiles.ts`, its re-export dropped from `map/utils.ts`, its four tests
removed, and `d3-scale` + `@types/d3-scale` uninstalled : nothing else in `src/` imported them.

The function cut plain equal-count quantiles for every metric. That is the bug
`class-source.ts` documents in its own header: on the full national extent, classing the same
ZIPs the pipeline classed, it put 28.6% of them in the two darkest classes against the fixed
scale's 6.0%. Auto-scale has used `fitBreaks` for a while, which reads the scheme and break
gate out of the manifest, so the only thing keeping the old helper alive was a note in the
todos guessing an auto-scale path might want it one day. It already existed and did not.

`quantiles.ts` now carries a header saying what it is NOT for, because the next person
reaching for a quantile helper to answer "which class is this ZIP in" should be sent to
`fitBreaks` instead.

`choropleth-painter.test.ts` grew a local `quantileCuts`. That test is about the byte layout
and needs any monotone boundary list; several of its fixtures are deliberately smaller than
CLASSES, which `fitBreaks` refuses, so a production helper is the wrong dependency for it.

### Forecast tiers 0 and 1 are now one rung

`TIER_METRO` deleted, `_tier` no longer assigns 1, and `tier_counts` reports `(0, 2, 3)` : a
key that is structurally always zero reads as a measurement rather than an absence.

The earlier note called tier 1 unreachable. It was also unimplemented: the ladder documented
it as "the METRO's growth path on the ZIP's last level" and no such branch was ever written,
so a ZIP with 12-23 observations would have been handed the ordinary shrunk AR(1) output
stamped `f_tier: 1` : an identical forecast wearing a weaker label. It never fired because the
shortest ZHVI history in the shipped panel is 31 months, so nothing was ever published under
it. Under 24 observations now gets no forecast, which is the only reading that cannot ship a
wrong number.

The comment in `forecast.py` keeps the whole story, including that implementing the metro path
is still open if the band ever stops being empty, and that reinstating a label without the
branch behind it is not.

### Empty classes are notched in the legend

`homes_sold` and `active_listings` draw zero ZIPs in class 0, because the first of thirteen
quantile edges lands on 1.0 and nothing reports under one sale. The break is right : ties
collapsing classes is a real property of the distribution. The legend showing a swatch for a
colour with no owner was not.

An unused class now keeps its slot and its colour but shrinks to a 4 px sliver inside the
16 px band, with the title "… : no ZIP codes" and a caption under the key. Two things about
that choice:

**Width is untouched on purpose.** The tick labels are positioned from `(i + 1) / CLASSES`, so
dropping a band outright would silently move every label off the boundary it names.

**Height, not lightness.** A faded swatch on a lightness ramp is the same channel the value is
encoded in : the reason the reliability fade came off the map in the first place.

`classCounts` is withheld whenever the counts do not describe the breaks on screen. In
auto-scale the live source re-cuts to the viewport, so the published counts belong to a
different set of boundaries; marking nothing there is the safe miss, marking the national
empties would be a lie.

Verified in the browser: `homes_sold` national shows 14 bands all 15.9 px wide, the first 4 px
tall titled "below 1 : no ZIP codes", caption present. `median_sale_price` shows 14 full bands
and no caption. `homes_sold` with auto-scale on shows 14 full bands and no caption.

### Export identity, both halves

**The filename carries the period.** `Domapus-median_ppsf-United-States-2026-07-31.png`,
confirmed by intercepting the download. The period comes back from `exportToCanvas` rather
than being fetched again in the sidebar, so the name and the drawn subtitle read one value.
It also stops two exports of the same region a quarter apart from colliding in the downloads
folder.

**The image carries it too, when nothing else does.** `FOOTER_SEGMENTS` became
`footerSegments(dataDate, includeTitle)`, which prepends "Data through …" only when the title
is off. With the title on the subtitle already says it and printing it twice is worse. The row
is right-aligned from `mapRight`; measured clearance to the key at the worst case
(`median_ppsf`, longest painted label with a day-format date) is 112 px at preview scale,
about 260 stage units.

The earlier note framed this as "an untitled export cannot be identified later", which was
wrong about the file : the stem already had metric and region. What it was right about is the
picture: a PNG pasted into a deck is not a file any more.

### Kaggle is closed, not deferred

The terms were read. Redfin's Terms of Use grant "a limited, personal, non-exclusive,
non-transferable, non-sublicensable, revocable license to access, view, and use the Services"
(2.3.2), prohibit "derivative works based upon, or attempt to commercially gain from your use"
(2.3.3), and say the Terms "do not provide you a license to use, reproduce, distribute,
display or provide access to any portion of the Services on Third Party Sites" (2.3.4).

The distinction that settles it: Redfin welcomes *citing* the data and asks only for a
citation and a link on first reference, which is what Domapus does today and is squarely
permitted. A Kaggle upload is the other act : redistributing the data on a third-party site,
which 2.3.4 names directly.

The benefit was never large enough to chase written permission. The case was discovery, which
is a marketing channel; a download link on Domapus itself buys most of it, since the artifacts
are already public static files. And to interest a Kaggle audience the upload would need the
full 173-period panel rather than one month : the maximal version of exactly what the terms
refuse.

### Export memory, measured

The `pixelRatio: 3` note said "~30 MB, not measured on a low-end device". The first half is
now measured and correct; the second half is unchanged and cannot be settled from a desktop.

Chrome, national view, `median_ppsf`, title and legend on: JS heap 54.8 MB before the dialog
and 196.0 MB with it open, a rise of 141.2 MB. The main export map's GL canvas is
3402 x 2148 = 7.31 Mpx = 29.2 MB at 4 B/px; two insets at 648 x 504 add 2.6 MB; the live map
behind the dialog is 4.3 MB. Total canvas backing while open is 34.7 MB, of which roughly 30.4
belongs to the dialog. During the export call itself a further 3600 x 2700 = 38.9 MB canvas
exists transiently.

Peak is therefore about 196 MB of heap plus ~74 MB of canvas. What a phone does under that is
still unknown : memory pressure is not something the harness can emulate, so this needs a real
low-end device or a decision to drop `EXPORT_SCALE` to 2 (~13 MB instead of 29, at a 1.51x
upscale).

---

## 2026-09-16: Holistic review, dead work, dead code, script injection, comment trim

**Safety.** `update_data.yml` interpolated `override_reason` into a `run:` script with
`${{ toJSON(...) }}`; JSON escaping does not neutralise `$(...)`, so a reason could execute.
Same pattern for `release_tag` in `geometry.yml` and `ref` in `deploy.yml`. All three now pass
through `env:`. Write-access gated, but the fix is free. `index.html` also resolved
`?metric=__proto__` against the paint map's prototype; now own keys only. No `innerHTML` or
`dangerouslySetInnerHTML` anywhere; the popup builds text nodes.

**Contradiction fixed.** `index.html` carried two comments about the manifest preload: one said
`crossorigin` is required (measured 27,780 -> 55,560 bytes without it), a later one said remove
it. Code matched the first; the second is gone.

**Frontend dead work.** `HousingDashboard.legendValues` built a 33,771-number array on every metric
change and auto-scale pan, and `Legend` sorted it for p5/p50/p95 that only rendered when `breaks`
was missing, which cannot happen for the 8 painted metrics. Removed with `quantiles.ts`.
`ZipTable.checkBounds`/`boundsOf` and `MapLibreMap.labelBuild` now read Int32 columns directly
instead of two Map lookups per cell.

**Vacuous tripwire.** `setPaintPropertyCounted` was never called, so `map:sourceReload` could not
move and the bench's "must be 0" always passed. Replaced by `countZipPaintRewrites`, which wraps
`map.setPaintProperty`. Verified live: a `zips-labels` rewrite moved it 0 -> 1, a basemap rewrite
did not.

**Dead code removed.** `quantiles.ts`, `metric-value.ts` (null-to-zero helper PrintStage avoids),
`getComparison`, `SERIES_BREAK_2026_06`, `OUTLIER_CLASS`, `WorkerResponse`, eight unused `ui/`
primitives (badge, card, dialog, separator, sheet, skeleton, toggle, sonner), and the mounted but
unused `QueryClientProvider` and Sonner `Toaster`. `contracts.assert_descending`,
`classify.DIVERGING_RECOMPUTED`. Package deps left in place (owner manages package.json):
`@tanstack/react-query`, `sonner`, `@radix-ui/react-dialog`, `-separator`, `-toggle`, and
`next-themes` if only sonner used it.

**Pipeline.** `encode_columns` ran twice per release (diff + write), now once. `decode_live`
decoded 50 columns into 1.69M objects for a gate reading five; now takes `keys`. The round-trip
probe built full 33k lists before slicing `[:20]`. `redfin.ingest` materialised ~10M Python
strings to regex-check ZIPs and loop-check period order; now Arrow compute (two new tests cover
both guards). `classify.compute`/`assign` walked every record three times per metric with a
Python `class_of`; now `np.searchsorted`. `spatial` built the same KD-tree six times; one query at
k=33 now serves every k and the 8th-neighbour distance. `_log_selection_effect` used
`r.get("rel", 0) >= 1`, which raises on a present `None`. S3's receipt was written after S8 as a
second 20 KB copy of the manifest and nothing required it; it is now written after S3 and required
by S4.

**Verified against the published release** (decoded `public/data/zip-data.json`): paint table
sha256 identical for all 9 metrics, `class_counts` identical, `encode_columns` reproduces `d`/`z`
exactly, spatial Moran's I at k 4/8/16/32, BH count, raw p<0.05 count and median 8th-neighbour km
all identical. Live preview: 33,771 feature-state writes, 14 legend bands, 0 source reloads, no
console errors.

**Comments.** ~2,000 lines of prose removed, mostly bug history duplicated here. Measurements and
non-obvious constraints kept. Code verified unchanged: pipeline by AST with docstrings stripped,
TypeScript by printer output with comments removed.

**Not done.** `history.write` holds every series in memory before writing; LISA's 999-permutation
loop is not chunked; `write_snapshot` still re-parses the 11 MB file it wrote. All correct, just
slower than necessary. `use-toast.ts` `actionTypes` lint warning left (generated shadcn file).

**Follow-up, same day: helpers, deps, and the deferred items.**

- `panel.axis` (sorted distinct values of a column) and `panel.zhvi_matrix` (months, zips,
  dense ZHVI) replace the same three or four lines in `forecast`, `zhvi`, `history`, `noise`
  and `changes`. `noise.rankable(rec)` is now the one definition of the `rel >= 1` gate used by
  `classify` and `spatial`.
- `history.write` streams one bucket at a time. Sorted ZIPs arrive grouped by prefix, so no
  more than one bucket is held. Peak traced memory 711 MB -> 279 MB; output files identical.
- `write_snapshot` no longer re-parses the 11 MB file. It dumps with `allow_nan=False`, which
  refuses the only value JSON would not round-trip, and runs the value round-trip check on the
  in-memory payload.
- LISA permutation chunking dropped: the whole spatial stage takes 0.6 s.
- `ZipTable.anchors()` descales lng/lat once into Float64Arrays (NaN where absent). The label
  builder, the outlier layer and `boundsOf` read it; `col()` had no other caller and is gone.
- Removed deps: `@tanstack/react-query`, `sonner`, `next-themes`, `@radix-ui/react-dialog`,
  `-separator`, `-toggle`, `@testing-library/user-event`, `@vitejs/plugin-react-swc` and the
  explicit `postcss` (tailwindcss and vite both depend on it). `autoprefixer` stays: it is
  wired in `postcss.config.js`.
- Unused `actionTypes` in `use-toast.ts`, `lo_n` in `forecast`, `IDENTIFIERS` import in `redfin`.

Verified: history bucket digest, LISA classes, snapshot bytes, pooled YoY sample and all
receipts identical to the pre-change pipeline on `build/`. Live: outlier dots, ZIP labels and
the viewport re-cut all render, no console errors.

---

## 2026-09-16: consolidated historical measurements

These are dated reference measurements, not current configuration or open tasks.
Duplicated phase, export and decision summaries from the old todo file were removed;
their original dated explanations remain above. Current rules live in AGENTS.md.

### Facts established : do not re-derive

### Publishing surfaces (measured 2026-09-06)

- **`gh-pages` is NOT at 800.70 MiB and the cleanup commit is obsolete.** `deploy.yml` uses
  `peaceiris/actions-gh-pages@v4` with `force_orphan: true`, which replaces the branch with one
  fresh commit per deploy. The branch is **1 commit, 119.88 MiB, no `pr-preview/`**. The prepared
  cleanup commit `a2e8476` is 7 commits and a **133.45 MiB** tree from 2026-08-29 : bigger and
  older. Pushing it would revert the live site and regrow the branch. **Do not push it.**
- The `data-2026-07` release exists and carries all seven `zip-data-*.json.gz` snapshots plus the
  123,065,811 B ZHVI vintage. `.gitattributes` is empty and `public/data/archive/**` is untracked,
  so **Phase 0.2 is finished** and the LFS pull per checkout has actually stopped.

### The feed (measured on all 4,930,000 rows, 2026-09-04)

| fact | value |
|---|---|
| rows | **4,930,000**, 0 ragged, 0 duplicate `(PERIOD END, REGION NAME)` |
| periods `P` | **173**, 2012-03-31 .. 2026-07-31, strictly descending |
| distinct ZIPs `Z` | **33,952** ever · **29,738** latest · 26,148 latest with `HOMES SOLD` |
| `FREQUENCY` / `REGION TYPE` / `LAST UPDATED` | uniform across all rows |
| MoM non-null cells | **0**. Redfin publishes no ZIP-level MoM, deliberately |
| window length | 92 d x2,857,977 · 91 x1,026,380 · 90 x733,207 · 89 x312,436 |

**Every constant derived from `171 x 24,619` is void.** `P` and `Z` are measured at S2 every
run and written to `manifest.panel`; do not carry a period count forward from any document.

### The statistics (measured 2026-09-05, shipped)

- **K = 0.5598** for `median_sale_price`; `median_dom` 1.4576; `avg_sale_to_list_ratio` 0.0749.
- **The rankable gate is `rse < 10%`, which is n >= 32** : not 30, which was only ever true at
  the dead feed's K. Derived per release as `manifest.noise.rankable_n_implied`.
  **9,456 of 25,603 reporting ZIPs (36.9%)** qualify.
- **Tier edges imply n >= 32 / 88 / 196**, not 30 / 81 / 182.
- **Selection effect:** rankable median price $394,884 vs excluded $275,953; bottom-class share
  **24.8% of thin ZIPs vs 5.5% of reliable ones** : four times the spec's estimate.
- **LISA gated (n = 9,456):** I = 0.7699 / 0.7343 / 0.6862 / 0.6363 at k = 4/8/16/32.
  `lisa_median_n_by_class` = ns 87 · HH 74 · LL 68 · LH 77 · HL 86, against the ungated
  HH 38 · ns 22 · LL 5 · LH 6 · HL 2. **Never quote the ungated figures.**
- **Forecast:** MASE 0.395 / 0.592 / 0.697 / 0.680; shipped band coverage 82.8 / 80.7 / 82.0 /
  87.9 against nominal 80. 83 origins ≈ **20 independent**.

### Geometry

- 2020 ZCTA count is **33,791** (not 33,120, the 2010 delineation). `zcta-meta.csv` has 33,771
  rows : a *derived* file, 20 short. Use 33,791 as the denominator for coverage percentages.
- `zcta-geom.csv`: **33,780 rows**, 2,058,046 B. Max lon extent **8.3966° at 99503**, which is
  83,966 at x1e4 and overflows int16 : bbox offsets must be **int32**. Post-territory-filter
  the tallest is 99701 at 2.7511°, which *fits* int16; do not let a later reader "optimise"
  latitude on the strength of that.
- **Median vertex spacing 292.9 m** over 5,624,668 segments after the 20 m simplify (p25 188.3,
  p75 472.2, p95 1,569.3). At z10 one CSS pixel is ~117 m, so the median segment is ~2.5 px.
  **Do not take the TIGER branch.**
- Sub-pixel share from true bboxes: z2 91.7% · **z3 62.1%** · **z4 31.4%** · z5 15.7% · z6 7.4%
  · z7 3.2% · z8 1.1% · z9 0.4% · z10 0.1%. Quote 62.1% (z3) and 31.4% (z4, default view).
- CRS is NAD83 geographic, not WGS84 : sub-2 m, immaterial here, but record it. The raw dataset
  bbox crosses the antimeridian (Adak AK to Guam), so any global-bbox or mean-centroid
  computation over *all* features is garbage. The territory filter drops 11 features
  (96799 + 7 Guam + 3 Northern Marianas); Puerto Rico and USVI are retained.

### Environment

- **Python 3.14 is `py -3.14`** (3.14.5); bare `python` is 3.13.5 and bare `pip` targets 3.14,
  which is how a wheel-less pin once slipped through. Use `py -3.14 -m pytest tests` and
  `py -3.14 -m pipeline` to match CI.
- Pins as shipped: `pandas==2.3.3` `requests==2.33.0` `pytest==9.1.1` `pyarrow==25.0.1`
  `numpy==2.5.2` `scipy==1.18.1` `statsmodels==0.15.0`. **K was derived under numpy 2.5.2** :
  do not bump it without refitting. Every pin needs a cp314 wheel; CI installs with
  `--only-binary=:all:` so a wheel-less pin fails immediately.
- **Do NOT add** `geopandas` / `libpysal` / `esda`. Not for wheel reasons (that claim is false)
  : because Local Moran's I is ~40 lines of numpy and is more explainable hand-written, and
  because KNN weights are right on their merits: ZCTA islands produce zero-neighbour units for
  which contiguity-based Moran's I is undefined.

### Dataset choice : CONFIRMED, do not reopen

`housing_market/monthly/all_zips.csv`. The other four ZIP-level families are `property_types`
(2.86 GB, reintroduces the aggregation bug), `zips_in_top_50_metros` (364 MB, coverage loss),
and `price_drops` / `delistings_relistings` / `contract_cancellations` (0.56-0.67 GB each, all
publishing 16 days behind `housing_market`, so a shared staleness contract would false-trip).
`housing_market/zip_lookup.csv` is 403.

Timeline, verified online: the new Data Center launched 2026-05-12, the old feed kept publishing
for three more weeks and stopped 2026-06-02 : no deprecation notice, no 404.

---

### UI/UX pass : LANDED 2026-09-12. B1-B9 all shipped; rationale in CHANGES.md.

Plan and the measurements behind it: `docs/UIUX-PLAN.md`. The batch record below is kept
only because it is the **schema-2 bench baseline**: `bench/results/uiux.json`, gitSha
bca751e, slow4g / 4x CPU / 1440x900 / 5 runs, pinned view.

  | | phase7 (schema 1) | uiux (schema 2) |
  |---|---|---|
  | LCP | 6224 ms | 6480 ms |
  | TBT | 2997 ms | 3997 ms |
  | transfer | 5.52 MB | 5.49 MB |
  | bytes to first colour | 27,780 B | 28,255 B |
  | metric switch | 564 ms (wall clock) | 40 ms (app measure) |
  | map:sourceReload | not measured | 0 |

  **THIS TABLE IS NOT A COMPARISON AND `compare.mjs` WILL REFUSE TO PRINT IT.** Three things
  moved at once: the metric set (schema 1 -> 2), the definition of `metricSwitchMs` (wall
  clock -> the app's own `map:metricSwitch` measure, which is why it drops two orders of
  magnitude), and the server (`serve.mjs` did not gzip `.u8`, so every earlier local run on
  port 4319 overstated gating bytes ~3.8x). Bytes is the only near-like-for-like row, and
  the +475 B is the manifest gaining `break_gate` and `bottom_class_share`.

  TBT drifted upward across runs within one session on this host (2804 -> 4426 in the first
  pass) while LCP stayed flat. That is host load, not the app. Treat TBT from this session
  as soft.

  Interaction rows, median of 5, as dropped frames / worst frame: pan.z4 60 / 383 ms ·
  pan.z7 49 / 200 ms · pan.z10 74 / 183 ms · zoom.in 18 / 333 ms · zoom.out 13 / 117 ms ·
  hover.sweep 54 / 267 ms · click.sidebar 3 / 267 ms · metric.cycle 55 / 633 ms ·
  search.flyTo 47 / 250 ms · toggle.autoScale 95 / 333 ms · toggle.outliers 89 / 150 ms.

  **pan.z4 and the two legend toggles are the worst rows, and are where an interaction fix
  should start.** There is no prior number for any of them, so these are the first.

### Measured facts this pass depends on : do not re-derive

- `noise.tiers` = {0: 24315, 1: 5109, 2: 3515, 3: 832}. Tier 0 is 72.0% by count and
  **78.5% of drawn land area**.
- Opacity over Positron `#FAFAF8`, lightness error in class-step units (ramp averages 14.0 L*
  per step): a=0.38 -> 3.90, 0.62 -> 2.43, 0.75 -> 1.59, 0.92 -> 0.49, 0.95 -> 0.30. No alpha
  band is both visible as uncertainty and not confusable with value. That is why opacity is
  1.0 and the channel moved.
- `classing.median_sale_price.selection_effect`: faded ZIPs median $275,953 vs $394,885
  ranked. The fade and the class assignment skew the same direction.
- Bottom-class share **before B7**: sold_above_list 74%, active_listings 70%, homes_sold 68%;
  price and time metrics 13-21%. **Those numbers are superseded : do not quote them.** As
  shipped 2026-09-12: sold_above_list 33.8%, active_listings 0.0%, homes_sold 0.0%,
  median_sale_price 10.6%, median_ppsf 12.7%, median_dom 9.1%, months_of_supply 7.1%,
  zhvi 7.3%, zhvi_yoy 0.2%.
- LISA area share: ns 80.1%, LL 13.1%, HH 5.9%, LH 0.60%, HL 0.26%. HH polygons are median
  40 km2 against LL's 153 km2, which is why only blue is visible. Moran's I at k=8 is 0.7343,
  so HH/LL largely restates the choropleth. LH+HL is 47 ZIPs. This is B8.
- **Bbox decode bug (fixed in B1, published 2026-09-12).** `geom.offsets()` multiplied by 1e4
  and `serialize` applied the declared 1e4 scale again, so the wire value was degrees x 1e8.
  Verified against the shipped `public/data/zip-data.json`: max `be - bw` is 83,966 raw, which
  at the declared 1e4 scale is **8.3966 deg** : exactly the figure `geom.py` cites for
  Anchorage 99503. `ZipTable.checkBounds` no longer has anything to log and auto-scale runs on
  real bounds.

---

## 2026-09-16: FINAL-SPEC-08-2026 deprecated

The phase `docs/FINAL-SPEC-08-2026.md` planned is complete, so the spec is retired. It stays on
the primary dev machine and stays gitignored (`docs/FINAL-SPEC*.md`), but it is no longer an
authority for anything. Where it and the code disagree, the code and `docs/METHODOLOGY.md` win.

Every live reference to it was removed: `CLAUDE.md`, `docs/METHODOLOGY.md`, and the comments,
assertion messages and log labels in the pipeline, geometry scripts, workflows and tests. The
geometry checks that printed spec acceptance codes (A1, A4, A6, A7) now print what they check
(source count, dropped list, tile size, coverage). Mentions of the spec in the entries above are
history and were left as written.

`docs/todos.md` was renamed to `docs/TODOS.md` in git to match the file on disk.

The correct local dev url is actually http://localhost:3677/ without the /Domapus/ at the end which returns 404
## 2026-09-19 : Redfin renamed AND rescaled a YoY column; the run died on a value it discards

The 2026-09-18 `update_data.yml` run failed at S2 with

    redfin_raw: 1 expected column(s) missing (schema drift): ['MEDIAN DAYS ON MARKET YOY (%)']

after downloading the whole 1.33 GB file. Redfin's 2026-08 release renamed that column to
`MEDIAN DAYS ON MARKET YOY (DAYS)` : and renamed `MEDIAN DAYS ON MARKET MOM (%)` to
`(DAYS)` with it, which went unnoticed because the MoM columns are never read.

### What was measured, on both sides

Probed the live file's first 6 MB (`Range` GET, descending by period, so that is the
2026-08-31 period) and compared against `build/panel.parquet` from the 2026-07 release:

| | 2026-07 release, `(%)` | 2026-08 release, `(DAYS)` |
|---|---|---|
| n (latest period) | 23,917 | 19,072 |
| min .. max | -654,499.14 .. 508,029.21 | -3,876 .. 7,074 |
| median absolute | 1,301.22 | 11.00 |
| values whole | no (cents present) | yes, 100% |
| DOM level max | 5,304 days | 7,100 days |

So the column was rescaled as well as renamed: `1301.22 / 100 = 13.01 days` against the new
release's 11 days. The percent-change hypothesis is dead on the range alone : a percent
change cannot reach -3,876%.

A 4 MB window from byte 300,000,000 (the 2023-06 and 2023-07 periods) shows median |YoY| of
10 and 28 days against level medians of 29 and 46, all whole numbers: **Redfin rewrote the
entire column's history on the new scale, not just the new rows.** `MONTHS OF SUPPLY YOY` is
untouched : still `(%)`, still x100, in both the newest period and 2023 (median |YoY| 60.52
against a level median of 2.10).

### The declared divisor was dead, and that is how it stayed wrong

`units.DIVIDE_BY_100 = {"median_dom_yoy", "months_of_supply_yoy"}` was applied in
`units.coerce`, called from `serialize.assemble` : and `changes.recompute` overwrites every
`<metric>_yoy` from the levels on the very next line of `__main__`. The coerced feed value
never reached the wire. Had the header simply been aliased and the divisor kept, a -6 day
change would have become -0.06 with **no observable effect at all**: no test, contract or
manifest field could see it. The old test that "proved" the /100 proved it against a frozen
fixture, so it would have kept passing while asserting something upstream no longer did.

Removed the divisor. `coerce` now maps a cell to its wire precision and nothing else.
`contracts.RANGES["median_dom_yoy"]` still guards the wire, but against a different thing:
not a forgotten division, a `recompute` that did not run.

### Criticality now follows the dependency

`units.LEVEL_HEADERS` / `YOY_HEADERS` list accepted spellings newest-first and
`units.resolve` binds each key to whichever the file has. Levels are the wire, so a missing
one raises and the message carries `difflib` near-misses from the file's own header instead
of printing 50 columns and leaving the reader to spot the rename. A missing YoY column is
recorded and written as an all-null panel column, which keeps `redfin.PANEL_COLUMNS` fixed
across releases : a column that vanishes crashes `changes` and `noise` two stages later.

Binding moved to S0, off the 1 MB probe that already had the header: 0.1 ms to bind, against
a 1.33 GB download to reach the same conclusion. Writing that check surfaced a bug in
itself : the probe's raw first line is CSV-quoted (`"LAST UPDATED"`), which `.split(",")`
does not strip and pyarrow does, so `sources.probe_header` parses it with `csv.reader`.

### The scale is derived per release, and the two drifting columns are now reconciled

`changes._derive_scale` votes the published column against our lag-12 level difference over
`SCALE_CANDIDATES = (1.0, 100.0)`, counting only ZIPs that moved more than 8x the tolerance,
and requires the winner to clear 50% and beat the runner-up 10x. Measured on the real panel
(2026-06-30 vs 2025-06-30): x1 agrees with 0.0% and x100 with 100.0% of 12,985 discriminating
ZIPs for DOM, and of 6,791 for months of supply. Simulated the 2026-08 shape by dividing the
column by 100 and the derivation flips to x1; a x7 column raises rather than snapping to the
nearest candidate.

`_reconcile` was prices only, which is why a units change in DOM was invisible to it. It now
covers `median_dom` and `months_of_supply` at the derived scale. Tolerances are measured, not
guessed: the gap is entirely the published level's own rounding, with **no revision noise at
all** : DOM's gap is exactly 0.0 or 0.5 (max 0.5000, integer level) and months-of-supply's max
is 0.0993 (a 1 dp level, so 2 x 0.05). `SCALE_TOL` is 3x those maxima; 0 of 23,660 and 0 of
22,562 ZIPs exceed it. The ratio family's numbers are unchanged by the refactor (0, 71, 1, 59
exceeded), which is the check that `_pairs` extracted the loop faithfully.

Losing every reconcilable metric now raises: one degrading is survivable, all of them means
the detector is gone.

### Fixtures

`tests/fixtures/redfin_sample_2026_08.csv` is the same real rows under the new header
generation : DOM MoM/YoY renamed to `(DAYS)` and the YoY rescaled to whole days. Both
generations are parametrised through the scale-derivation test, so the suite exercises the
alias rather than asserting a constant. Eight tests added, two removed (`DIVIDE_BY_100` and
the fixture-based /100 proof, both of which asserted things that are no longer true).

## 2026-09-19 : the workflow YAML check had never run

`scripts/check_workflows.py` returned 0 with "PyYAML not installed, skipping" when
`import yaml` failed, and nothing in `requirements.txt` pulled PyYAML in, so the CI step had
never parsed a workflow since it was added. Pinned `PyYAML==6.0.3` : the first release with
cp314 wheels, which matters because CI installs with `--only-binary=:all:` under Python 3.14
: and made the script return 1 when `CI` is set and the parser is missing. The pre-commit
hook still skips on a machine without it. Verified both paths: 6 workflows parse OK locally,
and a simulated `ImportError` under `CI=1` exits 1.

## 2026-09-19 : stale references cleared

- `manifest.assets.history` said `history/<zip3>.json`; `BUCKET_DEPTH` is 4 and the files are
  `<zip4>.json`. This one is a published string, so it would have gone out with the release.
- `pipeline/geom.py` pointed at `scripts/geometry/build_sidecar.sh`; it is `build_geometry.sh`.
- `scripts/palette/derive_ramp.mjs` line 1 said "the 7-class choropleth ramp"; `CLASSES` is 14.
- `CLAUDE.md` said the forecast has an 82-origin backtest; the published manifest says 83
  (41 calibration, 42 evaluation, stride 3, ~20 effectively independent).
- `bench/README.md` and `bench/history.mjs` pointed at `docs/ENGINEERING-LOG.md` without
  saying it is gitignored, so a public reader followed a link to nothing. Both now say it is
  local-only and point at `docs/CHANGES.md` for the decisions.

## 2026-09-20 : the 2026-08 release published; what the real run proved

Dispatched `update_data.yml` against `fix/redfin-yoy-schema-drift`
(run 35484310990). Both jobs green, and **a Deploy job did appear in the run graph** :
that is the `workflow_call` acceptance test, which CLAUDE.md warns must be checked by
looking at the graph rather than at whether the YAML parses.

Published 2026-08-31 for both feeds, gap 0 months, period age 20 days. Gate passed with
no failures and `overridden: false`. 33,771 ZIPs, 50 columns.

**The scale derivation ran on real data and got it right:**
`changes.reconciliation.feed_scale = {"median_dom": 1.0, "months_of_supply": 100.0}`,
derived on 2026-07-31 against 2025-07-31. That is the first production confirmation that
Redfin moved DOM to x1 while leaving months of supply on x100.

Reconciliation, now covering six metrics instead of four:

| metric | compared | exceeded | share | worst gap | scale |
|---|---|---|---|---|---|
| median_sale_price | 24,013 | 1 | 0.004% | 10.0 | : |
| median_ppsf | 23,960 | 68 | 0.284% | 15.64 | : |
| median_list_price | 25,672 | 4 | 0.016% | 49.92 | : |
| median_list_ppsf | 25,625 | 58 | 0.226% | 67.06 | : |
| median_dom | 23,945 | 0 | 0.000% | 1.0 | x1 |
| months_of_supply | 22,889 | 1 | 0.004% | 1.4637 | x100 |

Two numbers worth recording against the tolerances chosen from the x100 generation:

- DOM's worst gap is **1.0, not the 0.5 measured before**. Redfin now rounds the day
  difference itself, so both sides round independently rather than only ours. `SCALE_TOL`
  of 1.5 still clears it, but the margin is 1.5x rather than the 3x it was designed for.
- Months of supply threw one genuine outlier at **1.4637**, nearly 5x its 0.3 bound : a
  restated base, absorbed by the share contract (1 of 22,889 against a 1% allowance).

So the flat bounds are a rounding floor, not a ceiling; `RECONCILE_MAX_SHARE` is what
decides, and a units error moves nearly every ZIP rather than one. Comment in `changes.py`
updated to say so, because the old one cited only the x100 measurement.

`fingerprints` is populated for the first time in the published manifest
(`redfin: 8fa7ae85b761abda`, matching the local probe exactly), so the 0.2 s upstream
short-circuit is armed and a second dispatch can now acceptance-test it.
`assets.history` ships `history/<zip4>.json`.

### New, and dated: LISA hysteresis now holds 172 ZIPs

`spatial.hysteresis_held` went from 0 to **172**. These are the first real holds, so the
open bug : `spatial.run()` reads `previous` from the live snapshot and republishes the held
class, which comes back as `previous` next month : now has a deadline rather than being
theoretical. Fix before the scheduled run on 18 October or those 172 ZIPs are drawn as
outliers permanently.

### Open: main does not have the data commit

The dispatch ran against the branch, so the data commit and the gh-pages deploy both came
from `fix/redfin-yoy-schema-drift`. `main` is still at `d148d62` with the 2026-07 data,
and `deploy.yml` fires on push to main with `paths-ignore` covering only `**.md` and
`docs/**`. Until the branch is merged, **any code push to main republishes July's data over
the live August site.** Merging closes the window.

---

## 2026-09-19 : the LISA hold now expires, and five smaller todos closed

### LISA hysteresis: the hold lasts one release again

The hold exists so a ZIP whose Moran's I dips below significance for a single month is not
redrawn as ordinary and then as an outlier again : a 1.8% monthly flicker on the outlier
overlay. It did not work. `spatial.run()` read `previous` out of the LIVE snapshot, and the
published `lisa` column cannot tell a real class from a held one: both are the same integer.
So next month the held value came back as `previous`, the recomputed class was still `ns`,
and it was held again. Forever.

Nobody noticed because it had never fired: `hysteresis_held` was 0 until the 2026-08 release
published on 2026-09-20, which held 172 ZIPs. Those 172 were three weeks from becoming
permanent outliers.

The fix gives the rule a second input it can trust. `spatial` now publishes the held ZIPs as
`manifest.spatial.held` beside the existing count (~172 strings, ~1 KB against a 20 KB
manifest), `__main__` reads them back off the live manifest : already fetched for the gate,
so no extra cost : and a ZIP in that set is not eligible to be held again. The rule itself
moved out of `run()` into a pure `_apply_hysteresis(cls, zips, previous, previously_held)`,
which is what the three-release tests drive. Testing the rule rather than the statistic was
deliberate: fabricating spatial data until Moran's I produces a chosen class tests the
fabrication.

A manifest key was chosen over a wire column because a column would drag `SNAPSHOT_COLUMNS`,
`FIELD_OF` and both golden fixtures with it, for a fact no reader needs.

**Bootstrap.** The published release has the count but not the list, so `held` is absent, not
empty. Absent is treated as *unknown* and holds nothing that run : the alternative, reading it
as "nothing was held", would hold the same 172 once more and only release them in November.
The cost is that some ZIPs skip one release of damping, once.

**Does the hold earn its keep?** Kept. 172 of ~9,456 rankable ZIPs is real flicker on the one
overlay a reader is most likely to read as a finding, and the correct version is about fifteen
lines with a test. The version that ran for one release did not earn its keep; this one does.

### Also closed

- **`manifest.spatial.held`** is now an invariant row in `docs/METHODOLOGY.md` §6.
- **Legend and map disagreed for one fetch on a metric change.** `classSource` was rebuilt
  from the new metric's breaks the moment `selectedMetric` changed, while `paint` still held
  the previous metric's table until its ~27 KB fetch landed. The memo now returns null until
  `paint.metric === selectedMetric`: the painter keeps the colours already on the map and the
  legend drops its numeric labels, so nothing on screen claims a value it cannot back.
- **Export readiness could double-count a map.** In `PrintStage.createMap` the 250 ms interval
  and the 10 s fallback both incremented `loadedCount`, and the fallback was never cleared :
  so a map that reported ready while the insets were still loading was counted again ten
  seconds later and `markReady()` could fire an inset short. Each map now counts once
  (`countOnce`) and the interval clears the fallback.
- **The loading overlay called columns ZIP codes.** The worker posts column progress while
  transposing; the overlay read "N of 50 ZIP codes". Relabelled as columns.
- **`statsmodels==0.15.0` now has the test that justifies it.**
  `test_closed_form_ar1_matches_statsmodels` filters SARIMAX(1,0,0) with `trend="c"` at the
  same (mu, rho) `forecast.fit` produced and checks our closed-form geometric sum against its
  recursion at every shipped horizon. It tests the recursion, not the estimator : `fit`
  shrinks and clips rho, so only the arithmetic on top is comparable. The requirements comment
  claimed agreement with ETS(A,Ad,N), which is a different model (damped-trend ETS is
  ARIMA(1,1,2), ours is ARIMA(1,1,0) with drift); corrected to what the test does.
- **The Git LFS hooks are gone.** `.gitattributes` is empty and `git lfs ls-files` is empty,
  but `post-checkout`, `post-commit`, `post-merge` and `pre-push` still `exit 2` on any machine
  without `git-lfs`. Deleted; only the `pre-commit` hook that regenerates `tree.txt` and lints
  the workflows remains.

### Left open deliberately

**Conditional permutation still samples neighbours with replacement.** Fixing it changes every
published LISA class, and nothing available here can verify the new numbers without the 1.33 GB
feed. It stays a todo rather than an unverified change to a published statistic.

---

## 2026-09-23: audit fixes, first pass

Items from the 2026-09-22 audit that had one obvious fix. Everything below is in the working
tree; the next monthly run is the first to publish the pipeline changes.

**Pipeline**

- **Tied quantile breaks are accepted.** `classify.compute` and `fitBreaks` allow equal edges
  for the `quantile` scheme only, still refusing out-of-order edges or all-equal edges, and
  stay strict for every other scheme. `homes_sold` tied in 80 of 173 periods; the 2027-01 run
  would have failed. The class between tied edges is empty and the legend already draws it.
  Tested on both sides with a sample where 16% of ZIPs sold one home.
- **LISA uses sphere distances and draws distinct neighbours.** `_project` returns xyz on a
  sphere (chord distance orders neighbours exactly like great-circle distance); the reported
  8th-neighbour distance converts chord to km. The permutation now draws k distinct
  neighbours per ZIP, by redrawing the ~0.3% of rows with a repeat. Measured on the 2026-08
  snapshot with holds off: the projection moves 58 of 9,570 classes, the permutation fix 208.
  Changing only the seed of the OLD method moves 236, so the permutation change is within
  Monte Carlo noise and the earlier worry that it could not be verified without the feed was
  unfounded: the published snapshot carries every input `spatial.run` needs. HL outliers go
  29 -> 40, LH stays 14. Runtime at n = 9,456 is ~2 s.
- **Local source files record no fingerprint.** A `--redfin-csv` or `--zhvi-csv` run drops
  that source's upstream fingerprint, so the next scheduled run sees "changed" and rebuilds.
- **Receipts are a log.** `run()` deletes `build/*_report.json` first. CLAUDE.md no longer
  calls them a gate.
- **The S0 probe is streamed and capped at 1 MB,** so a server ignoring `Range` cannot pull
  1.33 GB into memory, and only the header and first row are decoded, so a multi-byte
  character split by the cut cannot crash S0. Same bytes hashed, so fingerprints are unchanged.
- **The coverage gate needs 2% and 100 ZIPs.** 2026-08's -1.82% on `zhvi_only` was 12 ZIPs.
- **Renamed checks that compared code with itself:** `_assert_payload_matches_records`
  (serialize) and `assert_files_match_classes` (paint). Making them read the snapshot is
  still possible; the names now say what they check.
- **Dead code:** unpainted metrics removed from `classify.SCHEMES`; `equal_anchored_100`
  removed from Python and TypeScript; `contracts.GRAINS` down to `panel`; the forecast's
  "naive is the honest thing to ship" log line now says it ships AR(1).

**Workflows**

- `deploy.yml` runs `npx vitest run` before building, so `classing.test.ts` guards production.
- `update_data.yml`: `git pull --rebase` before the data push; the history tarball is
  re-uploaded with `--clobber` when `content_changed`; `notify` also fires on a failed Deploy.
- `requirements-dev.txt` holds pytest, statsmodels and PyYAML; CI installs it, the data run
  installs `requirements.txt` only. Comments there cut from ~90 lines to one per pin.

**Map**

- **Paint path recovers from a stale manifest.** The boot script checks `r.ok` and reports
  the metric it actually fetched. On any paint failure the dashboard refetches the manifest
  with `cache: "no-cache"` and retries once; the manifest in use is kept in a ref, so a tab
  open across a release recovers on its next switch. Keeping last release's paint files was
  not needed. A switch that still fails toasts and reverts to the previous metric instead of
  leaving the old colours under the new name. Checked in the built site by forcing a 404.
- **`?metric=` is validated against `PAINTED_METRICS`.** `?metric=median_list_price` now
  opens on ZHVI labelled as ZHVI.
- **Tile errors no longer reload the site.** The map reloads only for an error before the
  style has loaded and not tied to a source.
- **The loading veil stays down once colours are on the map.**
- **The worker timeout is 120 s without the prefetch** (it then covers the download).
- **`history.ts` does not cache failures.**
- **jsPDF left the critical path.** The `pdf-export` manualChunks rule is gone; jspdf now sits
  in the lazy `ExportSidebar` chunk and `dist/index.html` preloads only the runtime, JSX
  runtime and maplibre. fflate is in the entry, where pmtiles needs it anyway.
- **prune-dist** also drops `zcta-geom.csv`, `zcta-tiny-points.geojson`, `orphans.json` and the
  pmtiles metadata (21.1 MB pruned in total).

**UI and copy**

- Methodology: DOM YoY scale change, no stale diverging-bound or legend-population claims,
  no sale-to-list classing, and no break marker (Redfin restated both histories). Tied
  quantile edges are explained.
- Sidebar "vs last year" is YoY for every row, ZHVI included.
- Comparison shows points for `percent` metrics (one decimal under 10).
- The live region is a one-line summary, not the whole panel.
- `useIsMobile` reads the width synchronously. Search zero-pads (`501` -> `00501`); the form
  id has no space. URL lat/lng at 4 dp, zoom at 2 dp. The reset button clears the view through
  the debounced writer (a `reset` flag rides on `fitBounds`' moveend), so it is not undone.
  PDF title uses the metric label. The debounce timer is cleared on unmount.
- Removed: `SponsorBanner`, `useDataWorker`'s per-load `console.log`s. `MetricSelector`'s
  label map is `PAINTED_LABELS`, no longer shadowing `lib/metrics.METRICS`. `ZipData`
  comments for `median_dom_yoy`, `f_tier` and the bbox fields corrected.

## 2026-09-23: the "just needs doing" list

**Pipeline**

- **A same-month rebuild keeps the live release's LISA holds.** `run()` read "last release" as
  whatever was published, so a `force_rebuild` of the live period released every hold and
  changed the digest over unchanged data. `spatial.hysteresis_inputs` now detects the same
  period (live `redfin.period_end` equals the build's) and re-applies exactly the live holds
  at the classes they were held at; a ZIP the fix makes significant again is not held. Over
  unchanged input this reproduces `lisa` and `held` exactly (the permutations are seeded).
  The alternative, storing last month's inputs in the manifest, was rejected: ~3,000 classes
  would add ~25 KB to a file on the critical path, for a case (a code fix that flips a class)
  where not holding is arguably right anyway.

**Map**

- **The basemap can no longer hold the map hostage.** A Carto style that fails, or has not
  produced `load` after 10 s, is replaced by a one-layer background style with Carto's glyphs;
  the ZIP layers need nothing else. This replaced the page-reload-on-style-error path
  (`scheduleReload`, `RELOAD_ATTEMPTS_KEY`), which could only ever retry the same dead style.
  Checked both paths in the browser against an unresolvable host and a non-routable IP; three
  unit tests in `MapLibreMap.test.tsx`.
- **Stale-data banner.** `stalePeriod` in `data-dates.ts`: shown when the pipeline published
  data already past `STALE_WARN_DAYS` (45) or when a viewer sees it more than 65 days after
  its period end (a healthy period is ~20 days old on release day, ~48 the day before the
  next). The header date now shows from `xl` (1280 px), not `2xl`.
- **Phones build one detail panel, not two.** The desktop `Sidebar` is not mounted under
  `isMobile`.
- **The sparkline breaks at missing periods** instead of drawing a straight line across them;
  an isolated point is a dot.
- **The hover popup follows a metric change under a still cursor.** Verified headless with a
  typeahead metric change (the pointer never leaves the map), and verified the check fails
  with the fix disabled.
- **The logo resets the map** (bare URL, full reload) and the "Housing Market Analysis"
  subtitle shows again from `sm` up.
- **`perf.ts` no longer grows without bound.** `measure` drops its start mark and keeps the
  newest 100-200 entries per name, re-creating the kept ones with their original timing.

**Interaction profile (3g), no fix landed.** New baseline at 14 classes:
`bench/results/uiux-14class.json` (same pinned conditions as `uiux.json`). CPU profiles of
pan.z4 and both legend toggles under the 4x throttle: the app's own JavaScript is under 100 ms
per interaction. The rest is MapLibre re-uploading whole-tile paint buffers after any
feature-state change (hover included) and rasterising under headless software GL. Two candidate
fixes were built and measured over 5 runs: skipping hover work while the map moves, and moving
the border's zoom fade from `line-opacity` into the colour alpha (one fewer state-dependent
buffer). Upload time in single profiles fell (outlier toggle 801 -> 31 ms), but dropped frames
did not move (pan.z4 60 -> 59, toggle.autoScale 82 -> 83, toggle.outliers 75 -> 75), so both
were reverted. The frame cost the bench sees is software rasterisation, which an app-side
change cannot reach and a real GPU may not have at all.

**PR previews (3m) were already fixed** by the stale-manifest recovery in the first audit pass:
a build whose inlined paint names are stale fails the boot fetch, refetches the live manifest
past the cache and paints. Verified by serving a build with every inlined name corrupted.

**Tests added:** `spatial.run` (gate, cluster, determinism, refusal), `history.write` (axes,
stale bucket removal, forecast fields), `noise.measure` write-back, the same-month hold,
`history.ts` (leading zero, bucket reuse, failure retry, band), `perf.ts`, `data-dates.ts`,
`HousingDashboard` (`?metric=` validation, stale manifest, metric-switch revert, fatal error).
Still untested: `run()` end to end.

## 2026-09-24: the section 1 answers

**Stopped painting `zhvi_yoy` (1a, answer B).** The metric menu never offered it, so its paint
table was built and shipped every month for nobody. `classify.PAINTED` and
`serialize.PAINTED_SHORT` lose it; with it went everything that existed only for it: the
`diverging` scheme, `DIVERGING_BOUND` and `derive_diverging_bound`, `zhvi.pooled_yoy` (a full
read of the ZHVI panel every run), the manifest's `diverging` key, and `DIVERGING_COLORS` in
`derive_ramp.mjs` / `choropleth.generated.ts`. The `zhvi_yoy` column itself stays on the wire:
the sidebar shows it as the ZHVI metric's year-over-year companion. The live manifest keeps a
`zhvi_yoy` classing entry until the next data run, so `classing.test.ts` now picks its metrics
from `PAINTED_METRICS` rather than filtering out the `diverging` scheme. The next run's digest
changes (one fewer paint table), so it publishes, and `update_data.yml` stages the old
`zhvi_yoy-*.u8` as a deletion. To bring the map back: restore the scheme from git history and
add a `painted` entry plus a two-sided legend.

**Dropped `msp_yoy_se` from the snapshot (1b, answer B).** Nothing produced it and nothing read
it. The wire goes from 50 to 49 columns. The frontend looks columns up by the names in `f`, so
this is safe in either deploy order: an old frontend on new data materializes one fewer field
nobody reads, a new frontend on old data one extra. Golden fixtures edited directly (column,
scale and the `zhvi_yoy` break/paint entries removed); `make_golden.py` needed no change.

**Phone legend shows the "no data" swatch (1g).** Nothing else was added; the outlier toggle and
methodology link stay desktop-only.

**Removed the `DATA-PIPELINE-REPORT.md` pointer from `CLAUDE.md` (1i).** The file never existed.

**Closed without code:** 1e (green up / red down stays; the arrow carries direction), 1h (3x
export works on an iPhone 15 Plus in Chrome, which runs on WebKit, the engine with the tightest
canvas memory limits). 1c (stripes over low-sample ZIPs) is deferred: the map already reads as
busy and stripes add texture on top.

**`bench/run.mjs --channel <name> --headed`.** The default launch is Playwright's headless
shell, which renders WebGL through SwiftShader (`ANGLE ... SwiftShader driver`), so every frame
number in `bench/results/` so far is a software-rendering number. System Chrome
(`--channel chrome`) reports `ANGLE (AMD, AMD Radeon(TM) Graphics ... D3D11)` on this machine
even headless. The conditions block records `channel`, `headed` and the renderer string only
when either flag is set, so default runs still compare cleanly against older results.

**The pan stutter was the software renderer (1k, answer A, closed).**
`bench/results/gpu-chrome-headed.json`: the same build and conditions as `uiux-14class.json`
(slow4g, 4x CPU throttle, 1440x900, 5 runs), system Chrome 153 with a visible window on an
integrated AMD Radeon. Medians, software -> GPU:

| Scenario | Dropped frames | Longest frame | p95 frame |
|---|---|---|---|
| pan.z4 | 60 -> 1 | 350 -> 33 ms | 300 -> 17 ms |
| pan.z7 | 48 -> 1 | 200 -> 33 ms | 150 -> 17 ms |
| pan.z10 | 73 -> 5 | 167 -> 50 ms | 67 -> 33 ms |
| hover.sweep | 63 -> 3 | 250 -> 33 ms | 183 -> 17 ms |
| toggle.autoScale | 82 -> 0 | 250 -> 17 ms | 100 -> 17 ms |
| toggle.outliers | 75 -> 1 | 133 -> 33 ms | 83 -> 17 ms |
| metric.cycle | 35 -> 22 | 483 -> 334 ms | 50 -> 33 ms |
| search.flyTo | 15 -> 11 | 1367 -> 434 ms | 283 -> 50 ms |

TBT 3562 -> 1646 ms, LCP 6668 -> 5572 ms. Panning, hovering and both legend toggles hold 60 fps
under a 4x CPU throttle on an entry-level laptop GPU. What remains is a metric switch (every
tile repaints) and a fly-to (new tiles over slow 4G), both one-off costs of an action the reader
asked for. The Chrome build differs from the headless shell too, but a version bump does not
turn 60 dropped frames into 1. The two reverted fixes from 2026-09-23 were measured in software
and stay reverted; nothing points at them now.

## 2026-09-24 (later): second round of answers

**The geometry check stopped counting dots nobody drew (1d, answer B).** `verify_coverage.mjs`
used to pass a zoom if every missing ZCTA was in `zcta-tiny-points.geojson`, a dot file the site
never loaded (`prune-dist` even stripped it from the deploy). Measured against the committed
tileset: absent at z2 567, z3 207, z4 68, z5 11, z6 1, z7+ none; the largest absent ZCTA at any
zoom is 0.118 CSS px across; of the 207 at z3, 174 have no data and none is rankable. The new
gate is `--sizes public/data/zcta-geom.csv --max-dropped-px 0.5`: at every zoom z2..z10, a ZCTA
may be absent only if its bounding box is under half a pixel there. Checked both ways: it
passes the committed tileset, fails at `--max-dropped-px 0.1` (18 ZCTAs at z2), and fails on
any absence without `--sizes`. `--cover` and `--strict-from` are gone; so are the dot file, its
mapshaper step, the lock entry and the three `geometry.yml` references. The lock records
`absent_by_zoom` and `largest_absent_px_by_zoom`. The `COVERAGE_MIN_ZOOM` comment in
`MapLibreMap.tsx` claimed z3 "guarantees every ZCTA has a polygon"; it now says what is true.

**Colour scale: National, State or Metro (1f, answer B).** Replaces "Adjust Contrast to View".
`RegionClassSource` cuts the pipeline's scheme and break gate (via `fitBreaks`) on one region's
ZIPs and applies the breaks to every ZIP, where `ViewportClassSource` classed only the ZIPs in
view and left the rest as no-data. The region is the selected ZIP's state or metro, else the
one nearest the map centre (`nearestRow`, a flat scan of the anchors); the centre is only
followed while a region scale is on, and held as names so panning inside one region does not
re-render. Fallbacks, each named in the legend: metro to state when the ZIP has no metro or the
metro cannot be cut (735 of 869 have under 14 rankable ZIPs for the price metrics), state to
the national table when the state cannot be cut (2 of 53), and national for `sold_above_list`,
whose equal-interval scheme ignores the sample. The export now takes the breaks on screen and
names the region in its key ("Zillow Home Value Index (Montana scale)"). Removed with the
viewport cut: `visibleZipRows`, `loadedZips`, and the `loaded` argument of `onMapMove`. Bench:
`toggle.autoScale` became `toggle.scale` (State, pan, National), `SCHEMA_VERSION` 2 -> 3. Checked
in the browser: "Scaled to Kansas" at the national view, California then "Los Angeles, CA" after
searching 90210, the no-metro note on 59011 (Montana), the export key, and `map:sourceReload`
still 0. Tests: seven for `RegionClassSource`/`nearestRow` in `choropleth-painter.test.ts`, four
in the new `Legend.test.tsx`, one for the export key. The desktop legend's first control sat
under a `DO NOT CHANGE TEXT` marker; replacing that control was the decision, the outlier text
under the second marker is unchanged.

**The metro forecast path is dropped (1j).** `CLAUDE.md` now says when to reopen it
(`manifest.forecast.tier_counts["0"] > 0`). No code existed to remove.

**The snapshot drops its bounding-box columns (3m).** `bw`, `bs`, `be` and `bn` fed only the
viewport cut 1f removed; they were 9.2% of the gzipped snapshot (2,669,832 -> 2,425,071 B on
the live release). The wire goes from 49 to 45 columns. Removed with them: `geom.offsets`,
`geom.assert_bbox_scale`, `ZipTable.boundsOf`/`checkBounds`, `MAX_BBOX_SPAN_DEG`, and the
golden test that rebuilt the boxes. `zcta-geom.csv` keeps its bounds: `geom._assert_boxes`
still checks each anchor sits inside its own box, and the coverage gate sizes ZCTAs from them.
Name-based column lookup makes this safe in either deploy order, as with 1b.

**Sitemap and structured data (2b, code half).** The sitemap's `lastmod` dates are removed
rather than updated: the map changes monthly and a hand-typed date goes stale the next month,
and Google ignores a `lastmod` it finds inaccurate. The JSON-LD description said "Real-time";
it says "Monthly".

**`run()` has an end-to-end test (3k).** `tests/test_run.py` drives the real driver offline on a
generated release: 60 real Denver ZCTAs with their real metadata and geometry, 16 monthly
Redfin periods and 96 ZHVI months ending last month (a committed file would trip the 120-day
age check within months). Prices follow a geographic gradient so Moran's I finds clusters, log
price noise is K / sqrt(sales) with K = 0.6 (the run fits 0.59), and every feed YoY is computed
from the published levels in the feed's own units. Four tests, 3.6 s: a first run passes every
stage and publishes; last month, this month, then this month again keeps the hold (80106) and
reproduces the digest; an unchanged upstream exits at S0 without downloading; a local Redfin
file drops only Redfin's fingerprint. Checked that the second one fails (held `[]` vs
`['80106']`) when `hysteresis_inputs` is not told the live period. A first version with
uniform random prices passed the same assertions with zero holds, which proved nothing; the
test now asserts a hold exists before comparing them.

**3l pass over the files touched today.** Scanned them for comment blocks of five or more lines
that narrate old behaviour. Trimmed to their one-line reason: five in `Legend.tsx` (legend
breaks authority, mobile tick placement, the reliability key, same-tab methodology link, the
`ToggleRow` doc), two in `PrintStage.tsx` (export classing, key tick placement), one in
`bench/scenarios.mjs`. Left alone: blocks whose history is the measurement that justifies the
code (`choropleth-painter.ts`, `build_geometry.sh`, `derive_ramp.mjs`, the bench schema notes).

## 2026-09-25: correction, 1f was misread; and the blank basemap

**CORRECTION to "Colour scale: National, State or Metro (1f)" and "The snapshot drops its
bounding-box columns (3m)" above.** The answer to 1f asked for a colour-scale choice in the
EXPORT, not a new main-map scale. Both entries are undone:

- The main map is back to "Adjust Contrast to View" (`ViewportClassSource`, `visibleZipRows`,
  `loadedZips`, `onMapMove(loaded, ...)`), restored from the commit, not rewritten.
  `RegionClassSource`, `nearestRow`, the legend's National/State/Metro control and
  `Legend.test.tsx` are gone. Bench scenario `toggle.autoScale` and `SCHEMA_VERSION` 2 are back.
- The bbox columns are back (49 wire columns, `geom.offsets`, `assert_bbox_scale`, `boundsOf`,
  `checkBounds`, the golden bounds test): the viewport cut needs them.
- What 1f actually asked for: the export's Region panel shows "Color scale" once a state or
  metro is chosen, National (default) or "This state"/"This metro". `areaBreaks` in
  `classing.ts` cuts the area with the pipeline's scheme and break gate via `fitBreaks`; the key
  says "(Denver, CO scale)"; the scale is part of the export's map-rebuild key, since its maps
  read their classes when built. An area too small to cut, or `sold_above_list`'s fixed 0-100
  scheme, keeps the national breaks with a one-line note. Checked in the browser on Denver.
  Tests: three for `areaBreaks` (gate on estimates, no gate on counts, refusals), three for the
  panel (offered only with an area, key names it, small-area note).

**The basemap went blank on slow first loads.** The 2026-09-23 fallback (a Carto style that
fails or hangs is replaced by a one-layer background) cleared its 10 s timer on the map's
`load` event. `load` also waits for the first ZIP tiles and a first draw, so a cold dev server,
a slow connection, or a tab opened in the background passed 10 s with a working basemap and
lost it for the session. The timer is now cleared on `styledata`, when the style itself has
arrived; a style that errors or never arrives still falls back. The new test ("keeps the
basemap when its style arrived but the first tiles are slow") failed before the change. Seen in
the browser pane: a 25 s first load now keeps the Carto basemap.

## 2026-09-25 (later): export panel, and a review of everything uncommitted

**CORRECTION to "2026-09-25: correction" above, two details of the export colour scale.** The
scale is no longer part of the export's map-rebuild key, and "Color scale" is no longer hidden
until an area is chosen. Both changed on purpose, below.

**Export panel.**

- "Color scale" is its own section with a palette icon and an info button. The note says what
  National and State/Metro do and that the key names the scale; Escape or a click outside
  closes it before Escape would close the dialog. At national scope the section is shown
  disabled, like Cities, so the row does not jump from three sections to four.
- Switching the scale repaints the preview in place. The maps set each ZIP's class as a
  per-ZIP value on the map (feature state) when their tiles arrive; a scale switch now re-sets
  those values on the maps already built, the way the live map repaints, instead of tearing
  down and re-downloading them. The "Rendering..." wait no longer happens on a scale switch.
  The classes are read when the tiles arrive rather than when the map is created, so a switch
  made while the preview is still loading is not lost.
- Order is Region, Color scale, Customization, File.
- Metro suggestions list bigger markets first, sized by the metro's total homes sold, after
  how early the typed text appears in the name. ZIP count was tried first and ranked
  Pittsburgh second, above Chicago and Los Angeles, because Pennsylvania cuts its metros into
  small ZIPs. Empty query now starts New York, Chicago, Dallas, Houston, Atlanta.
- On a phone the four sections sit on one row. The state picker, metro search and the notes
  take a full row under it (CSS order), and sit under their own section on desktop. Headers
  shorten to Region, Scale, Options, File below 768 px; checkbox labels are Title, Legend,
  Cities at every width. The "Unavailable at national scale" line is desktop-only, since the
  greyed checkbox says it in a 75 px column. Checked at 375 and 360 px: nothing wraps or clips,
  no sideways scroll.
- The colour-scale radios are named "National scale" and "State scale"/"Metro scale" for
  screen readers, since the Region radios already use National, State and Metro.
- Tests: disabled until an area is chosen, the info note and its Escape order, the in-place
  repaint (same map count, classes 5 and 9 become 0 and 13, button stays enabled; fails if
  the repaint is removed), bigger markets first.

**Review of every uncommitted change (2026-09-23 to now).** Read file by file. One real
regression found and fixed:

- **The reset button left a shared link's view in the URL.** 2026-09-23 routed the reset
  through the debounced URL writer, but put it after the "has the user touched the map yet"
  check. Open a link with `lat/lng/zoom`, press reset without dragging first: the map went
  national and the URL still said Denver, so a reload or a copied link went back to Denver.
  The reset is now handled before that check. Test "clears a shared link's view on reset,
  even before the map was touched" fails on the old order. Seen in the browser.

Also found, left as they are:

- `package-lock.json` moves maplibre-gl 6.10.0 to 6.11.2, lucide-react 1.46 to 1.48,
  dompurify 3.4.15 to 3.4.16 and dev-tool patches. No session in this series ran an npm
  install; `node_modules` already matches it, so every test and browser check ran on these
  versions.
- `SponsorBanner.tsx` is unused; the commented-out mount line in `HousingDashboard.tsx` is the
  owner's. Both are kept on purpose and now carry a comment telling a future edit not to
  remove them.
- `verify_coverage.mjs` had a raw line break inside a log string from a broken heredoc; now
  `\n`, same output.

Verified: 79 pytest, 163 vitest, `tsc -b` clean, lint 0 errors (4 warnings, all of kinds
already in the code), build OK, `derive_ramp.mjs` reproduces `choropleth.generated.ts`
byte for byte. Browser: basemap and choropleth load, hover popup, click opens the panel, search
"2134" opens 02134, metric switch repaints and updates the legend and URL, Adjust Contrast
re-cuts on the view, outliers toggle with their key, reset clears the URL view, phone header
fits 375 px.

---

## 2026-09-26: manual data runs

- **First dispatch (defaults) rebuilt and published, correctly.** Redfin re-uploaded the
  2026-08 file on 09-21: same size, same period, new ETag, and the download's MD5 matched the
  new ETag, so the bytes really changed. The Redfin fingerprint moved (8fa7ae85 to 114e069d),
  S0 did not exit, and the run published `a353e0e` (digest 59202f30) with Deploy. This also
  shipped the three pipeline commits made after the 09-20 release, so no `force_rebuild` run
  was needed.
- **Second dispatch (defaults) took the early exit.** "Upstream unchanged", nothing downloaded,
  Deploy skipped, 38 s end to end. Closes the old TODO 2a.
- The dispatch input descriptions in `update_data.yml` were cut to one line each; the
  rationale moved to YAML comments.

## 2026-09-27: end-to-end review and dead-code cleanup

- Recorded prioritized findings and reproductions in `REVIEW-2026-09-27.md`, covering
  release consistency, ingestion and calendar arithmetic, forecasting, browser loading,
  charts, accessibility, mobile gestures, export failures, and performance measurement.
  Behavioral fixes remain in `TODOS.md`; the static architecture should be retained.
- Removed unused CSS/Tailwind tokens and utilities, an obsolete palette, an ineffective
  body font descriptor, a dead dimension constant, unused validator arguments, write-only
  sheet fields, and the unused export `getElement` method and its test. Shortened historical
  comments while preserving wire-format contracts and performance rationale.
- Kept the intentionally unused sponsor component, deferred reliability plumbing,
  generated files, and committed geometry. Preserved pre-existing workflow/doc changes.
- Verified after cleanup: 79 pytest, 162 vitest, TypeScript and build pass; lint 0 errors,
  4 existing warnings. Python ran on installed 3.13.5, not CI's 3.14. No dependencies changed.
- Browser checks covered desktop/mobile, PNG/PDF, regional scale, keyboard focus,
  snapshot failure, invalid latitude, missing Zillow history, delayed color loading,
  and export style failure. The switch timer reported 22.6 ms for a 2,216 ms request.
- Local diagnostics and screenshots remain under ignored `build/review-2026-09-27/`.
  No data was published and no commit was created.

## 2026-09-28: review findings fixed and verified

- Completed the 15 review fixes, preserving the static architecture and independent paint loading.
- Added complete release identity, deterministic immutable archives, deploy hash verification, and versioned snapshot/history paths with browser consistency checks. Probe-only changes now persist.
- Corrected local-input handling, monthly calendar checks, forecast origin-specific tiers, and calibration/evaluation separation. Existing-panel backtest: 80 origins, 25,819 ZIPs, 87.03% measured 12-month coverage for an 80% target; model error below no-change at all horizons.
- Added visible detail/export failures and retries, capture deadlines, required inset checks, and fixed capture configuration. Corrected coordinates, missing chart-series fallback, mobile dates/gestures, and native dialog focus handling.
- Metric timing now ends after rendering. A 1.8-second injected request measured 1.934 seconds. Methodology loads no map assets; build stages only deployable files. Removed unsupported local deploy scripts.
- Visual checks caught and fixed a lazy-CSS ordering regression that collapsed the export map container. National and California previews now have valid dimensions; regenerated national PNG was visually checked.
- Verified: 83 pytest, 185 vitest, Node staging test, TypeScript/build, six workflow checks, lint with zero errors and four existing warnings. Python used installed 3.13.5. Final Vite build: 5.6 seconds (2.7 seconds staging), a local disk timing rather than a controlled benchmark.
- Chrome passed PNG/PDF downloads, capture control locking, state selection, focus containment/restoration, export/detail retries, invalid coordinates, mobile date/sheet controls, and canvas dimension checks.
- Updated project instructions, methodology reference, local walkthrough, and review status. Removed completed work from TODOS. Diagnostics remain in ignored build/review-2026-09-28/. No commit, production data rebuild, or deployment was performed.

- Final load-path check added deadlines to the two boot requests as well as the snapshot prefetch. Two executable boot-script regressions verify mixed paint filenames and stalled requests, bringing the frontend total to 187.
- The final build after the boot-request deadline change passed in 6.52 seconds, with 3.4 seconds of staging. The temporary verification server was stopped.

## 2026-09-28: dependency refresh

- Ran npm update within existing package.json ranges; 16 installed packages changed, including typescript-eslint 8.71.0, browserslist 4.29.2, caniuse-lite, earcut, and tldts.
- Installed npm 11.4.2 and bundled npm 10.9.2 failed internally with edgesOut. A current npm 11 client run through npm exec completed successfully without changing the global installation.
- Verified 187 frontend tests, production build, full lint (zero errors, four existing warnings), Node staging test, and six workflow checks. npm reported zero vulnerabilities.
- Kept dependency changes separate from review-fix commit 2921e4f. User requested retaining ignored review diagnostics for reproducibility.

## 2026-10-21: isolate sparse Redfin price failures without weakening release gates

- The October 18 run stopped on seven price cells in four ZIPs. Price bounds were
  treated as an all-or-nothing feed contract even though isolated nominal prices
  already occurred in historical data.
- `redfin.ingest` now applies the existing four price bounds before saving the panel
  or extracting the latest rows. Out-of-range and non-finite prices and their feed
  YoY become null. Other metrics and ZIPs remain intact; changes, noise estimates,
  map classes, and history consume the cleaned values.
- More than 0.1% invalid observations in any price metric/month still fails the run.
  The denominator excludes missing inputs and counts span CSV batches. Snapshot
  ranges, reconciliation, and the publication diff gate are unchanged.
- The S2 receipt retains counts and original samples for every affected month.
  The manifest publishes totals and latest-period samples only, keeping historical
  diagnostics off the site's initial download.
- Verified all 116 Python tests, including 33 new cases covering the exact reported
  prices, historical bases, chart gaps, paint bytes, non-finite values, boundary
  rates, missing inputs, batch splitting, and widespread corruption. Local runtime:
  Python 3.13.5 / Arrow 19.0.1; production uses the repository's pinned Python 3.14
  environment. Sandbox temp failures were resolved using temporary paths in build.
- Applied the cleanup to every row of the cached March 2012-July 2026 panel:
  1,252 omissions across 523 metric/month groups; all rows preserved. Worst observed
  rate: 8/24,563, or 0.033%. Evidence: `build/price-quality-cached-report.json` and
  `build/price-range-review.py`. Removed the temporary test directories.
- Local HEAD matched GitHub main at `3d140e4` before edits. Preserved the unrelated
  README and concurrent package-lock edits. No commit or deployment was made.
- Full live-data verification completed successfully in `build/price-quality-review`,
  using Redfin and Zillow fingerprints matching the failed October 18 run. All
  stages and the unmodified diff gate passed: 33,771 snapshot ZIPs, eight paint
  tables, 6,086 history buckets, and release archives. The feed contained 1,317
  quarantined historical/current price cells, exactly seven in September 2026.
  Verified that the reported ZIPs have null prices and changes, gaps in history,
  and zero paint bytes for missing prices. The run log and stage receipts remain
  available; the raw Redfin download was automatically removed after ingestion.

## 2026-10-21: actionable todo closeout

- Shortened historical comments in the pipeline files already touched by the price
  fix. Kept the reasons beside the code: fixed panel schema, one wire rounding
  step, local-input fingerprints, expiring spatial holds, and digest-based publication.
  Their detailed history remains in this log and AGENTS.md. The old difference-column
  comment measured raw x100 extremes of +/-654,499 days and +/-35,608 months on
  July 31, 2026; the code retains the native-unit bounds.
- Corrected the todos' standing-rules link from CLAUDE.md to AGENTS.md.
- Added an offline full-pipeline regression proving an override reason reaches both
  the gate receipt and manifest verbatim, including whitespace, quotes, a newline,
  a backslash, and shell-like text. All five pipeline-driver tests pass. The real
  monthly release still uses its normal gate, with no override.
- Published root `robots.txt` in `jasperwchen/jasperwchen.github.io`, commit
  `2b8d5c37aaa44601ee1ab68197804e7d7e31582f`, declaring the Domapus sitemap. The
  Pages configuration serves main from the repository root.
- The user chose to retain verification diagnostics before committing. Unrelated
  README/package-lock changes remain outside this work. Striping and its dependent
  fade-code cleanup remain explicitly deferred.


## 2026-10-22: CAC narration and recording guide

Added docs/CAC-NARRATION.txt and docs/CAC-RECORDING-GUIDE.md for a demo-led submission under three minutes. Verified the 30024/30041 comparison against the committed snapshot and checked the 2026 video requirements. The guide distinguishes caption analysis from visual review and notes that original submission-cut provenance remains unverified. No application code changed; a browser recording rehearsal was not performed.


## 2026-10-22: Revised CAC demo sequence

Updated narration and recording guide to use verified 30004/30009 data, a Zillow opening, Homes Sold and optional local contrast demonstration, no methodology page, and a branded closing-slide specification. Added sourced OBS/Clipchamp recording guidance. Narration is 354 words. No slide artifact or browser rehearsal was produced.


## 2026-10-22: Pipeline video slide

Created CAC-PIPELINE.svg and a visually inspected 3840x2160 PNG using documented first-color byte measurements. Added user-reported January 2026 analytics to narration with views replacing sessions; analytics were not independently verified.

## 2026-10-23: todo verification completed without committing

- Confirmed local HEAD and remote main both point to `753c1c5` before further edits.
  The prior commit/push/dispatch attempt was never executed because automatic approval
  review hit its usage limit. The user now explicitly requests no commits.
- Verified HTTP 200 for `https://jasperwchen.github.io/robots.txt`, with the correct
  Domapus sitemap declaration, and for the sitemap itself, which lists the home and
  methodology pages. Removed the completed sitemap todo.
- Verified 117 Python tests and all six workflow files. The test report is retained
  at `build/todo-closeout-20261023/pytest.xml`. The earlier full-data verification
  remains in `build/price-quality-review`; no new data download was needed.
- Removed the completed comment-cleanup todo and preserved its ongoing practice in
  AGENTS.md. Corrected the deployment description to include both direct main pushes
  and workflow calls from the data run.
- Left publication pending the user's permission to commit. Striping and the dependent
  fade-code cleanup remain deferred. Preserved unrelated Legend and CAC edits and all
  requested diagnostics. No commit, push, workflow dispatch, or deployment was performed
  during this continuation.

## 2026-10-23: remove road layers before rendering (local, not deployed)

The production map showed white roads over the ZIP colors, especially at closer zooms.
The old filter hid only source layers named transportation and transportation_name;
CARTO's current style uses roads, and road_path_areas comes from landuse. The filter
also ran after map loading instead of before style installation.

The main map and export maps now share a style transform that removes those source
layers and transportation layer-name families before MapLibre installs the style.
This covers road labels, bridges, tunnels, rail and path areas, including layers whose
minimum zoom would hide the problem at the national view. Water, boundaries, place
labels and ZIP layers remain. No extra download or wait for housing data was introduced.
Filtering before installation was chosen over another late visibility update so roads
cannot flash while the initial style loads. Existing fallback behavior remains tested.

The regression failed against the old implementation. All 189 frontend tests and the
production build passed after the fix; export assertions cover every preview map.
Chrome installed the current 95-layer provider style with 56 transportation layers
removed and 39 layers retained. At zooms 3, 8 and 12, no road layers remained and no map
errors were reported. Evidence: build/map-road-fix/browser-style-report.json and the
test/build logs beside it. These changes remain uncommitted and are not on production.

### CAC ending slide (2026-10-23)
Created docs/CAC-ENDING.svg and its 3840 x 2160 PNG with the existing vector logo, Wei Jasper Chen, and the site URL. Updated the recording guide.

Corrected the ending-slide logo by restoring the original evenodd fill rule. Regenerated and visually checked the 4K PNG; the lower-left section is hollow.

## 2026-10-25: keep ZIP details, outline, and URL in agreement

The orange selection outline blended into the housing color ramp and followed the last
search rather than the detail panel. Map clicks now move a cyan-blue outline with a white
edge to the panel's primary ZIP. Search only moves the camera; comparison searches keep the
primary outline and shared URL. Resetting the map view keeps the open ZIP selected.

Closing either desktop details or the mobile sheet clears the selected ZIP, camera search
target, comparison state, and URL ZIP. Delayed viewport writes now merge with the latest URL
rather than the URL captured when a pan ended, which could restore a closed or previous ZIP.
The initial URL is read on each dashboard mount, so returning from methodology cannot reopen
a ZIP closed earlier. Unknown or malformed shared ZIPs are removed after details load.

The search field selects its text on focus and click. Failed or premature searches preserve
the current selection. Successful searches use the dashboard's own increasing camera trigger;
this avoids a collision between URL initialization and the first repeated search.

Chrome checks covered actual map clicks, search replacement, keyboard focus, failed searches,
reset, a delayed pan followed by close, reload, mobile dismissal, and touch text selection.
No ZIP paint properties were rewritten. Screenshots and the repeatable check are in
build/zip-selection/. All 202 tests in the full frontend run passed, followed by all 17 dashboard
tests after adding the remount regression. The production build and TypeScript passed; lint
has no errors and only existing unrelated warnings.

## 2026-10-25: export compass and presentation updates

Export previews and PNG/PDF output share a north arrow drawn with the export palette, so
orientation is visible in downloaded maps. The header consistently says "Data through:"
and the export scale help now gives short National and Local/State/Metro descriptions.
Updated the help-text assertion to follow that copy; all 46 export tests pass.

The dependency lock advances MapLibre to 6.16.0 and its vector-tile encoder to 4.3.3.
The production build and lint pass, with only existing unrelated lint warnings. Earlier
documentation edits consolidate the change history, remove completed todos, and document
the pipeline's price-quality handling. Ignored verification scripts and screenshots remain
local. ZIP highlighting and search fixes are committed separately.

## 2026-10-29: audit follow-through (mobile, fade cleanup, gate, a11y)

Closed the deferred striping/fade todos without restoring opacity fade: feature-state no
longer writes `rel`, `FADE_EXEMPT` left the client, and the legend shows the rankable share
plus implied sales instead. Paint bytes still carry the reliability nibble for snapshot
agreement; `fade_exempt` in the inventory stays for digest stability.

Mobile legend now has LISA, empty-class note, and methodology; metric/search stay available
while the detail sheet is open; the sheet keeps its last ZIP body until `onExited` after the
close animation. Map clicks before the snapshot lands toast the same "still loading" copy as
search. Diff gate fails closed when `zip-data.json` exists but cannot decode (override still
allowed with a reason). Invalid `?metric=` is rewritten to the fallback; ErrorBoundary uses
`role="alert"`, focus move, and theme tokens.

Verified: 204 vitest, 75 pytest (gate + pipeline). No data republish.

## 2026-11-01: accepted October audit fixes

Implemented AUD-01/02/03/04/05/07/09/10 locally. The user rejected AUD-06 (mobile
empty-class legend) and AUD-08 (export basemap credits); neither was implemented.
The implementation decisions and verification are recorded below.

The publication gate now rejects protected price metrics with no usable overlapping
comparisons. Decoding also rejects incomplete or misaligned baseline columns and invalid
scales, routing them through the existing fail-closed and written-override behavior.
A genuine first publication still skips comparison. Remote downloads must match the
probe's ETag, byte length and prefix hash so the published source identity describes
the input actually processed. Multipart ETags remain opaque. Skip-probe now requires
both local CSVs; mixed-input integration tests preserve remote fingerprints only for
remote inputs. An undetermined DOM/MOS feed scale now warns with its reason and
comparison count instead of being buried under successful checks of other metrics.

Mobile details use a nonmodal portal because a native modal makes visible background
controls inert. The sheet reserves space above the bottom controls, including after
returning from export, which remains modal. Comparison labels have their own row on
phones. Normal close restores opener focus before the portal disappears, while leaving
focus already moved to search alone. Browser navigation restores metric, ZIP and camera;
internal pan writes stay separate, and external navigation cancels stale delayed writes.
Essential ZIP-source failures show an error and retry; individual ZIP and background
tile errors remain recoverable so one failed tile does not hide a working housing map.

Verification: 213 frontend tests and 150 Python 3.14 tests pass. Chrome exercised
320/390px comparisons, native 200% browser zoom, focus/Escape, core controls and direct
map comparison, export return, Back/Forward, failed geometry and retry, and ten blocked
background tiles without a housing-layer error. Production build passes; lint has zero
errors and four existing warnings. Documentation now describes current palette, byte and
field-mapping contracts and fresh-checkout history restoration. No data republish or
deployment. Physical iOS/Safari and screen-reader acceptance were not performed.

## 2026-11-08: mobile controls, collapsible legend, metro search

The phone reset-view button had drifted below the zoom stack at a different size. It was
an absolutely positioned sibling with a hard-coded `top` (134 px on phones) and its own
40 px size, while the zoom buttons rendered at 29 px: the mobile 40 px rule used the same
one-class selector as maplibre-gl.css, which loads later and won. The button is now
portaled from React into the NavigationControl's own container as the group's fourth
button, and the mobile rule uses two classes so all four buttons are 40 px. Its centring
is inline because maplibre-gl.css sets `display: block` on control buttons above a
Tailwind class. Measured at 375 px wide: zoom in, zoom out, compass and reset all 40x40
in one group with no gap, icon 11 px from each edge.

The mobile legend collapses to its title, and drops the reliability share and
methodology link (desktop keeps both).

Search accepts metro names on every device. The metro list comes from the snapshot's
`me` column, ranked by homes sold like the export picker. Outlining the metro's outer edge
needed a boundary we do not publish. Rejected: highlighting every member ZIP (draws every
interior border), dissolving `querySourceFeatures` geometry in the browser (only loaded
tiles, tile-clipped pieces, a polygon library), and a pipeline-built metro outline file
(new artifact and pipeline stage for one highlight). Chosen: stroke each member ZIP's edge,
then repaint those ZIPs' own fill on top with the same constant paint expression, opacity
driven by a `metro` feature-state. Interior edges are covered from both sides; outer
edges keep their outside half. Antialiasing is off on the mask because partial-alpha edges
let a sliver of the stroke through every seam. No `setPaintProperty`, so the
`map:sourceReload` tripwire is unaffected. Checked on Denver (138 ZIPs) at desktop width
and San Jose at 375 px: outer edge only, no interior seams, camera fits the metro.

Verification: 215 frontend tests pass, `tsc -b` clean, lint has no new warnings.
Not deployed.

## 2026-11-14: usage events, embed mode, landing pages, README numbers, write-up drafts

**Usage events.** The site already loaded Tag Manager but sent only `app_error`, so there was
no way to tell which metrics, searches or entry points people use. `track` pushes named
events to `dataLayer` and clears every key it does not set: the data layer keeps a key's last
value, so without the clear a `zip_select` after a `metric_change` reported the earlier
metric. Checked in the dev server by reading `window.dataLayer` after each interaction:
`map_first_colour`, ZIP and metro `search` (hit and miss), `zip_select` with method `search`,
`auto_scale_toggle`, `metric_change`, and one `embed_view` per embedded frame. Forwarding to
GA4 is a Tag Manager change, listed in TODOS 2a.

**Embed mode.** `?embed=1` strips the chrome so other sites can iframe the map, with a credit
chip that links back. At phone-width frames the legend sits top-left, so the chip moves to the
bottom; the first try at `bottom-3` covered the OSM/CARTO attribution, which the licence
requires, so it sits above it (chip bottom 360 px, attribution top 366 px in a 600x400 frame).
Checked at 600x400, 1000x520 and 375x600 iframes, and the top bar with the extra button at
800 px wide. `isEmbed`/`embedCode` moved to `src/lib/embed.ts` so the component file only
exports components.

**Landing pages.** Search Console showed near-zero impressions because the site had two
indexable pages. `scripts/build-pages.mjs` writes one static page per metro (568, those with at
least 10 ZIPs that have data, out of 869) and per state (51), plus a generated sitemap, from
the Vite build so the base path matches PR previews. Decisions: no metro-wide median (a median
of ZIP medians is not the metro's median); ranked lists only among rankable ZIPs; no per-ZIP
pages (Zillow and Redfin own those searches); real files rather than routes, so no 404 bounce.
Run as a Vite plugin hook rather than a separate step in `npm run build`, because the preview
workflow calls `vite build` directly with its own `--base`. Adds about 9 MB to `dist/`
(218 MB total against the 300 MB guard). Checked: Denver page at desktop and 375 px (no
horizontal scroll, embedded map loads), Georgia state page.

**README.** "How it works" section with the pipeline diagram and measured figures, re-read
from `manifest.json` and `bench/results/`. The first-version bench ran 3 times, not 5, and the
caption says so.

**Write-ups.** Four drafts in `docs/posts/`: the paint table, the 14-class count, the publish
digest, and the Redfin column rename.

Verification: 219 frontend tests (4 new) and 6 node tests pass, `tsc -b` clean, lint has no new
warnings, production build succeeds. Not deployed.

## 2026-11-17: audit follow-through (map freeze, data-run retries, workflow guards)

From `docs/audit-2026-11-16.md`: P0, O1, O2, O3, S4, C1, C2, and S3 because C2's URL test
fails without it. X1 (consent before Tag Manager) was rejected. Items that depend on the custom
domain wait for it. The rest are ranked at the top of the audit file.

**The map froze on load and on every metric switch (P0).** The metro search added three
layers (halo, line, mask) to the ZIP source, next to the selection halo and the border, and all
five read feature-state. MapLibre re-evaluates every feature-state layer on a source for each
feature whose state changed, whichever key changed, so writing ~33,000 classes paid for five
layers that draw nothing most of the time. Fix: those layers read a second source on the same
tileset, `zips-hl`, where hover, selection and metro flags are written. The plain ZIP border
stays on `zips` with constant paint; the selected and hovered strokes moved to a new
`zips-highlight` layer above it. The mask needs the class of the metro's members, so those few
hundred are copied to `zips-hl` whenever the metro or the class source changes.

The second source first fetched every tile again: +1.34 MB and +7 requests on a cold load,
because the browser did not serve the repeated range requests from cache. `shareTileFetches`
in `pmtiles-protocol.ts` now gives concurrent requests for one tile URL one fetch, keeps a
finished tile shareable for 5 s, hands each caller its own copy (MapLibre transfers the buffer
to a worker, which detaches it), and aborts only when every caller has aborted. The first
version copied only an `ArrayBuffer`, but pmtiles answers with a `Uint8Array`, so both sources
got one buffer: the second found it detached, every `zips-hl` tile at the view's zoom errored,
and MapLibre fell back to z3 parents. The bench still showed +1.0 MB and 53 requests, which is
how it surfaced; the test now transfers one caller's buffer and reads the other. Rejected: a
filter-driven highlight on one source, because `setFilter` reloads the source's tiles, which is
the cost the paint table exists to avoid.

Measured with real Chrome headless at 4x CPU (`--channel chrome`; Playwright 1.65's headless
shell was not installed, which is audit item P4). `verify-choropleth.mjs`, two runs each:
median metric switch 3.1-4.2 s before, 0.29-0.39 s after; longest task 4.1 s before,
0.19-0.24 s after. `bench/run.mjs`, three cold loads each on slow 4G at 4x CPU: total blocking time 7,013 ms to 1,286 ms, longest task 4,890 ms to 388 ms, metric switch 1,828 ms to 494 ms; transfer (5.09 MB) and request count (41) unchanged, first paint unchanged. The before and after files are `bench/results/p0-before.json` and
`p0-after.json`. The verify script now switches three metrics and fails a median switch or
longest task over 250 ms per unit of CPU throttle; a MapLibreMap test fails if a layer on
`zips` reads any state but `k`.

**Data run retries (O1).** The 2026-09 and 2026-10 scheduled runs both failed on the 18th
from real upstream changes and waited about a week for a manual dispatch after the fix. The
schedule is now daily from the 18th to the 28th. An unchanged feed exits after the 0.2 s probe.
A persistent failure comments on the standing failure issue once a night.

**Workflow guards (O2, O3).** The two third-party actions that hold a write token are pinned
to the commit their tag pointed at. `check_workflows.py` fails on `inputs.` or `github.event.`
inside a `run:` block; `preview.yml`'s PR number moved to `env:` to comply.

**Structured data (S4).** The `Dataset` node claimed the repo's Apache licence for Redfin and
Zillow data. Removed from `index.html`; landing pages describe themselves as a `WebPage`.

**Shared links redirected (S3, C2).** React Router writes the basename itself as the URL of
`/`, so `/Domapus` produced `/Domapus?zip=...`, which GitHub Pages 301s. The basename keeps
Vite's trailing slash. A bare `/Domapus` no longer matches a route, but GitHub Pages redirects
it before the app loads and the bench server 404s it, so nothing reaches the app that way.

**Test gaps (C2).** New tests: the address the app writes (fails on the old basename), the
landing-page ranking (extremes of rankable ZIPs, ordered, disjoint), and the shared tile
fetch. `tests/conftest.py` stops pytest on a Python other than `.python-version`: this
machine's `python` is 3.13 and had been passing for 3.14. All 150 pass on 3.14.

**One rules file (C1).** The rules live in `CLAUDE.md`; `AGENTS.md` is one line pointing to
it, so the two 508-line copies cannot drift. (First done the other way round, `CLAUDE.md` as an
`@AGENTS.md` import; reversed on request.)

Verification: 229 frontend tests (10 new), 7 node tests and 150 pipeline tests on 3.14 pass; `tsc -b` clean; lint unchanged at 4 old warnings; production build succeeds; `check_workflows.py` passes and fails a planted `${{ inputs.x }}`. Real-Chrome screenshots of a Denver metro search with a selected and hovered ZIP match the old build pixel for pixel by eye, and after a metric switch the mask classes on `zips-hl` equal the fill classes on `zips`. Not deployed.

## 2026-11-17 (later): six quick audit fixes

The six items ranked as easy and obvious in `docs/audit-2026-11-16.md`: P4, S1, M2, U4, U1, U3.
Also, `AGENTS.md` is now the pointer and `CLAUDE.md` holds the rules.

**Methodology page returned 404 (S1).** GitHub Pages has no rewrite, so `/methodology` was
served `404.html`, which bounced people to the app but told crawlers the page does not exist.
The build now writes `methodology/index.html`: the app shell with the page's own title,
canonical and `og:url`. The boot script already skipped the map's data there; a test pins that
regex so the copy cannot start fetching the map. The URL with the slash is the one that file
answers, so the sitemap, landing-page footers, in-app links and the runtime canonical moved to
`methodology/`. Checked in headless Chrome: status 200, methodology headings render, no paint,
snapshot or tile requests, and the in-app link lands on `/Domapus/methodology/?metric=zhvi`.

**Landing-page lists ranked noise (M2).** They now rank by ZHVI YoY ("Home values rising and
falling fastest"). The `rel >= 1` gate stays, which the audit's fix did not say: ZHVI for
low-sales ZIPs is wider (1st to 99th percentile -12% to +16%, against -6% to +10% for rankable
ZIPs), and without the gate Denver's top five were four rural ZIPs led by 80832 at +6.7%.
Denver now opens with 80209 and 80206 at +1.9%.

**Stale chunks after a deploy (U4).** `reloadOnStaleChunk` reloads once on
`vite:preloadError`. Confirmed in the built bundle that a failed lazy import dispatches the
event. A second failure within 60 s, or session storage that throws, falls through to the
error boundary rather than risking a reload loop.

**Phone deep link hid the ZIP number (U1).** Not a layout bug: the panel focuses its heading
on open, and focusing scrolled the half-open sheet's overflow-hidden body by 24 px, sliding
the heading under the "Expand details" control. `focus({ preventScroll: true })` fixes it;
measured at 375 x 812, heading top 756 px against control bottom 744 px, focus kept.

**Embed named no data source (U3).** The chip adds "Data: Zillow" or "Data: Redfin". The
longest label left 20 px at 375 px, so the metric name now truncates first; at 300 px the
source stays visible with no horizontal scroll.

**Bench README (P4).** Says to reinstall the headless shell after a Playwright bump, or use
`--channel chrome`.

Verification: 233 frontend tests (4 new), 8 node tests pass, `tsc -b` clean, lint unchanged at
4 old warnings, production build writes the methodology shell. Not deployed.

## 2026-11-18: Redfin brought back IS SEASONALLY ADJUSTED

The scheduled 2026-11 run stopped at ingest: `IS SEASONALLY ADJUSTED` was back in the
header, and its absence was a contract because a second value would mean two rows per
(ZIP, period). The file also grew from 1.33 GB to 2.04 GB, which looked like exactly that.
It was not. The header went from 50 to 87 columns (new share-at-list, age-of-inventory,
over-60-days and off-market-in-one-week families), and 88,484 rows sampled from 120 ranges
spread over the whole file, 2012 to 2026, held only `"false"` with no repeated ZIP-period.

The column moved from `CONSTANTS_ABSENT` to `OPTIONAL_CONSTANTS`: read when present,
required to hold only `"false"`, dropped before the panel. A `"true"` row stops the run at
ingest with the column named, ahead of the generic uniqueness check after the panel is
written. `PROPERTY TYPE` stays forbidden.

The same release renamed `MONTHS OF SUPPLY YOY (%)` to `(MONTHS)` and changed it from
x100 to a plain difference, as days on market did in 2026-08. The new spelling is listed
first; `_derive_scale` measured `months_of_supply=x1` on the full file.

## 2026-11-20: grey arrows inside sampling noise, a hub page for the landing pages, the lockfile

**Changes inside sampling noise are drawn grey (audit M1, todo 1d).** The panel showed every
sale-price and days-on-market change as a green or red arrow. On the 2026-11 release 92.1%
of sale-price changes and 91.9% of days-on-market changes are inside two standard errors of
zero, so the colour claimed a direction the sample cannot support. This reverses decision 1b
of 2026-09-24 (drop `msp_yoy_se`) in substance, though not its mechanism: no column was
added. `msp_rse` and `dom_rse` are already K / sqrt(n) on the wire, and the year-ago sample
is n / (1 + `homes_sold_yoy`), so the error of the log change is
rse * sqrt(2 + homes_sold_yoy) in the browser (`src/lib/change-noise.ts`). Without a
year-ago count it assumes equal samples. The comparison view applies the same test to the
gap between two ZIPs, sqrt(rse_a^2 + rse_b^2).

Grey keeps the triangle, so the direction is still visible; the tooltip and screen-reader
text give the band. Rejected: an asterisk (72% of ZIPs are tier 0, so it would mark most
values, and its absence on unmodelled metrics would read as "checked"), and hiding the
change (loses the direction a reader may still want). Every other metric keeps its colour
because there is no noise model for it. One paragraph on the methodology page explains grey.

**Hub page and internal links to the landing pages (audit S2).** Nothing linked to the 631
landing pages; only the sitemap reached them. `places/` lists every state and its metros.
The top bar has a Places link at every width, every landing page's breadcrumb and footer
link to the hub, and the detail panel's metro name links to that metro's page. The panel
learns which metros have pages from `metroPageSlugs`, the same selection that writes them,
inlined by `vite.config.ts` as `VITE_METRO_PAGES`. The list is 6.5 KB gzipped; inlined into
the top bar or panel it landed in the first-paint `Index` chunk (+15%), so it is its own
module (`src/lib/metro-pages.ts`) loaded when the first panel opens.

**Deploy and CI had failed on every push since 2026-11-18.** The dependency update of
2026-11-17 wrote `package-lock.json` with npm 11, which left out `@emnapi/core` and
`@emnapi/runtime` 2.0.0-beta.2, dependencies of Rolldown's optional wasm32 binding. CI runs
Node 20 and npm 10, whose `npm ci` refuses a lockfile missing them; npm 11 accepts it, so it
passed locally. Regenerating with `npx npm@10 install --package-lock-only` adds the two
entries and both npm versions accept the result. So the landing pages, the map-freeze fix
and the 2026-11 data commit were not live.

**Audit S6 measured and left; M3 gets one methodology sentence; M4 needs nothing.** See
`docs/METHODOLOGY.md` section 11.

## 2026-11-21: one top bar, embed moves into export, the map kept behind methodology

**One top bar on every page.** The methodology page, the export screen and the 631 static
landing pages now carry the map's header with the same four buttons (Map, Methodology,
Places, GitHub), the current one marked. The landing pages are plain HTML, so
`scripts/build-pages.mjs` copies the markup and the app's light palette; they used to follow
the system dark mode, which the app itself never had. Export used to cover the whole screen
with no way out but Cancel; its Map button now closes it in place.

**Embed left the top bar for the export panel.** It is a way of publishing the map, which is
what export is for, and the top bar had no room to spare at the widths where labels show.

**Landing-page copy.** The summary now leads with the totals ("a total of 205 ZIP codes with
housing data, 204 of them with Redfin sales data") and states the ZHVI comparison as a span
of months rather than "over the year to". "Open the full map" opens a new tab: most readers
arrive from search, and the page they were reading should survive the click. The hub got a
search ranked by homes sold, the export's ranking, because ZIP count ranks Pittsburgh above
Chicago.

**The map stays mounted behind methodology.** Going back used to be a full reload. The data
came from the browser cache (0 bytes transferred, measured), but the startup repeated: ZIP
table, worker, map, tiles. Now the map is mounted once and hidden; the return is a
client-side link measured at 10 ms with no requests, the open ZIP panel and camera intact.
Hiding with `visibility` alone leaked: MapLibre's CSS sets the open attribution box back to
visible and its controls back to `pointer-events: auto`, so the attribution showed and was
clickable over the document. Opacity, a negative z-index and `inert` cannot be overridden
by a child. Static landing pages cannot share this; their return is a page load by nature.

**Workflows moved from Node 20 to Node 24.** The 2026-11-18 CI break came back with the next
`npm update`: npm 11 again wrote a lockfile without `@emnapi/core` and `@emnapi/runtime`, which
npm 10's `npm ci` refuses. Listing the two in `package.json` was rejected because it would pin
a beta of a dependency nothing imports, which goes stale the next time Rolldown bumps it.
Node 24 ships npm 11, so CI now reads the lockfile with the same npm that writes it locally;
Node 20 was also past end of life. A clean `npm ci` of the current lockfile on Node 24 passes.

**Correction, 2026-11-25: that fix did not hold.** The Node 24 check ran locally on npm
11.6.2; setup-node gave CI Node 24.22 with npm 11.19.1, which refuses the same lockfile, so
CI and Deploy failed on the push of 20ae69e2 and the top bar work was not live. "Node 24"
names a moving npm on both sides. `packageManager` now pins npm 11.19.1, every workflow
installs it before `npm ci`, and the pre-commit hook dry-runs `npm ci` with it on any commit
that stages `package.json` or `package-lock.json`, failing with the regenerate command. The
check takes about 2 seconds and needs the network the first time it fetches that npm.

**Top bar and phone panel follow-ups, 2026-11-21.** Each page's top bar now omits its own
button (the places hub drops Places; metro and state pages keep it as the way up), and the
subtitle is fixed at "Housing Market Analysis" everywhere, so `TopBarShell` no longer takes a
`subtitle`. On phones the ZIP panel is layered above the metric and search controls instead of
stopping above them, and starting a comparison with no second ZIP drops it to peek height so
the map can be tapped to pick one.

## 2026-12-07: performance plan, and its four no-risk items

A performance plan, kept outside the repository, measured cold load, metric switches and the data run on an M4
with real Chrome and ranked the fixes. The headline: on slow 4G the map is fully coloured at
19.2 s and hover works at 25.2 s, because ZIP tiles wait behind the basemap and the 2.65 MB
snapshot shares the line. That reordering is open work (TODOS 3a); the plan has the
evidence, the rejected options (coarser tiles drop 139 to 499 ZIPs from the national view)
and the ChatGPT cross-check.

Done now, because each was known-correct and needed no measurement to choose:

- **Stale colours after an early metric switch.** Before the snapshot lands, a paint-table
  source lists only ZIPs with data for the new metric, so the painter never rewrote ZIPs that
  had data under the old one. Switching zhvi to median sale price left 3,713 ZIPs in the old
  colour, months of supply 4,589, until the snapshot arrived (25 s on slow 4G). The painter
  now writes no-data (`k = -1`) for every ZIP it last coloured that the new source does not
  list, inside the same frame budget. Tested in `choropleth-painter.test.ts`.
- **Colour tables are kept in memory by their content-hashed filename**, seeded with the boot
  table, and all of them start downloading when either metric menu opens. Most of a switch
  was this download (74 of 133 ms on 5 Mbit/s, 284 of 376 ms on slow 4G). Not prefetched at
  load: about 190 KB would cost visitors who never switch about a second of slow-4G
  bandwidth. A failed or short download is dropped from the cache so the existing
  stale-manifest retry still refetches.
- **History starts on ZIP selection.** The detail panel calls `loadHistory` itself, so the
  index downloads alongside the lazy chart code instead of after it.
- **The data run caches pip downloads** (`cache: pip`, as CI already did). Install was 23 s
  of the 148 s release run and most of every 30 to 38 s nightly no-change run.

## 2026-12-08: ZIP tiles load with the basemap, and the browser's data comes in packs

The rest of that performance plan. Measured in real Chrome on an M4, local static
server, national or Atlanta view, median of 3 runs:

| | Before | Load order only | Load order + packs |
|---|---:|---:|---:|
| Slow 4G (1.6 Mbit/s, 4x CPU): first ZIP colour | ~20 s | 6.1 s | 3.9 s |
| Slow 4G: all ZIPs in view coloured | 19.2 s | 17.4 s | 13.0 s |
| Slow 4G: hover ready | 25.2 s | 25.1 s | 18.1 s |
| 5 Mbit/s: first ZIP colour | ~6 s | 2.0 s | 1.3 s |
| 5 Mbit/s: all coloured | 6.2 s | 5.6 s | 4.2 s |
| 5 Mbit/s: hover ready | 8.1 s | 8.1 s | 5.8 s |

**Load order.** The ZIP sources and layers were added in MapLibre's `load` event, which waits
for the basemap style and every basemap tile, so ZIP tiles started at 9.2 s on slow 4G. They
are now added at `style.load`. The painter's `isStyleLoaded()` gate (false until every tile of
every source settles) is gone: feature state written before a tile loads is applied when it
loads, so the map colours tile by tile instead of all at once at the end. The painted callback
(loading veil, `map_first_colour`, switch timing) now waits for a render with the `zips`
source loaded; without that it fired at 3.4 s, before any ZIP tile existed. A basemap
fallback after the ZIP layers exist reinstalls them with a fresh painter and replays the
colours. The map route chunk and maplibre are modulepreloaded (not on methodology). The
tileset reader reuses the first 16 KB for the first leaf directory instead of re-requesting
bytes 906-9906. Checked in Chrome with Carto blocked and with ZIP deep links.

**Packs.** The 2.65 MB snapshot shared the slow line with the tiles and hover waited for all
of it. The build (`stage-public.mjs`, and the dev server) now cuts it into packs beside the
snapshot under `data/releases/<id>/`: core (ZIP list, place names, anchors, bounds,
coverage, reliability, outliers; 795 KB gzipped), one per painted metric (70 to 225 KB) and
detail (729 KB). `f_h12`, `f_sigma` and `f_tier` (137 KB) were never read and go in none.
Cutting at build time keeps the pipeline, `zip-data.json`, the release digest, the archives
and the goldens unchanged. Core and the current metric (992 KB for zhvi) start when the
view is fully coloured, on a ZIP link, search, map click, export or auto-scale, or after
15 s; the rest follow. A value whose pack has not arrived shows a placeholder, never "no
data"; auto-scale waits for its metric's pack and export for all of them. A failed or
mismatched pack (a PR preview reading production data from before packs) falls back to the
full snapshot, checked in Chrome. With everything loaded the detail panel is identical to
the old build.

**Data run.** `python -m pipeline.probe` runs the upstream check after installing only
`requests`; the full install and run happen only when upstream moved or `force_rebuild` is
set. `PipelineError` moved to `pipeline/errors.py` so the probe imports no pyarrow. Expected
nightly no-change runs: about 34 s to about 8 s, not yet measured on Actions.

`test_reported_october_failure_is_safe_through_history_and_changes` started failing on
2026-12-07 because its fixed October fixture passed the 120-day freshness limit; it now
lifts the limit, since freshness has its own tests.

## 2026-12-13: every PR and push to main is benchmarked against its parent

The harness only ran by hand, so a regression was found when someone thought to look.
`bench.yml` now builds the before commit (the PR's base, or the previous main) and the
after commit on one runner, benchmarks both, and reports: one PR comment edited in place on
each push, or the run summary on main, where a failed check is the email.

**Same harness, same runner.** The after checkout's `serve.mjs` and `run.mjs` measure both
builds. Running each commit's own harness would make a harness change read as an app change,
and the schema guard in `compare.mjs` would refuse the pair outright after a bump. Each
commit still builds with its own scripts and restores its own release history through
`npm run data:sync`, because the build refuses to run without it.

**A change counts only past a noise floor.** `compare.mjs` used to call anything over 1%
faster or SLOWER, on medians of a few runs, and called a smaller download "faster". Each
row now carries a floor and a word for its kind: 10% or 50 ms for timings, exact for bytes
before first colour and requests (identical across all 10 runs of `perf-2026-12.json`),
2 KB for transfer (it moved by 95 B across those runs), 25% or 5 MB for heap (see the
noise check below). The headline judges speed only on LCP, first and all ZIP
colour, hover ready, TBT and metric switch; the rest stay in the table. `--check` fails on a
judged row slower past its floor, any growth in bytes before first colour, source reloads
above 0, or an invalid result. Transfer growth is reported, not failed: features add bytes.

**Three runs each, interaction suite kept.** One local run in the headless shell took about
111 s (333 s for a warm-up and two runs), most of it in the interaction suite, so five runs
per side is 22 minutes of benchmarking at the local rate, before GitHub's slower machines. The two runs agreed
within 0.5% (LCP 3320 and 3312 ms, all ZIP colour 13115 and 13135 ms, TBT 2701 and
2723 ms), so three is enough. The suite stays because metric switch and the source-reload
invariant come from it; the frame counts it prints are software rendering and are not judged.

Forks and Dependabot get a read-only token, so they get the run summary and no comment.

**Noise check on GitHub.** The PR that added this (#98) runs identical app code on both
sides, so its comment is pure runner noise. Every judged row stayed within 2.4% (TBT 7973
and 7780 ms, all ZIP colour 16235 and 16205 ms, metric switch 149 and 146 ms), bytes before
first colour, requests and source reloads were identical, and transfer moved by under 2 KB.
Heap after interaction moved 18.7% (56.9 and 46.3 MB), past the first 10% or 2 MB heap
floor, so that floor rose to 25% or 5 MB; heap is not judged, only labelled. LoAF blocking
moved 7.4%, inside its floor. The job took 38 minutes, 37.5 of them benchmarking: about
4.7 minutes per load against 1.85 locally, nearly all in the interaction suite.

## 2026-12-23: the code cut by 22%, with behaviour unchanged

The goal was half the code with everything working at least as well. It went from 26,260 to
20,484 lines (845,502 to 661,639 characters without whitespace). Half was not reachable without
dropping features or checks: the site and the pipeline alone are about 11,600 of the lines that
remain, and half was 13,130.

**What was removed.** Logic written twice, plumbing that existed only because of how a file was
split, wrappers used once, and code a library already provides. `verify_coverage.mjs` had its own
PMTiles directory and vector-tile decoder; it now uses `pmtiles`, `pbf` and `@mapbox/vector-tile`,
which became declared dev dependencies instead of arriving through MapLibre. `@turf/bbox` and
`@turf/helpers` had no importers left. Five one-use shadcn wrappers became the Radix components
they rendered. State names moved to `src/lib/states.ts`, shared by the app and the page builder:
importing them from `map/utils` had split off an extra 3 KB chunk and added a request.

**Comments went from 3,417 to 1,286 lines.** A script listed every removed comment whose numbers
survived nowhere else in the code or docs. The useful ones were put back in shorter form beside
the code they explain.

**What was left alone on purpose.** Workflow files lost only comments, because they cannot be run
here. The metro pickers keep separate event handlers, screen and print keep separate drawing code,
and the page builder keeps its own snapshot reader (47 ms against 64 ms for the shared one). In
each case one shared version needed flags to serve two callers, or was slower.

**How sameness was checked.** The original test files ran against the new code, not only the
rewritten ones. The full pipeline ran on old and new code side by side on the same UTC day, since
its output depends on the date: 6,112 files, all identical, same release id. All 634 landing pages
are byte-identical. A scripted walk through the screens compared text, addresses, events, map
colours and pixels.

**Speed did not change.** Nine loads of each build in alternating blocks on Chrome, medians old to
new: first ZIP colour 5,305 to 5,273 ms, all ZIPs 14,354 to 14,327 ms, blocking time 121 to 116 ms,
49 requests and 0 source reloads on both. Heap at load read 21.9 to 23.3 MB, inside its 5 MB
noise floor. An earlier run with all the old loads first showed the
new build dropping more frames on metric changes (20 against 9); alternating the order gave 5
against 6, so that was the machine, not the code.

**A bug the walk found, present before this work.** On a slow device a ZIP search could lose the
ZIP from the address, so a copied link opened the wrong view. The router commits an address change
as a low-priority update; an ordinary render before that commit copied the old address back into
`useUrlState`, and the delayed viewport write then saved over the new one. With the CPU slowed 6x
the old build lost the ZIP in 2 of 5 searches, and at 20x in 5 of 5. The reference now follows the
router's committed address only: 0 of 10. `url-writer.test.tsx` forces that render order.

**A second pass looked for losses, not sameness.** Every string, number, style rule, listener, error
and pipeline check in the old code was matched to the new code. 71 more screens covered failed
downloads, odd addresses, keyboard use, dragging the phone sheet, window widths and history. The new
code was then broken on purpose, one place at a time, and both the original and the shortened tests
ran on each of the 321 breaks: both caught the same 147, and neither caught one the other missed. One lost
check came back: `spatial.run` pairs ZIPs with classes using `strict=True`, because the old indexed
loop failed on a length mismatch and a plain `zip` would leave ZIPs unclassified without a word.

**A second old bug: the map stayed grey after a lost graphics context.** When a browser drops the
context and gives it back (a laptop waking, a phone tab returning), MapLibre restores the sources
and layers but not feature state, which holds every ZIP's colour, the selection and the metro
outline. The `style.load` handler returned early because the ZIP source already existed. It now
builds a new painter as it does for the fallback base map, and the map matches a fresh load.

## 2026-12-23: the audit fixes

Two audits on December 21 (kept local) found places where the site told visitors
something wrong or incomplete. Jasper approved the list except the phone map credits and the
"33,000+ ZIP codes" wording.

**Louisiana: publish and say so, do not block.** Redfin has shipped blank rows for the whole state
since the November release, and the count-based checks passed it because they counted rows. The audit
proposed stopping the release. Jasper chose to publish everything else with a notice, because the
other states should not wait on one. Coverage now counts values. A state Zillow covers and Redfin
does not is left out of the comparison, named in the manifest, and named on its ZIPs and pages.

**The grey rule went the other way from the audit.** The audit wanted the two-standard-error test
extended to homes sold and listings. Measured, that test already greyed 91% of sale-price changes, and
would have greyed about 93% of homes-sold changes, which hides the trend the map exists to show.
Jasper's rule: grey only the strictly untrustworthy, and never most of a metric. The new test is
fewer than 3 sales or listings, now or a year ago. It greys 20.3% of sale-price changes, 14% of active
listings and 6.5% of list prices. The margin of error stays in print, and a value from one or two sales
reads "very uncertain".

**Odd values are shown and never used.** The three examples in the audit each came from one sale.
Deleting them would hide what Redfin published; using them stretches color breaks and changes.
They become null at ingest and travel separately for display, grey with an exclamation mark. The limits sit above
everything seen in ZIPs with three or more sales.

**Outliers need neighbours nearby.** Pahoa, HI was compared across 228 km. ZIPs whose 8th neighbour is
over 50 km away are no longer tested, though they still count as neighbours for others. On the
September 2026 file that leaves 8,214 tested and 1,128 not. The published count of significant ZIPs
now leaves out last month's holds; it had included 145.

**Forecast.** The backtest skipped its newest valid starting date through an off-by-one. The chart now
prints how often the 80% range held (88% at one year) instead of implying it holds 80% of the time, and says why a ZIP has no forecast.
The metro forecast stays closed.

**Search covers cities, counties, states, ZIP+4 and addresses.** The names were already in the
snapshot, so this costs no download: the index takes 34 ms once, then about 2 ms per search. Matches
start at a word, because matching inside words made "dc" find Edcouch, TX. A search made before the
data arrives is held and run. Failed searches that could be an address are not sent to analytics.

**Comparison, chart and phone.** The compared ZIP has an outline and lives in the address. Differences
are written out ("11 days shorter"). The chart has 1-year, 5-year and full ranges and works from the
keyboard. On phones a selected ZIP is centred above the sheet, and the legend folds while the sheet
is open: centring alone left the ZIP under the legend.

**Local pages.** Rising and Falling were one sorted list cut at both ends, so 107 pages listed rising
ZIPs under Falling. Frames opened two times too close because the page builder assumed 256-pixel
tiles; pages now send the area's bounds and the map fits them. Pages open with the answer, and the 40
metros with the most homes sold have their own share image. Visit counts would have been the better
way to pick them, but there is no access to them from the repository. The home page has real text for readers without
JavaScript; a normal load showed it in 0 frames.

**Methodology page.** Rewritten from about 520 lines to about 330 in short, plain sections: sources, definitions,
colors, small samples, forecast, outliers, revisions, limitations. It gained metric definitions, which
visitors had nowhere to look up, and lost tables only a statistician would use (K by lag and by
sample size, Bonferroni, Moran's I by neighbour count). Those stay in the manifest and in `docs/METHODOLOGY.md`. The "Low" row no longer
counts the 8,913 ZIPs that have no sale price.

**Upkeep.** The workflow check needed PyYAML and skipped itself without it, so it never ran on the Mac.
It is now `scripts/check-workflows.mjs`, on `js-yaml` from the lockfile. Deploy runs the page tests.
The scheduled run on the 28th fails if either source is still a month behind, which opens the usual
issue. County names in `zcta-meta.csv` are the official ones, so nothing adds "County" to a parish.

**Speed.** Three loads of each build on Chrome, slow 4G, 4x CPU: first ZIP color 5,070 and 5,078 ms, all ZIPs
14,119 and 14,130 ms, 49 requests, 33,991 bytes before first color and 0 source reloads on both. Largest
paint fell from 4,180 to 1,544 ms only because the home page's text now shows after 1 s on a slow
connection; the map is not faster. Replacing that text moved layout shift from 0.003 to 0.036, under the 0.1 limit for
"good".

**Export.** The logo, the name and "Housing Market Analysis" sit at the top right, on the same two lines as
the title, and link to the site in the preview and the PDF. They replace "Built by Domapus" in the
footer. The header row stays when the title is off, so an exported map always names its source. The embed section
says that what it copies is HTML.

**Messages were hidden on the export screen.** Export opens as a dialog in the browser's top layer, which
covers and blocks the rest of the page, so "copied", "Export complete" and "Export failed" had all been
drawn underneath it. Toasts now draw inside the open dialog (`openModal` in `modal-context.ts`), and a
test checks it.

**Audits and the to-do list left the repository.** `docs/` is ignored except this file and
`METHODOLOGY.md`, so a new audit or plan stays local without anyone remembering to exclude it.

**Smaller changes.** The metric reads "Typical Home Value (ZHVI)", and the metric menu and the phone legend
grew to fit it. Trackpad zoom is about 1.5 times the MapLibre default: the same pinch moved the map 0.66 zoom
levels against 0.43, and the same swipe 1.01 against 0.67. A mouse wheel is unchanged (0.54). The legend's help
opens on click like the export's; both use `HelpNote`, and the tooltip package is gone.
