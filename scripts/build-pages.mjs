import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { STATE_NAMES } from "../src/lib/states.ts";

export const SITE_ORIGIN = "https://jasperwchen.github.io";
// A metro page needs this many ZIPs with data. Fewer reads as filler to a search engine.
export const MIN_METRO_ZIPS = 10;
// Ranked lists need enough reliably sampled ZIPs for five up and five down without overlap.
const MIN_RANKED = 10;

export function slugify(name) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const monthLabel = (iso) => iso
  ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
  : "";

const usd = (v) => v == null ? "" : `$${Math.round(v).toLocaleString("en-US")}`;
const pct = (v) => {
  if (v == null) return "";
  const t = `${Math.abs(v).toFixed(1)}%`;
  if (t === "0.0%") return t;
  return v > 0 ? `<span class="up">&#9650; ${t}</span>` : `<span class="dn">&#9660; ${t}</span>`;
};

/** The snapshot's columns decoded into one plain object per ZIP. Wire format: src/lib/snapshot.ts. */
export function decodeSnapshot(snap) {
  const names = [
    "st", "ci", "me", "lat", "lng", "bw", "bs", "be", "bn",
    "zhvi", "zhvi_yoy", "msp", "msp_yoy", "dom", "rel", "hs",
  ];
  const columns = names.map((name) => {
    const j = snap.f.indexOf(name);
    if (j < 0) throw new Error(`snapshot has no ${name} column`);
    return [name, snap.d[j], snap.scales[name] ?? 1, snap.dicts[name]];
  });
  return snap.z.map((zip, i) => {
    const row = { zip };
    for (const [name, values, scale, dict] of columns) {
      const raw = values[i];
      if (raw === snap.null_sentinel) row[name] = null;
      else row[name] = dict ? dict[raw] ?? null : raw / scale;
    }
    return row;
  });
}

const hasData = (r) => r.zhvi != null || r.msp != null;

/** The ZIPs' outer edges as west,south,east,north, for the map to fit at whatever size it gets. */
export function boundsOf(rows) {
  const edges = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rows) {
    if (r.lat == null || r.lng == null) continue;
    edges[0] = Math.min(edges[0], r.lng + (r.bw ?? 0));
    edges[1] = Math.min(edges[1], r.lat + (r.bs ?? 0));
    edges[2] = Math.max(edges[2], r.lng + (r.be ?? 0));
    edges[3] = Math.max(edges[3], r.lat + (r.bn ?? 0));
  }
  return Number.isFinite(edges[0]) ? edges.map((v) => +v.toFixed(3)).join(",") : null;
}

// Sale-price changes rank noise; ZHVI still needs the rel >= 1 sample gate.
function ranked(rows) {
  const ok = rows.filter((r) => r.rel >= 1 && r.zhvi_yoy != null);
  if (ok.length < MIN_RANKED) return null;
  ok.sort((a, b) => b.zhvi_yoy - a.zhvi_yoy || a.zip.localeCompare(b.zip));
  // Split by the direction the page prints: the bottom five of a rising market are still rising,
  // and "0.0%" belongs in neither list.
  const tenths = (r) => Math.round(r.zhvi_yoy * 10);
  return {
    rising: ok.filter((r) => tenths(r) > 0).slice(0, 5),
    falling: ok.filter((r) => tenths(r) < 0).slice(-5).reverse(),
    n: ok.length,
  };
}

const mostCommon = (values) => {
  const n = new Map();
  for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
};

/** The metros that get a page. The app's panel links from this same list (vite.config.ts). */
function selectMetros(rows) {
  const metroRows = Map.groupBy(rows.filter((r) => r.me), (r) => r.me);
  const metros = [...metroRows]
    .filter(([, zs]) => zs.length >= MIN_METRO_ZIPS)
    .map(([name, zs]) => ({
      name, slug: slugify(name), rows: zs,
      adjective: `${name.split(",")[0]}-area`,
      state: mostCommon(zs.map((r) => r.st)),
      states: [...new Set(zs.map((r) => r.st).filter(Boolean))].sort(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const slugs = new Map();
  for (const m of metros) {
    if (slugs.has(m.slug)) throw new Error(`metro slug collision: ${slugs.get(m.slug)} and ${m.name}`);
    slugs.set(m.slug, m.name);
  }
  return metros;
}

/** Metro name to page slug, for every metro that has a page. */
export function metroPageSlugs(snapshot) {
  return Object.fromEntries(selectMetros(decodeSnapshot(snapshot).filter(hasData)).map((m) => [m.name, m.slug]));
}

/** Every page as { path, title, html }, keyed by its path below the base. */
export function buildPages(snapshot, manifest, base, publicDir = "public") {
  const rows = decodeSnapshot(snapshot).filter(hasData);
  const ctx = {
    base,
    salesPeriod: monthLabel(snapshot.period_end),
    zhviMonth: monthLabel(snapshot.zhvi_month),
    noSales: new Set(manifest.coverage?.no_sales_states),
    odd: manifest.redfin?.odd_values ?? {},
    // Made by scripts/make-previews.mjs for the largest places. The rest share one picture.
    image: (rel) => {
      const file = `previews/${rel.replace(/\/$/, "").replace("/", "-")}.jpg`;
      return existsSync(path.join(publicDir, file)) ? file : "preview.png";
    },
    released: (manifest.generated_utc ?? snapshot.built_utc ?? "").slice(0, 10),
  };

  const metros = selectMetros(rows);
  const stateRows = Map.groupBy(rows.filter((r) => r.st), (r) => r.st);

  const states = [...stateRows]
    .filter(([code]) => STATE_NAMES[code])
    .map(([code, zs]) => ({
      code, name: STATE_NAMES[code], adjective: STATE_NAMES[code], rows: zs, states: [code],
      metros: metros.filter((m) => m.states.includes(code)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const stateByCode = new Map(states.map((s) => [s.code, s]));

  const pages = [
    ...metros.map((m) => ({ path: metroPath(m), title: m.name, html: metroPage(m, stateByCode, ctx) })),
    ...states.map((s) => ({ path: statePath(s), title: s.name, html: statePage(s, ctx) })),
    { path: "places/", title: "All places", html: hubPage(states, ctx) },
  ];
  return { pages, metros, states, released: ctx.released };
}

export function sitemap(pages, released, origin = SITE_ORIGIN, base = "/Domapus/") {
  const urls = ["", "methodology/", ...pages.map((p) => p.path)];
  const lastmod = released ? `<lastmod>${released}</lastmod>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(origin + base + u)}</loc>${lastmod}</url>`).join("\n")}
</urlset>
`;
}

function mapLinks(rows, ctx) {
  const bounds = boundsOf(rows);
  if (!bounds) return { iframe: "", link: ctx.base };
  const q = `metric=zhvi&bounds=${bounds}`;
  return {
    link: `${ctx.base}?${q}`,
    iframe: `<iframe src="${esc(`${ctx.base}?embed=1&${q}`)}" loading="lazy" title="Map of Zillow home values by ZIP code"></iframe>`,
  };
}

function rankedLists(rows, ctx) {
  const r = ranked(rows);
  if (!r) return "";
  const li = (z) => `<li><a href="${esc(`${ctx.base}?zip=${z.zip}&metric=zhvi`)}">${z.zip}</a>${z.ci ? ` ${esc(z.ci)}` : ""}: ${pct(z.zhvi_yoy)}</li>`;
  return `<section>
<h2>Home values rising and falling fastest</h2>
<p>Change in the Zillow Home Value Index over the year to ${esc(ctx.zhviMonth)}, among the ${r.n} ZIP codes with enough sales to rank.</p>
<div class="cols">
<div><h3>Rising</h3>${r.rising.length ? `<ol>${r.rising.map(li).join("")}</ol>` : "<p>No ZIPs rose this year.</p>"}</div>
<div><h3>Falling</h3>${r.falling.length ? `<ol>${r.falling.map(li).join("")}</ol>` : "<p>No ZIPs fell this year.</p>"}</div>
</div>
</section>`;
}

/** The answer first: which way home values went, and in how many ZIPs. */
function summary(area, ctx) {
  const { rows } = area;
  const zv = rows.filter((r) => r.zhvi_yoy != null);
  const up = zv.filter((r) => r.zhvi_yoy > 0).length;
  const down = zv.filter((r) => r.zhvi_yoy < 0).length;
  const sales = rows.filter((r) => r.msp != null).length;
  const n = (v) => v.toLocaleString("en-US");
  const zips = `${area.adjective} ZIP codes`;
  const parts = [];
  if (!zv.length) parts.push(`Housing data for ${n(rows.length)} ${zips}.`);
  else if (up === down) parts.push(`Home values rose in ${n(up)} ${zips} and fell in ${n(down)} over the past year.`);
  else {
    const [verb, count] = up > down ? ["rose", up] : ["fell", down];
    parts.push(`Home values ${verb} in ${count === zv.length ? "all" : `${n(count)} of`} ${n(zv.length)} ${zips} over the past year.`);
  }
  if (sales) parts.push(`Median sale prices are available in ${n(sales)} ZIP code${sales === 1 ? "" : "s"} for the three months ending ${ctx.salesPeriod}.`);
  for (const code of area.states.filter((c) => ctx.noSales.has(c))) {
    parts.push(`Redfin does not currently publish sales data for ${STATE_NAMES[code]}.`);
  }
  return parts.join(" ");
}

/** A number too extreme to use, shown so nobody wonders where it went. */
const odd = (ctx, metric, zip) => {
  const value = ctx.odd[metric]?.[zip];
  return value == null ? "" : `<span class="odd" title="Unusual value, left out of every calculation">${value.toLocaleString("en-US")} !</span>`;
};

function zipTable(rows, ctx) {
  const sorted = [...rows].sort((a, b) => a.zip.localeCompare(b.zip));
  // Home values are the default metric, and a row without one would open on a blank.
  const metric = (r) => r.zhvi == null ? "&metric=median_sale_price" : "";
  const tr = (r) => `<tr><td><a href="${esc(`${ctx.base}?zip=${r.zip}${metric(r)}`)}">${r.zip}</a></td><td>${esc(r.ci ?? "")}</td>`
    + `<td>${usd(r.zhvi)}</td><td>${pct(r.zhvi_yoy)}</td>`
    + `<td>${usd(r.msp)}${r.msp != null && !(r.rel >= 1) ? "*" : ""}</td><td>${r.dom ?? odd(ctx, "median_dom", r.zip)}</td></tr>`;
  return `<section>
<h2>Every ZIP code</h2>
<div class="scroll"><table>
<thead><tr><th>ZIP</th><th>City</th><th>Home value</th><th>1-year change</th><th>Median sale price</th><th>Days on market</th></tr></thead>
<tbody>${sorted.map(tr).join("\n")}</tbody>
</table></div>
<p class="note">Home value is the Zillow Home Value Index for ${esc(ctx.zhviMonth)}. Sale price and days on market are Redfin medians over the three months ending ${esc(ctx.salesPeriod)}.</p>
<p class="note">* Too few sales for a reliable median.</p>
</section>`;
}

// Pull request previews are public copies of the site: keep them out of search and analytics.
export const isPreview = (base) => base.includes("/pr-preview/");
const NOINDEX = '<meta name="robots" content="noindex">';

const metroPath = (m) => `metro/${m.slug}/`;
const statePath = (s) => `state/${s.code.toLowerCase()}/`;

function areaPage(area, ctx, crumbs, extra) {
  const map = mapLinks(area.rows, ctx);
  const description = summary(area, ctx);
  const title = `${area.name} housing market by ZIP code, ${ctx.zhviMonth}`;
  const body = `<p class="lede">${esc(description)}</p>
<div class="map">${map.iframe}</div>
<p><a class="cta" href="${esc(map.link)}" target="_blank" rel="noopener">Open the full map</a></p>
${rankedLists(area.rows, ctx)}
${extra}`;
  return page({ ctx, path: crumbs.at(-1)[1], title, place: area.name, description, body, crumbs });
}

function metroPage(m, stateByCode, ctx) {
  const home = stateByCode.get(m.state);
  const siblings = home?.metros.filter((x) => x !== m) ?? [];
  const stateLinks = m.states.filter((c) => stateByCode.has(c)).map((c) => {
    const state = stateByCode.get(c);
    return `<a href="${ctx.base}${statePath(state)}">${esc(state.name)}</a>`;
  }).join(", ");
  const extra = `${zipTable(m.rows, ctx)}
<section><h2>Nearby</h2>
${stateLinks ? `<p>State: ${stateLinks}</p>` : ""}
${siblings.length ? `<p>Other metros in ${esc(home.name)}: ${siblings.map((x) => `<a href="${ctx.base}${metroPath(x)}">${esc(x.name)}</a>`).join(", ")}</p>` : ""}
</section>`;
  const crumbs = [...HUB, ...(home ? [[home.name, statePath(home)]] : []), [m.name, metroPath(m)]];
  return areaPage(m, ctx, crumbs, extra);
}

function statePage(s, ctx) {
  const metroList = s.metros.length
    ? `<section><h2>Metro areas</h2><ul class="metros">${s.metros.map((m) =>
      `<li><a href="${ctx.base}${metroPath(m)}">${esc(m.name)}</a> <span class="note">${m.rows.filter((r) => r.st === s.code).length} ZIP codes</span></li>`).join("")}</ul></section>`
    : "";
  return areaPage(s, ctx, [...HUB, [s.name, statePath(s)]], metroList);
}

const HUB = [["Domapus", ""], ["All places", "places/"]];

/** The one page that links every state and metro page, so they are reachable without the sitemap. */
function hubPage(states, ctx) {
  const metros = new Set(states.flatMap((s) => s.metros)).size;
  const title = "Housing market by state and metro area";
  const description = `ZIP code home values and sales for every state, D.C. and ${metros} metro areas, from Redfin and Zillow, updated monthly.`;
  // Each link carries its size and kind, so the search reads its list from the page.
  const body = `<p class="lede">${esc(description)} A metro area is listed when at least ${MIN_METRO_ZIPS} of its ZIP codes have data.</p>
${SEARCH}
${states.map((s) => `<section><h2><a href="${ctx.base}${statePath(s)}" data-s="${sold(s.rows)}" data-k="State">${esc(s.name)}</a></h2>${s.metros.length
    ? `<ul class="metros">${s.metros.map((m) => `<li><a href="${ctx.base}${metroPath(m)}" data-s="${sold(m.rows)}" data-k="Metro">${esc(m.name)}</a></li>`).join("")}</ul>`
    : ""}</section>`).join("\n")}`;
  return page({ ctx, path: "places/", title, place: "United States", description, body, crumbs: HUB });
}

// Rank by homes sold; ZIP counts overrepresent markets with small ZIPs.
export const sold = (rows) => Math.round(rows.reduce((t, r) => t + (r.hs ?? 0), 0));

// A metro is listed under every state it touches, so the script keeps one entry per page.
const SEARCH = `<div class="search">
<input id="q" type="search" placeholder="Search states and metro areas" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="q-list" aria-autocomplete="list" aria-label="Search states and metro areas">
<div id="q-list" role="listbox" aria-label="States and metro areas" hidden></div>
</div>
<script>(() => {
  const q = document.getElementById("q"), box = document.getElementById("q-list");
  // Read on first use: this script runs before the links below it are parsed.
  let items = null, shown = [], act = 0;
  const read = () => {
    const seen = new Set();
    items = [];
    for (const a of document.querySelectorAll("a[data-s]")) {
      if (seen.has(a.href)) continue;
      seen.add(a.href);
      items.push({ n: a.textContent, l: a.textContent.toLowerCase(), u: a.href, s: +a.dataset.s, k: a.dataset.k });
    }
  };
  const close = () => { box.hidden = true; q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant"); };
  const mark = () => {
    box.querySelectorAll("[role=option]").forEach((o, j) => o.setAttribute("aria-selected", j === act));
    const o = document.getElementById("q-" + act);
    if (o) { q.setAttribute("aria-activedescendant", o.id); o.scrollIntoView({ block: "nearest" }); }
  };
  const draw = () => {
    if (!items) read();
    const t = q.value.trim().toLowerCase();
    shown = items.filter((i) => i.l.includes(t))
      .sort((a, b) => (t ? a.l.indexOf(t) - b.l.indexOf(t) : 0) || b.s - a.s || a.n.localeCompare(b.n));
    act = 0;
    box.replaceChildren(...(shown.length ? shown.map((i, j) => {
      const o = document.createElement("a");
      o.href = i.u; o.id = "q-" + j; o.tabIndex = -1;
      o.setAttribute("role", "option");
      o.textContent = i.n;
      const k = document.createElement("span");
      k.textContent = i.k;
      o.append(k);
      o.onmouseenter = () => { act = j; mark(); };
      return o;
    }) : [Object.assign(document.createElement("p"), { textContent: "No states or metro areas match." })]));
    box.hidden = false;
    q.setAttribute("aria-expanded", "true");
    mark();
  };
  q.addEventListener("input", draw);
  q.addEventListener("focus", draw);
  q.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return close();
    if (box.hidden || !shown.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      act = (act + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length;
      mark();
    } else if (e.key === "Enter") {
      e.preventDefault();
      location.href = shown[act].u;
    }
  });
  document.addEventListener("mousedown", (e) => { if (!e.target.closest(".search")) close(); });
})();</script>`;

const icon = (paths) => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  map: icon('<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/>'),
  book: icon('<path d="M12 5v16"/><path d="M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z"/>'),
  list: icon('<path d="M3 5h.01"/><path d="M3 12h.01"/><path d="M3 19h.01"/><path d="M8 5h13"/><path d="M8 12h13"/><path d="M8 19h13"/>'),
  github: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z"/></svg>',
};

// Mirror TopBarShell, including the fixed subtitle, "Housing Market Analysis".
function topBar(base, hub) {
  const links = [
    ["", "Map", ICONS.map],
    ["methodology/", "Methodology", ICONS.book],
    ...(!hub ? [["places/", "Places", ICONS.list]] : []),
  ];
  return `<header class="top">
<a class="brand" href="${base}" title="Reset the map"><img src="${base}Logo.svg" alt="Domapus Logo" width="40" height="40"><span><b>Domapus</b><small>Housing Market Analysis</small></span></a>
<nav class="links">
${links.map(([path, label, svg]) =>
    `<a class="btn" href="${base}${path}" title="${label}">${svg}<span>${label}</span></a>`).join("\n")}
<a class="btn" href="https://github.com/jasperwchen/Domapus" title="GitHub" aria-label="GitHub (opens in a new tab)" target="_blank" rel="noopener noreferrer">${ICONS.github}<span>GitHub</span></a>
</nav>
</header>`;
}

const GTM = '<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({"gtm.start":new Date().getTime(),event:"gtm.js"});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src="https://www.googletagmanager.com/gtm.js?id="+i;f.parentNode.insertBefore(j,f);})(window,document,"script","dataLayer","GTM-PNP9L5ZD");</script>';

function page({ ctx, path: rel, title, place, description, body, crumbs }) {
  const url = SITE_ORIGIN + ctx.base + rel;
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      {
        // Not a Dataset: the figures are Redfin and Zillow data, which this
        // project cannot license or offer as its own download.
        "@type": "WebPage",
        name: title,
        description,
        url,
        about: { "@type": "Place", name: place },
        isPartOf: { "@type": "WebApplication", name: "Domapus", url: SITE_ORIGIN + ctx.base },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: crumbs.map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE_ORIGIN + ctx.base + p })),
      },
    ],
  };
  const nav = crumbs.map(([name, p], i) => i === crumbs.length - 1
    ? `<span>${esc(name)}</span>` : `<a href="${ctx.base}${p}">${esc(name)}</a>`).join(" / ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${isPreview(ctx.base) ? NOINDEX : GTM}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} | Domapus</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<link rel="icon" href="${ctx.base}favicon.ico">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${SITE_ORIGIN}${ctx.base}${ctx.image(rel)}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
<style>
:root{color-scheme:light;--bg:hsl(210 20% 98%);--card:#fff;--fg:hsl(222.2 84% 4.9%);--muted:hsl(215.4 16.3% 46.9%);--line:hsl(214.3 31.8% 91.4%);--accent:hsl(221.2 83.2% 53.3%);--panel:hsl(210 40% 96%);--up:#15803d;--dn:#dc2626}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:16px}a{color:var(--accent)}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;height:56px;padding:8px 12px;background:var(--card);border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:8px;min-width:0;color:var(--fg);text-decoration:none;font-family:Inter,sans-serif}.brand:hover{opacity:.8}
.brand img{width:32px;height:32px;flex-shrink:0}.brand span{display:flex;flex-direction:column;min-width:0;line-height:1.25}
.brand b{font-size:16px}.brand small{display:none;font-size:12px;color:var(--muted)}
.links{display:flex;gap:6px;flex-shrink:0}
.btn{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:hsl(210 40% 98%);color:var(--fg);font-size:14px;font-weight:500;text-decoration:none;white-space:nowrap}
.btn:hover{background:var(--panel)}.btn span{display:none}
@media (min-width:640px){.top{height:64px;padding:8px 20px}.brand img{width:36px;height:36px}.brand small{display:block}}
@media (min-width:768px){.btn span{display:inline}}
.search{position:relative;max-width:480px;margin:16px 0 8px}
#q{width:100%;height:40px;padding:0 12px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);font:inherit;font-size:15px}
#q-list{position:absolute;z-index:10;left:0;right:0;margin-top:4px;max-height:300px;overflow-y:auto;padding:4px;background:var(--card);border:1px solid var(--line);border-radius:6px;box-shadow:0 4px 12px rgb(0 0 0/.08)}
#q-list a{display:flex;justify-content:space-between;gap:12px;padding:6px 8px;border-radius:4px;color:var(--fg);text-decoration:none;font-size:14px}
#q-list a[aria-selected=true]{background:var(--panel)}#q-list span{color:var(--muted);font-size:12px}#q-list p{margin:16px;text-align:center;color:var(--muted);font-size:14px}
.crumbs{font-size:14px;color:var(--muted);margin:8px 0 0}h1{font-size:28px;line-height:1.2;margin:8px 0 12px}
h2{font-size:20px;margin:32px 0 8px}h3{font-size:16px;margin:8px 0}.lede{font-size:17px}
.map iframe{width:100%;height:450px;border:1px solid var(--line);border-radius:8px}
.cta{display:inline-block;padding:8px 14px;border-radius:6px;background:var(--accent);color:var(--bg);text-decoration:none;font-weight:600}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px}
.scroll{max-height:75vh;overflow:auto;background:var(--card);border:1px solid var(--line);border-radius:8px}
@media (min-width:768px){.scroll{max-height:none;overflow:clip}}
table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}th{background:var(--panel);position:sticky;top:0}
.note,.odd{color:var(--muted);font-size:13px}.up{color:var(--up)}.dn{color:var(--dn)}.metros{columns:2 240px;padding-left:18px}
footer{max-width:960px;margin:32px auto;padding:16px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
</style>
</head>
<body>
${topBar(ctx.base, rel === "places/")}
<main>
<p class="crumbs">${nav}</p>
<h1>${esc(title)}</h1>
${body}
</main>
<footer>Data from Redfin and Zillow, updated monthly. Release ${esc(ctx.released)}. <a href="${ctx.base}places/">All states and metros</a>. <a href="${ctx.base}methodology/">How the numbers are made</a>.</footer>
</body>
</html>
`;
}

const swap = (html, pattern, value) => {
  if (!pattern.test(html)) throw new Error(`index.html no longer matches ${pattern}`);
  return html.replace(pattern, (_, before, after) => before + value + after);
};

// React replaces this. It shows after a second for slow connections, and at once to a crawler.
const boot = (html, content) => swap(html, /(<div id="root">)(<\/div>)/, `<div class="boot">${content}</div>`);

export function homeShell(indexHtml, base, states) {
  return boot(indexHtml, `<h1>U.S. housing market by ZIP code</h1>
<p>Domapus maps home values, sale prices and market activity by ZIP code, with monthly data from Redfin and Zillow.</p>
<p><a href="${base}places/">All states and metro areas</a> | <a href="${base}methodology/">Methodology</a></p>
<ul>${states.map((s) => `<li><a href="${base}${statePath(s)}">${esc(s.name)}</a></li>`).join("")}</ul>`);
}

const METHODOLOGY = "Where Domapus gets its housing data, how often it updates, and how to read the map, the forecast and the price outliers.";

// Serve a real methodology file for crawlers; its boot script skips map fetches.
export function methodologyShell(indexHtml, base) {
  const url = `${SITE_ORIGIN}${base}methodology/`;
  const title = "Methodology | Domapus";
  let html = indexHtml.replace(/^[ \t]*<link [^>]*\bdata-map-preload\b[^>]*>\r?\n/gm, "");
  html = swap(html, /(<title>)[^<]*(<\/title>)/, title);
  html = swap(html, /(<link rel="canonical" href=")[^"]*(")/, url);
  html = swap(html, /(<meta property="og:url" content=")[^"]*(")/, url);
  for (const tag of ['property="og:title"', 'name="twitter:title"']) {
    html = swap(html, new RegExp(`(<meta ${tag}\\s+content=")[^"]*(")`), title);
  }
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    html = swap(html, new RegExp(`(<meta ${tag}\\s+content=")[^"]*(")`), METHODOLOGY);
  }
  html = swap(html, /(<script\s+type="application\/ld\+json">)[^<]*(<\/script>)/, JSON.stringify({
    "@context": "https://schema.org", "@type": "WebPage", name: "Methodology", description: METHODOLOGY, url,
    isPartOf: { "@type": "WebApplication", name: "Domapus", url: SITE_ORIGIN + base },
  }));
  return boot(html, `<h1>Methodology</h1>
<p>${METHODOLOGY}</p>
<p><a href="${base}">Map</a> | <a href="${base}places/">All states and metro areas</a></p>`);
}

/** The app shell as a pull request preview serves it. */
export function previewShell(html) {
  const bare = html.replace(/<!-- Google Tag Manager[^]*?<!-- End Google Tag Manager -->\s*/, "")
    .replace(/<!-- Google Tag Manager \(noscript\) -->\s*<noscript>[^]*?<\/noscript>\s*/, "");
  if (/googletagmanager\.com\/(gtm|ns)/.test(bare)) throw new Error("the preview still loads Tag Manager");
  return swap(bare, /(<head>)()/, `\n  ${NOINDEX}`);
}

/** Writes every page and sitemap.xml under outDir. Reads the committed snapshot and manifest. */
export async function writePages(outDir, base, dataDir = "public/data") {
  const [snapshot, manifest] = await Promise.all([
    readFile(path.join(dataDir, "zip-data.json"), "utf8").then(JSON.parse),
    readFile(path.join(dataDir, "manifest.json"), "utf8").then(JSON.parse),
  ]);
  const { pages, states, released } = buildPages(snapshot, manifest, base);
  const writePage = async (rel, html) => {
    const dir = path.join(outDir, rel);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), html);
  };
  for (const p of pages) await writePage(p.path, p.html);
  await writeFile(path.join(outDir, "sitemap.xml"), sitemap(pages, released, SITE_ORIGIN, base));
  const built = await readFile(path.join(outDir, "index.html"), "utf8");
  const shell = isPreview(base) ? previewShell(built) : built;
  await writePage("", homeShell(shell, base, states));
  await writePage("methodology", methodologyShell(shell, base));
  return pages.length;
}
