// Parse the workflows and reject caller-controlled shell expansions. GitHub starts no jobs and
// reports nothing for a workflow it cannot parse, so a broken ci.yml cannot catch itself.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";

const DIR = join(import.meta.dirname, "..", ".github", "workflows");
// A reason containing $(...) once executed inside run:. Pass it through env: instead.
const UNTRUSTED = /\$\{\{[^}]*\b(inputs|github\.event)\./;

export function problems(text) {
  let doc;
  try {
    doc = load(text);
  } catch (error) {
    const at = error.mark ? ` (line ${error.mark.line + 1}, column ${error.mark.column + 1})` : "";
    return [`${error.reason ?? error.message}${at}. A plain value containing ": " needs a block (run: |).`];
  }
  if (!doc?.jobs) return ["parsed, but has no 'jobs'"];
  return Object.entries(doc.jobs).flatMap(([job, body]) => (body.steps ?? []).flatMap((step, i) =>
    UNTRUSTED.test(step.run ?? "")
      ? [`job '${job}', ${step.name ?? `step ${i + 1}`} expands inputs.* or github.event.* inside run:. ` +
         "Pass it through env: and quote the variable."]
      : []));
}

if (import.meta.main) {
  const files = readdirSync(DIR).filter((name) => /\.ya?ml$/.test(name)).sort();
  const found = files.flatMap((name) =>
    problems(readFileSync(join(DIR, name), "utf8")).map((problem) => `  ${name}: ${problem}`));
  if (!files.length) found.push(`  no workflows found in ${DIR}`);
  if (found.length) {
    console.error(`Workflow check failed:\n${found.join("\n")}`);
    process.exit(1);
  }
  console.log(`check-workflows: ${files.length} workflows OK`);
}
