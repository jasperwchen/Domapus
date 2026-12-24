"""Direct ZIP-indexed paint bytes (100,000 bytes, about 24 KB gzipped)."""

import hashlib
import logging
from pathlib import Path

from .classify import CLASSES
from .contracts import PipelineError

log = logging.getLogger(__name__)

ZIP_SPACE = 100_000

# `class + 1` in four bits: class 15 would encode as 0x10 and read back as tier 1.
# The upper two bits are reserved; bits 4-5 hold the metric-invariant sale-price tier.
MAX_CLASSES = 15
if CLASSES > MAX_CLASSES:
    raise PipelineError(
        f"paint: {CLASSES} classes will not fit the byte layout. `class + 1` lives in "
        f"bits 0-3, so class {MAX_CLASSES} encodes to 0x10 and reads back as "
        f"reliability tier 1 with no class. Widen the field or lower CLASSES."
    )
MAX_LEGAL_BYTE = (3 << 4) | CLASSES

# Preserve the legacy flag for release digest stability.
FADE_EXEMPT = ("active_listings",)


def encode(records: dict, metric: str) -> bytes:
    table = bytearray(ZIP_SPACE)
    key = f"class_{metric}"

    for zip_code, rec in records.items():
        cls = rec.get(key)
        if cls is None:
            continue
        idx = int(zip_code)
        if not 0 <= idx < ZIP_SPACE:
            raise PipelineError(
                f"paint[{metric}]: ZIP {zip_code!r} is outside the {ZIP_SPACE:,}-byte "
                f"address space. The direct-index layout assumes 5-digit ZIPs."
            )
        if not 0 <= cls < CLASSES:
            raise PipelineError(
                f"paint[{metric}]: ZIP {zip_code} has class {cls}, expected 0..{CLASSES - 1}"
            )

        tier = rec.get("rel") or 0
        if not 0 <= tier <= 3:
            raise PipelineError(f"paint[{metric}]: ZIP {zip_code} has tier {tier}, expected 0..3")

        byte = (tier << 4) | (cls + 1)
        if byte > MAX_LEGAL_BYTE:
            raise PipelineError(
                f"paint[{metric}]: ZIP {zip_code} encodes to {byte:#04x}, above the "
                f"legal maximum {MAX_LEGAL_BYTE:#04x}. Bits 6-7 are reserved."
            )
        table[idx] = byte

    if not any(table):
        raise PipelineError(f"paint[{metric}]: every byte is zero — no ZIP was classed")

    return bytes(table)


def write(records: dict, metrics, out_dir: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    assets = {}

    for metric in metrics:
        blob = encode(records, metric)
        digest = hashlib.sha256(blob).hexdigest()
        name = f"{metric}-{digest[:8]}.u8"
        (out_dir / name).write_bytes(blob)

        nonzero = len(blob) - blob.count(0)
        top = max(blob)
        assets[metric] = {
            "file": f"paint/{name}",
            "bytes": len(blob),
            "sha256": digest,
            "zips_set": nonzero,
            "max_byte": top,
            "fade_exempt": metric in FADE_EXEMPT,
        }
        log.info("Paint %s: %s ZIPs set, max byte %#04x -> %s", metric, f"{nonzero:,}", top, name)

    return assets


def assert_files_match_classes(records: dict, assets: dict, out_dir: Path) -> None:
    """Verify disk bytes against assigned classes and tiers."""
    failures = []

    for metric, asset in assets.items():
        blob = (out_dir / Path(asset["file"]).name).read_bytes()
        if len(blob) != ZIP_SPACE:
            failures.append(f"  {metric}: file is {len(blob):,} bytes, expected {ZIP_SPACE:,}")
            continue
        if hashlib.sha256(blob).hexdigest() != asset["sha256"]:
            failures.append(f"  {metric}: file on disk does not match its declared sha256")
            continue

        key = f"class_{metric}"
        for zip_code, rec in records.items():
            byte = blob[int(zip_code)]
            want_cls = rec.get(key)
            got_cls = (byte & 0x0F) - 1
            if got_cls != (-1 if want_cls is None else want_cls):
                failures.append(
                    f"  {metric} ZIP {zip_code}: paint says class {got_cls}, "
                    f"snapshot says {want_cls}"
                )
                break
            if got_cls >= 0:
                want_tier = rec.get("rel") or 0
                got_tier = (byte >> 4) & 0x03
                if got_tier != want_tier:
                    failures.append(
                        f"  {metric} ZIP {zip_code}: paint says tier {got_tier}, "
                        f"snapshot rel is {want_tier}"
                    )
                    break

    if failures:
        raise PipelineError(
            "paint: cross-artifact contract violated — the map and the detail "
            "panel would disagree about the same ZIP.\n" + "\n".join(failures)
        )
    log.info("Paint: cross-artifact assertion passed for %d metrics", len(assets))
