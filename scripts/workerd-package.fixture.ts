import path from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { beforeAll, expect, it } from "vitest";

export function portableEntries(entries: string[], sources: string[] = []): void {
  it.each(sources)("%s bundles without Node builtins", async entry => {
    await build({ entryPoints: [entry], bundle: true, conditions: ["workerd"], platform: "browser", format: "esm", write: false,
      loader: { ".wasm": "copy" }, outdir: "out/workerd-entrypoints" });
  });
  it.each(entries)("%s bundles for workerd", async specifier => {
    const result = await build({ stdin: { contents: `export * from ${JSON.stringify(specifier)};`, resolveDir: path.dirname(process.env.npm_package_json!) },
      tsconfigRaw: {}, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", write: false,
      loader: { ".wasm": "copy" }, outdir: "out/workerd-entrypoints" });
    for (const file of result.outputFiles.filter(file => file.path.endsWith(".wasm")))
      expect(WebAssembly.validate(file.contents)).toBe(true);
  });
}

export function conditionalExports(directory: string): void {
  const pkg = JSON.parse(readFileSync(`packages/${directory}/package.json`, "utf8"));
  const routes = Object.entries(pkg.exports).filter(([subpath, value]) => value && typeof value === "object" && "browser" in value && !subpath.includes("*")) as [string, { browser: string | null }][];
  let resolved: Record<string, string>;
  beforeAll(() => {
    const specifiers = routes.map(([route]) => pkg.name + route.slice(1));
    resolved = JSON.parse(execFileSync(process.execPath, ["--conditions=workerd", "--input-type=module", "-e",
      `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(specifiers)}.map(specifier => { try { return [specifier, import.meta.resolve(specifier)]; } catch (error) { return [specifier, error.code]; } }))));`
    ], { cwd: path.resolve("packages", directory), encoding: "utf8" }));
  });
  it.each(routes)("%s selects its portable export", (route, conditions) => {
    const result = resolved[pkg.name + route.slice(1)]!;
    if (conditions.browser === null) expect(result).toBe("ERR_PACKAGE_PATH_NOT_EXPORTED");
    else expect(result.endsWith(conditions.browser.slice(1))).toBe(true);
  });
}
