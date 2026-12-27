// Share images for the largest metros, 1200x630, written to public/previews/. Run it by hand after
// a build when the map's look changes: node scripts/make-previews.mjs [count]
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { serve } from "../bench/serve.mjs";
import { boundsOf, buildPages, sold } from "./build-pages.mjs";

const COUNT = Number(process.argv[2] ?? 40), PORT = 4340, OUT = "public/previews";
const read = async (file) => JSON.parse(await readFile(`public/data/${file}`, "utf8"));
const { metros } = buildPages(await read("zip-data.json"), await read("manifest.json"), "/Domapus/");
const queue = metros.toSorted((a, b) => sold(b.rows) - sold(a.rows)).slice(0, COUNT);

await mkdir(OUT, { recursive: true });
const server = await serve("dist", "/Domapus/", PORT);
const browser = await chromium.launch({ channel: "chrome" });
await Promise.all(Array.from({ length: 4 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.route(/googletagmanager/, (route) => route.abort());
  for (let m = queue.shift(); m; m = queue.shift()) {
    await page.goto(`http://localhost:${PORT}/Domapus/?embed=1&metric=zhvi&bounds=${boundsOf(m.rows)}`, { waitUntil: "networkidle" });
    await page.addStyleTag({ content: ".maplibregl-ctrl-top-right { display: none }" });
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}/metro-${m.slug}.jpg`, type: "jpeg", quality: 80 });
  }
}));
await browser.close();
server.close();
server.closeAllConnections();
