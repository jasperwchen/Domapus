#!/usr/bin/env bash
# Reproducibility: preserve the exact invocations with Dockerfile.tippecanoe in release notes.
set -euo pipefail

SHP="temp-data/temp-geo/cb_2020_us_zcta520_500k/cb_2020_us_zcta520_500k.shp"
MS="npx --yes --package=mapshaper@0.7.58"
IMAGE="domapus/tippecanoe:2.78.0"
LOCK="geometry.lock.json"

# Exclude Pacific territories that span the globe; keep PR and USVI inside the box.
TERRITORY='this.bounds[0] >= -180 && this.bounds[2] <= -64 && this.bounds[1] >= 17 && this.bounds[3] <= 72'

# Git Bash needs a Windows host path and must leave container /work paths untouched.
HOSTDIR="$(pwd -W 2>/dev/null || pwd)"
tippecanoe_run() { MSYS_NO_PATHCONV=1 docker run --rm -v "${HOSTDIR}:/work" "$IMAGE" "$@"; }

command -v docker >/dev/null || { echo "docker not found — see Dockerfile.tippecanoe" >&2; exit 1; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || {
  echo "building $IMAGE (first run only)"
  docker build -f Dockerfile.tippecanoe -t "$IMAGE" .
}

mkdir -p build

# Capture bounds before converting to points. Simplify shared arcs once to avoid slivers.
# Visvalingam preserves area evenly; 20 m is 0.67 px at z12/lat38. Keep tiny shapes.
source_zctas() {
  $MS mapshaper-xl 8gb "$SHP" -proj wgs84 -filter "ZCTA5CE20 != null" "$@"
}
if [ "${SKIP_MASTER:-0}" != "1" ]; then
  echo "== record the territory-filtered features before dropping them =="
  source_zctas \
    -filter "$TERRITORY" invert \
    -filter-fields ZCTA5CE20 \
    -o build/zcta-territory-dropped.csv format=csv

  echo "== bounds, then simplify =="
  source_zctas \
    -filter "$TERRITORY" \
    -each 'var b=this.bounds; bw=+b[0].toFixed(4); bs=+b[1].toFixed(4); be=+b[2].toFixed(4); bn=+b[3].toFixed(4)' \
    -simplify visvalingam interval=20 keep-shapes \
    -clean \
    -o build/zcta-master.json format=geojson precision=0.00001
  echo "== source count and the dropped list, against $LOCK =="
  node -e '
    const fs = require("fs");
    const lock = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const dropped = fs.readFileSync(process.argv[2], "utf8").trim().split(/\r?\n/).slice(1)
      .map(s => s.trim()).filter(Boolean).sort();
    const kept = JSON.parse(fs.readFileSync(process.argv[3], "utf8")).features.length;
    const expectDropped = [...lock.territory_filter.dropped].sort();
    const source = kept + dropped.length;
    const drift = Math.abs(source - lock.source.feature_count) / lock.source.feature_count;
    const errors = [
      [drift > 0.005,
        `source count FAIL: source ${source} vs lock ${lock.source.feature_count} ` +
        `(${(drift*100).toFixed(2)}%)`],
      [String(dropped) !== String(expectDropped),
        `dropped list FAIL: dropped [${dropped}] != lock [${expectDropped}]`],
      [kept !== lock.tileset.feature_count,
        `source count FAIL: kept ${kept} vs lock ${lock.tileset.feature_count}`],
    ].filter(([failed]) => failed);
    for (const [, message] of errors) console.error(message);
    if (errors.length) process.exit(1);
    console.log(`source count ok: ${source} source, ${kept} kept. dropped list ok: ${dropped.length} territory features dropped.`);
  ' "$LOCK" build/zcta-territory-dropped.csv build/zcta-master.json
else
  echo "== simplify: SKIPPED, reusing build/zcta-master.json =="
fi

echo "== drop everything but the id for tiling =="
$MS mapshaper build/zcta-master.json -filter-fields ZCTA5CE20 \
  -o build/zcta-tiles.json format=geojson

# Underzoom renders blank in Alaska/Hawaii insets; z10 overzoom costs only 0.25 px at z12.
# Preserve tiny and dense polygons: reduction, dropping and coalescing can erase unique IDs.
echo "== tippecanoe =="
rm -f build/us_zip_codes.pmtiles
tippecanoe_run tippecanoe \
  -o /work/build/us_zip_codes.pmtiles \
  -l us_zip_codes \
  -n "Domapus US ZCTA (2020 vintage, CB 1:500k)" \
  -Z2 -z10 \
  --no-tiny-polygon-reduction \
  --no-simplification-of-shared-nodes \
  --no-feature-limit \
  --no-tile-size-limit \
  --simplification=2 \
  --hilbert \
  --force \
  /work/build/zcta-tiles.json

# Metadata records the exact tile flags and drop counts for this archive.
echo "== tileset metadata sidecar =="
node -e '
  const fs = require("fs"), zlib = require("zlib");
  const { bytesToHeader } = require("pmtiles");
  const fd = fs.openSync("build/us_zip_codes.pmtiles", "r");
  const rd = (o, l) => { const b = Buffer.alloc(l); fs.readSync(fd, b, 0, l, o); return b; };
  const hb = rd(0, 127);
  const h = bytesToHeader(hb.buffer.slice(hb.byteOffset, hb.byteOffset + hb.length));
  let m = rd(h.jsonMetadataOffset, h.jsonMetadataLength);
  if (h.internalCompression === 2) m = zlib.gunzipSync(m);
  const meta = JSON.parse(m.toString("utf8"));
  meta.minzoom = String(h.minZoom);
  meta.maxzoom = String(h.maxZoom);
  meta.bounds = [h.minLon, h.minLat, h.maxLon, h.maxLat].map(v => v.toFixed(6)).join(",");
  fs.writeFileSync("public/data/us_zip_codes.pmtiles.metadata.json", JSON.stringify(meta, null, 4) + "\n");
  console.log("strategies:", JSON.stringify(meta.strategies ?? null), "(null = nothing was dropped)");
'

# Interior points avoid centroids outside C-shaped or multipart ZCTAs.
echo "== geometry sidecar =="
$MS mapshaper build/zcta-master.json -points inner \
  -each 'lon = +this.x.toFixed(6), lat = +this.y.toFixed(6)' \
  -filter-fields ZCTA5CE20,lon,lat,bw,bs,be,bn \
  -o public/data/zcta-geom.csv format=csv

# mapshaper omits the final newline, so wc -l minus the header gives 33,779 instead of 33,780.
EXPECT=$(awk 'END{print NR-1}' public/data/zcta-geom.csv)
echo "== coverage against ${EXPECT} source features =="
# Drops were under 0.12 px; only absences under 0.5 px pass.
# The old 500 KB raw cap dates from dropping features to save space.
# The 1 MB cap leaves headroom above the measured worst tile of 806,400 B at z2.
node scripts/geometry/verify_coverage.mjs build/us_zip_codes.pmtiles \
  --expect "$EXPECT" --min 2 --max 10 --max-tile-bytes 1000000 \
  --sizes public/data/zcta-geom.csv \
  --report build/coverage-after.json

echo
echo "== sizes =="
ls -l build/us_zip_codes.pmtiles public/data/zcta-geom.csv
echo
echo "Lock file to update: $LOCK"
