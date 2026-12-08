"""Check upstream against the published manifest with `python -m pipeline.probe`."""

import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from . import sources

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"
LIVE_MANIFEST = ROOT / "public" / "data" / "manifest.json"

log = logging.getLogger("pipeline")


def read_manifest(path: Path) -> dict:
    """The published manifest, or {} if there is none we can read."""
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        log.warning("Could not read the live manifest %s: %s", path, e)
        return {}


def check(live_manifest: Path, *, force: bool = False) -> tuple[dict[str, dict], dict[str, str], bool]:
    """Probe both feeds and return their details, fingerprints, and whether to stop."""
    probes = {
        label: sources.probe(url, label)
        for label, url in (("redfin", sources.REDFIN_URL), ("zhvi", sources.ZHVI_URL))
    }
    fingerprints = {label: sources.fingerprint(info) for label, info in probes.items()}
    previous = read_manifest(live_manifest).get("fingerprints", {})
    unchanged = bool(previous) and previous == fingerprints and not force
    if unchanged:
        log.info("Upstream unchanged (fingerprint %s). Nothing to do.", fingerprints)
    return probes, fingerprints, unchanged


def write_report(build: Path, stage: str, status: str, **fields) -> None:
    """Write a stage receipt in the format the pipeline checks and uploads."""
    build.mkdir(parents=True, exist_ok=True)
    path = build / f"{stage}_report.json"
    path.write_text(
        json.dumps({"stage": stage, "status": status,
                    "at": datetime.now(timezone.utc).isoformat(), **fields},
                   indent=2, default=str),
        encoding="utf-8",
    )


def main() -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    force = os.environ.get("FORCE_REBUILD") == "true"
    try:
        probes, fingerprints, unchanged = check(LIVE_MANIFEST, force=force)
    except sources.PipelineError as e:
        log.error("Pipeline failed: %s", e)
        write_report(BUILD, "failure", "failed", error=str(e))
        return 1
    fields = {"unchanged": True} if unchanged else {}
    write_report(BUILD, "s0_probe", "ok", probes=probes, fingerprints=fingerprints, **fields)
    return 0


if __name__ == "__main__":
    sys.exit(main())
