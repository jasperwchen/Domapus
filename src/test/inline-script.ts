import { readFileSync } from "node:fs";

// Run the shipped scripts because dev and preview servers bypass the real 404 bounce.
export function inlineScript(file: string, needle: string): string {
  const html = readFileSync(file, "utf8");
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map(match => match[1]).find(source => source.includes(needle));
  if (!script) throw new Error(`${file} has no inline script containing ${needle}`);
  return script;
}
