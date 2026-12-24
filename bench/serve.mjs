// Static server matching GitHub Pages: base path, gzip on text, Range support.
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { createGzip } from "node:zlib";
import { pathToFileURL } from "node:url";

const MIME = { ".html":"text/html", ".js":"text/javascript", ".css":"text/css",
  ".json":"application/json", ".svg":"image/svg+xml", ".png":"image/png",
  ".ico":"image/x-icon", ".pmtiles":"application/octet-stream",
  ".u8":"application/octet-stream",
  ".webmanifest":"application/manifest+json", ".xml":"application/xml",
  ".txt":"text/plain", ".csv":"text/csv", ".gz":"application/gzip" };
// Pages gzips .u8 (24,531 B vs 100,000 B raw); PMTiles uses uncompressed byte ranges.
const GZIP = new Set([".html",".js",".css",".json",".svg",".xml",".txt",".csv",".webmanifest",".u8"]);

export function serve(root, BASE, PORT, gzipPaint = true) {
  const server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (!p.startsWith(BASE)) return void res.writeHead(404).end();
    const rel = normalize(p.slice(BASE.length)) || "index.html";
    if (rel.includes("..")) return void res.writeHead(403).end();
    let f = join(root, rel);
    if (!existsSync(f) || statSync(f).isDirectory()) f = join(root, "index.html");
    if (!existsSync(f)) return void res.writeHead(404).end();
    const ext = extname(f), info = statSync(f);
    const h = { "content-type": MIME[ext] || "application/octet-stream", "accept-ranges": "bytes" };
    if (req.headers.range) {
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range);
      const s = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : info.size - 1;
      res.writeHead(206, {
        ...h, "content-range": `bytes ${s}-${e}/${info.size}`, "content-length": e - s + 1,
      });
      return void createReadStream(f, { start: s, end: e }).pipe(res);
    }
    if (GZIP.has(ext) && (gzipPaint || ext !== ".u8") &&
        /gzip/.test(req.headers["accept-encoding"] || "")) {
      res.writeHead(200, { ...h, "content-encoding": "gzip" });
      return void createReadStream(f).pipe(createGzip()).pipe(res);
    }
    res.writeHead(200, { ...h, "content-length": info.size });
    createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => server.listen(PORT, () => resolve(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] ?? "dist";
  // Git Bash rewrites leading slashes as Windows paths; accept a bare base segment.
  const BASE = "/" + (process.argv[3] ?? "Domapus")
    .replace(/^[\/]+|[\/]+$/g, "").replace(/^.*:[\/]/, "") + "/";
  const PORT = Number(process.argv[4] ?? 4319);
  await serve(root, BASE, PORT);
  console.log(`serving ${root} at http://localhost:${PORT}${BASE}`);
}
