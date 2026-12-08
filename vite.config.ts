import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "fs";
import path from "path";
import { cutSnapshotPacks } from "./src/lib/snapshot-packs.ts";
import { stagePublic } from "./scripts/stage-public.mjs";
import { writePages, metroPageSlugs } from "./scripts/build-pages.mjs";

// Inline hashed paint filenames so paint and manifest requests start together.
function paintMap(): string {
  try {
    const mf = JSON.parse(readFileSync("public/data/manifest.json", "utf8"));
    const entries = Object.entries(mf.assets?.paint ?? {}).map(
      ([metric, asset]) => [metric, (asset as { file: string }).file],
    );
    if (!entries.length) throw new Error("manifest declares no paint assets");
    return JSON.stringify(Object.fromEntries(entries));
  } catch (err) {
    // Before the first data run, let the app resolve filenames from the manifest.
    console.warn("[vite] no paint map inlined:", (err as Error).message);
    return "{}";
  }
}

// Metro name to landing-page slug, so the detail panel links only to pages the build writes.
function metroPages(): string {
  try {
    return JSON.stringify(metroPageSlugs(JSON.parse(readFileSync("public/data/zip-data.json", "utf8"))));
  } catch (err) {
    console.warn("[vite] no metro page list inlined:", (err as Error).message);
    return "{}";
  }
}

export default defineConfig(({ mode, command }) => {
  const base = mode === "production" ? "/Domapus/" : "/";
  // The CLI's --base (PR previews) overrides `base`; the landing pages must use the final one.
  let resolvedBase = base;

  // Derived from `base` rather than set in a .env file so the path is not duplicated.
  process.env.VITE_DATA_BASE = process.env.VITE_DATA_BASE || `${base}data/`;

  process.env.VITE_PAINT_MAP = paintMap();
  process.env.VITE_METRO_PAGES = metroPages();
  try {
    const mf = JSON.parse(readFileSync("public/data/manifest.json", "utf8"));
    process.env.VITE_SNAPSHOT_FILE = mf.assets?.snapshot ?? "zip-data.json";
  } catch { process.env.VITE_SNAPSHOT_FILE = "zip-data.json"; }

  return {
    base,
    publicDir: command === "build" ? false : "public",
    server: {
      host: "::",
      port: 3677,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: (id) => {
            if (id.includes('maplibre-gl')) return 'maplibre';
          },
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
        await stagePublic(options.dir ?? "dist", /^https?:/.test(process.env.VITE_DATA_BASE ?? ""));
        console.log(`[vite] wrote ${await writePages(options.dir ?? "dist", resolvedBase)} landing pages`);
      },
      configResolved(config) { resolvedBase = config.base; },
      configureServer(server) {
        let cached: { release: string; packs: Map<string, string> } | undefined;
        server.middlewares.use((req, res, next) => {
          const match = req.url?.match(/^\/data\/releases\/([a-f0-9]{64})\/(.*)$/);
          if (!match) return next();
          const [, release, file] = match;
          const mf = JSON.parse(readFileSync("public/data/manifest.json", "utf8"));
          if (release !== mf.release_id) return next();
          if (file.startsWith("pack-")) {
            try {
              if (cached?.release !== release) {
                const snapshot = JSON.parse(readFileSync("public/data/zip-data.json", "utf8"));
                if (snapshot.release_id !== release) throw new Error("Snapshot and manifest must belong to one release");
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
            return;
          }
          req.url = `/data/${file}`;
          next();
        });
      },
    }],
    resolve: {
      alias: {
        "@": path.resolve(process.cwd(), "./src"),
      },
    },
  };
});
