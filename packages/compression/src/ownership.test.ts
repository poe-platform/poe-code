import { realpathSync } from "node:fs";
import { dirname, relative } from "node:path";
import { findPackageJSON } from "node:module";
import { expect, it } from "vitest";
import { build } from "esbuild";

it("bundles the pure codec for Workers with no external imports or consumer return dependencies", async () => {
  const result = await build({ entryPoints: ["packages/compression/src/index.ts"], bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", write: false, metafile: true, loader: {".wasm": "copy"}, outdir: "out/compression-worker" });
  for (const output of Object.values(result.metafile!.outputs)) expect(output.imports.filter(entry => entry.external)).toEqual([]);
  const binary = result.outputFiles.find(file => file.path.endsWith(".wasm"));
  expect(binary).toBeDefined();
  expect(WebAssembly.Module.imports(new WebAssembly.Module(new Uint8Array(binary!.contents)))).toEqual([]);
  const codec = relative(process.cwd(), realpathSync(dirname(findPackageJSON("safe-bash-byte-codec-engine", import.meta.url)!))) + "/";
  for (const input of Object.keys(result.metafile!.inputs)) {
    expect(input.startsWith("packages/compression/") || input.startsWith(codec), input).toBe(true);
  }
});
