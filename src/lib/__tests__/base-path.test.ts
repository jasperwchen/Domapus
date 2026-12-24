import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

import { inlineScript } from "@/test/inline-script";

const BOUNCE = inlineScript("public/404.html", "spaPath");
const RESTORE = inlineScript("index.html", "spaPath");

function execute(script: string, requested: string, stored: string | null = null, blocked = false) {
  const location = new URL(requested, "https://example.com");
  let url: string | null = null;
  const values = new Map<string, string>();
  if (stored !== null) values.set("spaPath", stored);
  const storage = {
    setItem: (key: string, value: string) => void values.set(key, value),
    getItem: (key: string) => {
      if (blocked) throw Error("blocked");
      return values.get(key) ?? null;
    },
    removeItem: (key: string) => void values.delete(key),
  };
  const window = {
    location: {
      pathname: location.pathname, search: location.search, hash: location.hash,
      replace: (next: string) => { url = next; },
    },
    history: { replaceState: (_state: unknown, _title: string, next: string) => { url = next; } },
  };
  new Function("window", "sessionStorage", script)(window, storage);
  return { url: url as string | null, stored: values.get("spaPath") ?? null };
}

const bounce = (path: string) => execute(BOUNCE, path);
const restore = (path: string, stored: string | null, blocked = false) => {
  const result = execute(RESTORE, path, stored, blocked);
  return { url: result.url ?? path, leftInStorage: result.stored };
};

function journey(requested: string) {
  const { url, stored } = bounce(requested);
  return url === null ? requested : restore(url, stored).url;
}

describe("deep links survive the GitHub Pages 404 bounce", () => {
  it.each([
    ["production", "/Domapus/methodology"],
    ["production, unknown route", "/Domapus/nope"],
    ["PR preview", "/Domapus/pr-preview/pr-5/methodology"],
    ["PR preview, nested", "/Domapus/pr-preview/pr-42/a/b"],
  ])("%s: %s round-trips to itself", (_label, path) => {
    expect(journey(path)).toBe(path);
  });

  it("keeps the query string and hash", () => {
    const b = bounce("/Domapus/methodology?metric=median_sale_price#reliability");
    expect(b.url).toBe("/Domapus/?metric=median_sale_price#reliability");
    expect(b.stored).toBe("methodology?metric=median_sale_price#reliability");
  });

  it("bounces a preview deep link into that preview, not production", () => {
    expect(bounce("/Domapus/pr-preview/pr-5/methodology").url)
      .toBe("/Domapus/pr-preview/pr-5/");
  });

  it.each(["/Domapus/", "/Domapus/index.html", "/Domapus/pr-preview/pr-5/", "/Domapus/pr-preview/pr-5/index.html"])(
    "does not bounce the app shell itself: %s",
    (shell) => {
      expect(bounce(shell).url).toBeNull();
    },
  );
});

describe("the restore refuses anything it should not act on", () => {
  it.each([
    ["nothing stored", null],
    ["an absolute path from an older format", "/Domapus/methodology"],
    ["a protocol-relative URL", "//example.invalid/x"],
    ["an empty value", ""],
  ])("ignores %s", (_label, stored) => {
    expect(restore("/Domapus/", stored).url).toBe("/Domapus/");
  });

  it("survives sessionStorage throwing, as it does in some privacy modes", () => {
    expect(restore("/Domapus/", "methodology", true).url).toBe("/Domapus/");
  });

  // Stored paths resolve against whichever deployment loaded this shell.
  it.each([
    ["production", "/Domapus/", "/Domapus/methodology"],
    ["a PR preview", "/Domapus/pr-preview/pr-5/", "/Domapus/pr-preview/pr-5/methodology"],
    ["the dev server", "/", "/methodology"],
    ["index.html named explicitly", "/Domapus/index.html", "/Domapus/methodology"],
  ])("resolves a stored path against %s", (_label, shell, expected) => {
    expect(restore(shell, "methodology")).toEqual({ url: expected, leftInStorage: null });
  });
});

describe("the restore runs before anything reads the URL", () => {
  const html = readFileSync("index.html", "utf8");

  it.each(["googletagmanager.com/gtm.js", "__domapusBoot"])("restores the URL before %s", reader => {
    expect(html.indexOf("spaPath")).toBeLessThan(html.indexOf(reader));
  });

  it("is inline in <head>, not a module, which would defer past the router", () => {
    expect(html.slice(0, html.indexOf("spaPath"))).not.toMatch(/<body/i);
    expect(RESTORE).not.toContain("import ");
  });
});
