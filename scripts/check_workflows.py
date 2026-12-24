"""Parse workflows and reject caller-controlled shell expansions.
Use a block scalar for commands containing colon-space; invalid YAML starts no jobs.
The pre-commit hook catches even CI breaking itself; CI requires PyYAML.
"""

import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOWS = ROOT / ".github" / "workflows"

# A caller-controlled reason containing $(...) once executed in run:. Use env instead.
UNTRUSTED_IN_RUN = re.compile(r"\$\{\{[^}]*\b(inputs|github\.event)\.")


def untrusted_expansions(doc: dict) -> list[str]:
    found = []
    for job_name, job in (doc.get("jobs") or {}).items():
        for i, step in enumerate((job or {}).get("steps") or []):
            run = step.get("run") if isinstance(step, dict) else None
            if isinstance(run, str) and UNTRUSTED_IN_RUN.search(run):
                label = step.get("name") or f"step {i + 1}"
                found.append(f"job '{job_name}', {label}")
    return found


def main() -> int:
    try:
        import yaml
    except ImportError:
        ci = bool(os.environ.get("CI"))
        message = (
            "check_workflows: PyYAML is not installed, so NO workflow was parsed. "
            "In CI that is the check silently not running, which is what this exit "
            "code is for. Fix the environment (PyYAML is pinned in requirements-dev.txt) "
            "rather than skipping."
        ) if ci else "check_workflows: PyYAML not installed, skipping"
        print(message, file=sys.stderr)
        return int(ci)

    files = sorted(WORKFLOWS.glob("*.yml")) + sorted(WORKFLOWS.glob("*.yaml"))
    if not files:
        print(f"check_workflows: no workflows found in {WORKFLOWS}", file=sys.stderr)
        return 1

    failures = []
    for path in files:
        try:
            doc = yaml.safe_load(path.read_text(encoding="utf-8"))
        except yaml.YAMLError as e:
            mark = getattr(e, "problem_mark", None)
            where = f" (line {mark.line + 1}, column {mark.column + 1})" if mark else ""
            problem = getattr(e, "problem", str(e))
            failures.append(f"{path.relative_to(ROOT)}: {problem}{where}")
            continue
        if not isinstance(doc, dict) or "jobs" not in doc:
            failures.append(f"{path.relative_to(ROOT)}: parsed, but has no 'jobs' mapping")
            continue
        failures.extend(
            f"{path.relative_to(ROOT)}: {where} expands inputs.* or github.event.* "
            "inside run:. Pass it through env: and quote the variable."
            for where in untrusted_expansions(doc)
        )

    if failures:
        print("Workflow check failed:", file=sys.stderr)
        for f in failures:
            print(f"  {f}", file=sys.stderr)
        print(
            "\nA workflow GitHub cannot parse starts no jobs and reports no error — "
            "the run is just named after the file path. Common cause: a plain scalar "
            'containing ": ". Use a block scalar (run: |).',
            file=sys.stderr,
        )
        return 1

    print(f"check_workflows: {len(files)} workflow(s) OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
