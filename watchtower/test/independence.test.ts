import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The watchtower must not share code with what it checks: no import from the
 * relayer, the bitcoin-script toolkit, the spv-types crate, the SDK or a
 * Bitcoin parsing library. ESLint refuses the same imports.
 */
const root = path.resolve(import.meta.dir, "..");
const FORBIDDEN = [/relayer/, /bitcoin-script/, /spv-types/, /@writz\/sdk/, /packages\/sdk/, /bitcoinjs-lib/];
const IMPORT_RE = /(?:import|export)\s[^"'`]*?from\s*["'`]([^"'`]+)["'`]|import\(\s*["'`]([^"'`]+)["'`]\s*\)|require\(\s*["'`]([^"'`]+)["'`]\s*\)/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? files(full) : /\.(ts|mjs|js)$/.test(entry) ? [full] : [];
  });
}

describe("independence", () => {
  test("no source or test file imports relayer, bitcoin-script, spv-types or Bitcoin parsing code", () => {
    const offending: string[] = [];
    for (const file of [...files(path.join(root, "src")), ...files(path.join(root, "test"))]) {
      for (const m of readFileSync(file, "utf8").matchAll(IMPORT_RE)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? "";
        if (FORBIDDEN.some((re) => re.test(spec))) offending.push(`${path.relative(root, file)}: ${spec}`);
      }
    }
    expect(offending).toEqual([]);
  });

  test("package.json depends on nothing it checks", () => {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const offending = Object.entries(deps).filter(([name, spec]) => FORBIDDEN.some((re) => re.test(name) || re.test(spec)));
    expect(offending).toEqual([]);
    expect(deps["writz-lend"]).toBe("file:../packages/writz-lend");
  });
});
