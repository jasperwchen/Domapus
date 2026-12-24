#!/usr/bin/env node
// Verify every zoom against source count; --sizes permits only subpixel absences.
import fs from "node:fs";
import zlib from "node:zlib";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { bytesToHeader, ResolvedValueCache, tileIdToZxy } from "pmtiles";

const MAX_RAW_TILE_BYTES = 500_000;
// Measured 2026-09-24: every ZCTA the tileset drops, at any zoom, is under 0.12 CSS px.
const MAX_DROPPED_PX = 0.5;
const ID_ATTRIBUTE = "ZCTA5CE20";

// Buffers may share a pool; slice to the exact bytes.
const own = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);

function readAt(fd, offset, length) {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, offset + read);
    if (n === 0) throw new Error(`short read at ${offset}+${read}, wanted ${length}`);
    read += n;
  }
  return buf;
}

// Compression IDs 0 and 1 are uncompressed; the rest use Node's native codecs.
function decompress(buf, compression) {
  if (compression === 0 || compression === 1) return buf;
  const codecs = [null, null, zlib.gunzipSync, zlib.brotliDecompressSync, zlib.zstdDecompressSync];
  const codec = codecs[compression];
  if (typeof codec === "function") return codec(buf);
  if (compression === 4) {
    throw new Error("archive is zstd-compressed and this Node has no zstdDecompressSync");
  }
  throw new Error(`unknown compression id ${compression}`);
}

async function collectTiles(source, header, tiles, offset = header.rootDirectoryOffset,
  length = header.rootDirectoryLength, depth = 0) {
  if (depth > 4) throw new Error("directory nesting deeper than 4 — malformed archive");
  const entries = await directories.getDirectory(source, offset, length, header).catch((error) => {
    // Let the coverage summary report empty directories as missing tiles.
    if (error.message === "Empty directory is invalid") return [];
    throw error;
  });
  for (const entry of entries) {
    if (entry.runLength) {
      tiles.push(entry);
    } else {
      const leaf = header.leafDirectoryOffset + entry.offset;
      await collectTiles(source, header, tiles, leaf, entry.length, depth + 1);
    }
  }
}

// Keep legacy ID diagnostics for int/uint values, and ignore the other numeric wire types.
class CoverageReader extends PbfReader {
  readVarint() {
    // Show the raw unsigned value even for an int64 field.
    return super.readVarint();
  }

  readFloat() {
    this.skip(5);
    return NaN;
  }

  readDouble() {
    this.skip(1);
    return NaN;
  }

  readSVarint() {
    this.skip(0);
    return NaN;
  }
}

function idsInTile(raw) {
  const ids = new Set();
  const { layers } = new VectorTile(new CoverageReader(raw));
  for (const layer of Object.values(layers)) {
    for (let i = 0; i < layer.length; i++) {
      const id = layer.feature(i).properties[ID_ATTRIBUTE];
      if (typeof id === "string") ids.add(id);
      // Keep integer IDs distinct from ZIP strings so leading zeros cannot silently disappear.
      else if (Number.isInteger(id)) ids.add(`#int:${id}`);
    }
  }
  return ids;
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const file = process.argv[2];
if (!file || file.startsWith("--")) {
  console.error("usage: verify_coverage.mjs <archive.pmtiles> --expect <feature-count> [--min z] [--max z]");
  process.exit(2);
}

const fd = fs.openSync(file, "r");
const header = bytesToHeader(own(readAt(fd, 0, 127)));
const source = {
  getKey: () => file,
  getBytes: async (offset, length) => ({ data: own(readAt(fd, offset, length)) }),
};
const directories = new ResolvedValueCache(undefined, undefined,
  async (data, compression) => own(decompress(Buffer.from(data), compression)));

const expect = Number(arg("expect", NaN));
const minZoom = Number(arg("min", header.minZoom));
const maxZoom = Number(arg("max", header.maxZoom));
const tileCap = Number(arg("max-tile-bytes", MAX_RAW_TILE_BYTES));
const maxDroppedPx = Number(arg("max-dropped-px", MAX_DROPPED_PX));

if (!Number.isFinite(expect)) {
  console.error("--expect <feature-count> is required: coverage compares against the source count.");
  process.exit(2);
}

console.log(`archive   ${file}`);
console.log(`header    z${header.minZoom}..z${header.maxZoom}, tileCompression=${header.tileCompression}, ${fs.statSync(file).size.toLocaleString()} B`);
console.log(`expecting ${expect.toLocaleString()} distinct ${ID_ATTRIBUTE} at every zoom z${minZoom}..z${maxZoom}\n`);

// Bounding boxes from the geometry sidecar (absolute degrees), keyed by ZCTA.
const boxes = new Map();
const sizesPath = arg("sizes", "");
if (sizesPath) {
  const [head, ...rows] = fs.readFileSync(sizesPath, "utf8").trim().split(/\r?\n/);
  const col = Object.fromEntries(head.split(",").map((n, i) => [n, i]));
  for (const line of rows) {
    const c = line.split(",");
    boxes.set(c[col[ID_ATTRIBUTE]].padStart(5, "0"), {
      w: +c[col.be] - +c[col.bw], h: +c[col.bn] - +c[col.bs], lat: +c[col.lat],
    });
  }
  console.log(`sizes     ${sizesPath}: ${boxes.size.toLocaleString()} boxes, absent allowed under ${maxDroppedPx} px\n`);
}

/** Larger side of a feature's bounding box in CSS px at zoom z (512 px tiles), or Infinity
 *  when its size is unknown, so an unmeasured absence always fails. */
function pxAt(id, z) {
  const b = boxes.get(id);
  if (!b) return Infinity;
  const perDeg = (512 * 2 ** z) / 360;
  return Math.max(b.w * perDeg, (b.h * perDeg) / Math.cos((b.lat * Math.PI) / 180));
}

const perZoom = new Map(); // z -> { ids:Set, tiles, rawBytes, maxRaw, maxRawAt }
// Identical tile bytes can back a run of tile ids; decode each distinct blob once.
const decoded = new Map();

const tiles = [];
await collectTiles(source, header, tiles);
for (const e of tiles) {
  for (let k = 0; k < e.runLength; k++) {
    const [z, x, y] = tileIdToZxy(e.tileId + k);
    if (z < minZoom || z > maxZoom) continue;

    let bucket = perZoom.get(z);
    if (!bucket) {
      bucket = { ids: new Set(), tiles: 0, rawBytes: 0, storedBytes: 0, maxRaw: 0, maxRawAt: "" };
      perZoom.set(z, bucket);
    }

    let tile = decoded.get(e.offset);
    if (!tile) {
      const raw = decompress(readAt(fd, header.tileDataOffset + e.offset, e.length), header.tileCompression);
      tile = { ids: idsInTile(raw), rawLen: raw.length };
      decoded.set(e.offset, tile);
    }
    const { ids, rawLen } = tile;

    bucket.tiles++;
    bucket.rawBytes += rawLen;
    bucket.storedBytes += e.length;
    if (rawLen > bucket.maxRaw) {
      bucket.maxRaw = rawLen;
      bucket.maxRawAt = `${z}/${x}/${y}`;
    }
    for (const id of ids) bucket.ids.add(id);
  }
}

// Compare against the union at all zooms, so a missing deepest-zoom feature also fails.
const universe = new Set(perZoom.values().flatMap((b) => b.ids));

const summary = [];

if (universe.size !== expect) {
  console.error(
    `FAIL: the archive carries ${universe.size.toLocaleString()} distinct ${ID_ATTRIBUTE} ` +
      `across all zooms, but the source has ${expect.toLocaleString()}.`,
  );
}

console.log("  z |    tiles | polygons |  absent | largest absent px | visible absent |  raw MB | stored MB | max raw tile | at");
console.log("----+----------+----------+---------+-------------------+----------------+---------+-----------+--------------+------------");
for (let z = minZoom; z <= maxZoom; z++) {
  const b = perZoom.get(z);
  if (!b) {
    console.log(`  ${String(z).padStart(2)} | ${"NO TILES".padStart(8)}`);
    summary.push({ zoom: z, tiles: 0, polygons: 0, absent: expect, visible_absent: expect, max_raw_tile_bytes: 0 });
    continue;
  }
  const absent = [...universe.difference(b.ids)];
  const sizes = absent.map((id) => pxAt(id, z));
  const visible = absent.filter((_, i) => sizes[i] >= maxDroppedPx);
  const largest = sizes.length ? Math.max(...sizes) : 0;
  const overCap = b.maxRaw >= tileCap;
  const cells = [
    [z, 2], [b.tiles.toLocaleString(), 8], [b.ids.size.toLocaleString(), 8], [absent.length, 7],
    [sizes.length ? largest.toFixed(3) : "-", 17], [visible.length, 14],
    [(b.rawBytes / 1048576).toFixed(2), 7], [(b.storedBytes / 1048576).toFixed(2), 9],
    [b.maxRaw.toLocaleString(), 12],
  ].map(([value, width]) => String(value).padStart(width));
  let suffix = "";
  if (visible.length) suffix = "  <-- FAIL";
  else if (overCap) suffix = "  (over raw cap)";
  console.log(`  ${cells.join(" | ")} | ${b.maxRawAt}${suffix}`);
  summary.push({
    zoom: z,
    tiles: b.tiles,
    polygons: b.ids.size,
    absent: absent.length,
    largest_absent_px: sizes.length ? +largest.toFixed(3) : null,
    visible_absent: visible.length,
    visible_absent_ids: visible.slice(0, 50),
    raw_bytes: b.rawBytes,
    stored_bytes: b.storedBytes,
    max_raw_tile_bytes: b.maxRaw,
    max_raw_tile_at: b.maxRawAt,
    over_raw_cap: overCap,
  });
}

const outPath = arg("report", "");
if (outPath) {
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        archive: file, expect, min_zoom: minZoom, max_zoom: maxZoom, tile_cap: tileCap,
        max_dropped_px: sizesPath ? maxDroppedPx : 0, per_zoom: summary,
      },
      null,
      2,
    ),
  );
  console.log(`\nreport -> ${outPath}`);
}

if (universe.size !== expect || summary.some((s) => !s.tiles || s.visible_absent > 0)) {
  const worst = summary.filter((s) => s.visible_absent > 0).sort((a, b) => b.visible_absent - a.visible_absent)[0];
  if (worst) {
    console.error(
      `\nFAIL (coverage): z${worst.zoom} is missing ${worst.visible_absent} ${ID_ATTRIBUTE}` +
        `${sizesPath ? ` at least ${maxDroppedPx} px across` : ""}, ` +
        `e.g. ${(worst.visible_absent_ids ?? []).slice(0, 8).join(" ")}`,
    );
  }
  process.exit(1);
}
const dropped = summary.filter((s) => s.absent > 0);
console.log(
  dropped.length
    ? `\nOK (coverage): every ${ID_ATTRIBUTE} at least ${maxDroppedPx} px across is drawn at every zoom ` +
        `z${minZoom}..z${maxZoom}. Smaller ones are absent at ` +
        `${dropped.map((s) => `z${s.zoom} (${s.absent})`).join(", ")}.`
    : `\nOK (coverage): every one of the ${expect.toLocaleString()} ${ID_ATTRIBUTE} is drawn at every ` +
        `zoom z${minZoom}..z${maxZoom}.`,
);
const capped = summary.filter((s) => s.over_raw_cap).map((s) => `z${s.zoom}`);
if (capped.length) {
  console.log(
    `NOTE (tile size): raw tile size exceeds ${tileCap.toLocaleString()} B at ${capped.join(", ")}. ` +
      `Raw is the decode cost, not the wire cost — see stored MB above.`,
  );
}
