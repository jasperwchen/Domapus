import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "fs";
import path from "path";
import { cutSnapshotPacks } from "./src/lib/snapshot-packs.ts";
import { stagePublic } from "./scripts/stage-public.mjs";
import { writePages, metroPageSlugs } from "./scripts/build-pages.mjs";

function readData(file: string) {
  return JSON.parse(readFileSync(`public/data/${file}.json`, "utf8"));
}

function inline(name: string, load: () => object): string {
  try {
    return JSON.stringify(load());
  } catch (err) {
    console.warn(`[vite] no ${name} inlined:`, (err as Error).message);
    return "{}";
  }
}

// The hashed filenames let index.html start manifest and paint requests together.
function paintMap() {
  const entries = Object.entries(readData("manifest").assets?.paint ?? {}).map(
    ([metric, asset]) => [metric, (asset as { file: string }).file],
  );
  if (!entries.length) throw new Error("manifest declares no paint assets");
  return Object.fromEntries(entries);
}

export default defineConfig(({ mode, command }) => {
  const base = mode === "production" ? "/Domapus/" : "/";
  // The CLI's --base (PR previews) overrides `base`; the landing pages must use the final one.
  let resolvedBase = base;

  process.env.VITE_DATA_BASE = process.env.VITE_DATA_BASE || `${base}data/`;

  process.env.VITE_PAINT_MAP = inline("paint map", paintMap);
  process.env.VITE_METRO_PAGES = inline("metro page list", () => metroPageSlugs(readData("zip-data")));

  return {
    base,
    publicDir: command === "build" ? false : "public",
    server: { host: "::", port: 3677 },
    build: {
      rollupOptions: {
        output: {
          manualChunks: (id) => id.includes("maplibre-gl") ? "maplibre" : undefined,
        },
      },
    },
    plugins: [react(), {
      name: "preload-map-route",
      transformIndexHtml(_html, { bundle }) {
        return Object.values(bundle ?? {}).flatMap((chunk) => {
          if (chunk.type !== "chunk" ||
              (chunk.name !== "maplibre" && !chunk.facadeModuleId?.endsWith("/src/pages/Index.tsx"))) return [];
          return [{
            tag: "link",
            attrs: { rel: "modulepreload", crossorigin: true, href: resolvedBase + chunk.fileName, "data-map-preload": true },
            injectTo: "head" as const,
          }];
        });
      },
    }, {
      name: "stage-public",
      async writeBundle(options) {
        const dir = options.dir ?? "dist";
        await stagePublic(dir, /^https?:/.test(process.env.VITE_DATA_BASE ?? ""));
        console.log(`[vite] wrote ${await writePages(dir, resolvedBase)} landing pages`);
      },
      configResolved(config) { resolvedBase = config.base; },
      configureServer(server) {
        let cached: { release: string; packs: Map<string, string> } | undefined;
        server.middlewares.use((req, res, next) => {
          const match = req.url?.match(/^\/data\/releases\/([a-f0-9]{64})\/(.*)$/);
          if (!match) return next();
          const [, release, file] = match;
          const mf = readData("manifest");
          if (release !== mf.release_id) return next();
          if (!file.startsWith("pack-")) {
            req.url = `/data/${file}`;
            return next();
          }
          try {
            if (cached?.release !== release) {
              const snapshot = readData("zip-data");
              if (snapshot.release_id !== release) {
                throw new Error("Snapshot and manifest must belong to one release");
              }
              const packs = new Map(Object.entries(cutSnapshotPacks(snapshot)).map(
                ([name, pack]) => [`pack-${name}.json`, JSON.stringify(pack)],
              ));
              cached = { release, packs };
            }
            const body = cached.packs.get(file);
            if (body === undefined) return next();
            res.setHeader("Content-Type", "application/json");
            res.end(body);
          } catch (error) {
            next(error);
          }
        });
      },
    }],
    resolve: { alias: { "@": path.resolve(process.cwd(), "./src") } },
  };
});
