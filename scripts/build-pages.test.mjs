import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boundsOf, buildPages, homeShell, methodologyShell, metroPageSlugs, previewShell, sitemap, slugify, MIN_METRO_ZIPS,
} from "./build-pages.mjs";
import { readFileSync } from "node:fs";

const S = -2147483648;

// n ZIPs in metro "Denver, CO" plus one small metro and one ZIP with no metro.
function fixture(n) {
  const z = Array.from({ length: n + 3 }, (_, i) => String(80000 + i));
  const constant = (value) => z.map(() => value);
  const cols = {
    st: constant(1), ci: constant(0),
    me: [...Array(n).fill(0), 1, 1, S],
    lat: constant(3970000), lng: constant(-10500000),
    bw: constant(-100), bs: constant(-100), be: constant(100), bn: constant(100),
    zhvi: z.map((_, i) => 500000 + i * 1000), zhvi_yoy: z.map((_, i) => i % 2 ? 250 : -100),
    msp: constant(600000), msp_yoy: z.map((_, i) => i * 10),
    dom: constant(30), rel: constant(1), hs: constant(5),
  };
  return {
    f: Object.keys(cols), d: Object.values(cols), z, null_sentinel: S,
    dicts: { st: ["AL", "CO"], ci: ["Denver"], me: ["Denver, CO", "Tiny <Town>, CO"] },
    scales: { lat: 100000, lng: 100000, bw: 10000, bs: 10000, be: 10000, bn: 10000, zhvi_yoy: 100, msp_yoy: 100 },
    period_end: "2026-09-30", zhvi_month: "2026-09-30", built_utc: "2026-10-24T00:00:00Z",
  };
}

const manifest = { generated_utc: "2026-10-24T00:00:00Z" };
const pagesFor = (n, base = "/b/") => buildPages(fixture(n), manifest, base);
const htmlOf = (pages, path = "metro/denver-co/") => pages.find((p) => p.path === path).html;

test("slugs drop accents and punctuation", () => {
  for (const [name, slug] of [
    ["Denver, CO", "denver-co"], ["Mayagüez, PR", "mayaguez-pr"], ["Winston-Salem, NC", "winston-salem-nc"],
  ]) assert.equal(slugify(name), slug);
});

test("threshold pages, hub navigation and panel slugs agree", () => {
  const snap = fixture(MIN_METRO_ZIPS);
  const { pages, metros } = buildPages(snap, manifest, "/Domapus/");
  assert.deepEqual(metros.map((m) => m.name), ["Denver, CO"]);
  assert.deepEqual(pages.map((p) => p.path), ["metro/denver-co/", "state/co/", "places/"]);
  const preview = buildPages(snap, manifest, "/b/");
  const hub = htmlOf(preview.pages, "places/");
  for (const p of preview.pages.filter((x) => x.path !== "places/")) {
    assert.ok(hub.includes(`href="/b/${p.path}"`), p.path);
    assert.match(p.html, /<p class="crumbs"><a href="\/b\/">Domapus<\/a> \/ <a href="\/b\/places\/">All places<\/a>/);
    assert.ok(p.html.includes('<footer>') && p.html.includes('href="/b/places/">All states and metros'));
  }
  assert.deepEqual(metroPageSlugs(snap), Object.fromEntries(preview.metros.map((m) => [m.name, m.slug])));
  assert.deepEqual(metroPageSlugs(snap), { "Denver, CO": "denver-co" });
});

test("a metro page names the place, links home, ranks reliable ZIPs and escapes text", () => {
  const html = htmlOf(pagesFor(12, "/base/").pages);
  for (const pattern of [
    /<title>Denver, CO housing market by ZIP code, September 2026 \| Domapus<\/title>/,
    /<link rel="canonical" href="https:\/\/jasperwchen.github.io\/base\/metro\/denver-co\/">/,
    /href="\/base\/state\/co\/"/,
    /src="\/base\/\?embed=1&amp;metric=zhvi&amp;bounds=-105\.01,39\.69,-104\.99,39\.71"/,
    /<h3>Rising<\/h3><ol><li><a href="\/base\/\?zip=80001&amp;metric=zhvi"/,
    /<p class="lede">Home values rose in 6 Denver-area ZIP codes and fell in 6 over the past year\. Median sale prices are available in 12 ZIP codes for the three months ending September 2026\./,
    /<meta name="twitter:card" content="summary_large_image">/,
    /<a class="cta" href="[^"]+" target="_blank" rel="noopener">Open the full map<\/a>/,
  ]) assert.match(html, pattern);
  assert.doesNotMatch(html, /<Town>/);
});

test("the sitemap lists the app routes and every page with the release date", () => {
  const xml = sitemap([{ path: "state/co/" }], "2026-10-24", "https://x.io", "/D/");
  assert.match(xml, /<loc>https:\/\/x.io\/D\/<\/loc><lastmod>2026-10-24<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/x.io\/D\/methodology\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/x.io\/D\/state\/co\/<\/loc>/);
});

test("the map is given the area's outer edges, not a guessed zoom", () => {
  const box = { bw: -0.5, bs: -0.5, be: 0.5, bn: 0.5 };
  assert.equal(boundsOf([{ lat: 39.7, lng: -105, ...box }, { lat: 41, lng: -104, ...box }]), "-105.5,39.2,-103.5,41.5");
  assert.equal(boundsOf([{ lat: null, lng: null }]), null);
});

test("every heading on the published pages matches the ZIPs under it", () => {
  const read = (file) => JSON.parse(readFileSync(`public/data/${file}.json`, "utf8"));
  const { pages } = buildPages(read("zip-data"), read("manifest"), "/b/");
  let ranked = 0;
  for (const { path, html } of pages) {
    const side = (h) => html.split(`<h3>${h}</h3>`)[1]?.split("</div>")[0];
    if (!side("Rising")) continue;
    ranked++;
    assert.doesNotMatch(side("Rising"), /class="dn"/, `${path} lists a falling ZIP under Rising`);
    assert.doesNotMatch(side("Falling"), /class="up"/, `${path} lists a rising ZIP under Falling`);
    assert.doesNotMatch(side("Rising") + side("Falling"), /[^\d]0\.0%/, `${path} ranks a ZIP that did not move`);
    assert.match(side("Rising"), /<li>|No ZIPs rose this year/);
    assert.match(side("Falling"), /<li>|No ZIPs fell this year/);
  }
  assert.ok(ranked > 100, `${ranked} pages have rankings`);
});

test("the answer leads, in the direction most ZIPs moved", () => {
  const lede = (yoy, extra) => {
    const snap = fixture(12);
    snap.d[snap.f.indexOf("zhvi_yoy")].forEach((_, i, a) => { a[i] = yoy(i); });
    if (extra?.noSales) snap.d[snap.f.indexOf("msp")].fill(S);
    const html = htmlOf(buildPages(snap, { ...manifest, ...extra?.manifest }, "/b/").pages);
    return html.match(/<p class="lede">([^<]*)/)[1];
  };
  assert.match(lede((i) => i < 9 ? -100 : 100), /^Home values fell in 9 of 12 Denver-area ZIP codes over the past year\./);
  assert.match(lede(() => 100), /^Home values rose in all 12 Denver-area/);
  assert.equal(lede(() => 100, { noSales: true, manifest: { coverage: { no_sales_states: ["CO"] } } }),
    "Home values rose in all 12 Denver-area ZIP codes over the past year. Redfin does not currently publish sales data for Colorado.");
});

test("a row without a home value opens on its sale price, and an odd number is marked", () => {
  const snap = fixture(12);
  snap.d[snap.f.indexOf("zhvi")][2] = S;
  snap.d[snap.f.indexOf("dom")][2] = S;
  const html = htmlOf(buildPages(snap, { ...manifest, redfin: { odd_values: { median_dom: { 80002: 6916 } } } }, "/b/").pages);
  assert.match(html, /\?zip=80002&amp;metric=median_sale_price">80002/);
  assert.match(html, /\?zip=80003">80003/);
  assert.match(html, /class="odd"[^>]*>6,916 !</);
});

test("a preview build is hidden from search and analytics", () => {
  const base = "/Domapus/pr-preview/pr-7/";
  for (const html of [htmlOf(buildPages(fixture(12), manifest, base).pages), previewShell(readFileSync("index.html", "utf8"))]) {
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(html, /googletagmanager\.com\/(gtm|ns)/);
  }
  assert.match(htmlOf(pagesFor(12).pages), /googletagmanager\.com\/gtm/);
});

test("the home page has a heading and links before any script runs", () => {
  const html = homeShell(readFileSync("index.html", "utf8"), "/Domapus/", buildPages(fixture(12), manifest, "/Domapus/").states);
  const root = html.split('<div id="root">')[1];
  assert.match(root, /<h1>U\.S\. housing market by ZIP code<\/h1>/);
  assert.match(root, /href="\/Domapus\/state\/co\/">Colorado/);
});

test("the ranked lists are the extremes of the rankable ZIPs, in order, and never overlap", () => {
  const snap = fixture(20);
  const col = (name) => snap.d[snap.f.indexOf(name)];
  // A shuffled order, an unrankable ZIP at each extreme, and one rankable ZIP with no change.
  col("zhvi_yoy").forEach((_, i, a) => { a[i] = ((i * 7) % 23) * 100 - 1100; });
  for (const [i, yoy] of [[3, 99_900], [4, -99_900]]) {
    col("rel")[i] = 0;
    col("zhvi_yoy")[i] = yoy;
  }
  col("zhvi_yoy")[5] = S;
  // Sale-price change must not steer the order.
  col("msp_yoy").forEach((_, i, a) => { a[i] = i * 1000; });
  const html = htmlOf(buildPages(snap, manifest, "/b/").pages);
  const listed = (h) => [...html.split(`<h3>${h}</h3>`)[1].split("</ol>")[0].matchAll(/zip=(\d+)/g)].map((m) => m[1]);
  const rising = listed("Rising");
  const falling = listed("Falling");

  const yoy = new Map(snap.z.map((z, i) => [z, col("zhvi_yoy")[i]]));
  const rankable = snap.z.filter((z, i) => i < 20 && col("rel")[i] >= 1 && col("zhvi_yoy")[i] !== S)
    .sort((a, b) => yoy.get(b) - yoy.get(a) || a.localeCompare(b));
  assert.deepEqual(rising, rankable.filter((z) => yoy.get(z) > 0).slice(0, 5));
  assert.deepEqual(falling, rankable.filter((z) => yoy.get(z) < 0).slice(-5).reverse());
  assert.ok(!rising.some((z) => falling.includes(z)));
  assert.ok(![...rising, ...falling].some((z) => ["80003", "80004", "80005"].includes(z)));
});

test("the methodology shell is the app shell with the page's own title and canonical", () => {
  const shell = readFileSync("index.html", "utf8").replace("</head>",
    '  <link rel="modulepreload" href="/Domapus/assets/Index-123.js" data-map-preload>\n' +
    '  <link rel="modulepreload" href="/Domapus/assets/maplibre-456.js" data-map-preload>\n' +
    '  <link rel="modulepreload" href="/Domapus/assets/shared-789.js">\n</head>');
  const html = methodologyShell(shell, "/Domapus/");
  assert.match(html, /<title>Methodology \| Domapus<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/jasperwchen.github.io\/Domapus\/methodology\/"/);
  assert.match(html, /<meta property="og:url" content="https:\/\/jasperwchen.github.io\/Domapus\/methodology\/"/);
  assert.doesNotMatch(html, /Interactive map showing|"@type":"WebApplication","name":"Domapus","url":"[^"]*","applicationCategory"/);
  assert.equal(html.match(/Where Domapus gets its housing data/g).length, 5);
  // The boot script must still recognise the path, or the page fetches the map's data.
  assert.ok(html.includes("var mapless = /\\/methodology\\/?$/.test(location.pathname);"));
  assert.doesNotMatch(html, /data-map-preload|\/assets\/(Index|maplibre)-/);
  assert.match(html, /\/assets\/shared-789\.js/);
});
