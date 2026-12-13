import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

test("mktemp and compression staging browser graphs need no Node crypto", async () => {
  const platform = fileURLToPath(new URL("../../browser/platform.mjs", import.meta.url));
  const peers = ["node:stream", "node:stream/promises", "node:zlib"];
  const result = await build({
    entryPoints: ["metadata/mktemp.ts", "bytes/compression/files.ts"].map(entry => fileURLToPath(new URL(`../../src/commands/${entry}`, import.meta.url))),
    outdir: "out/issue-672-random-graph", bundle: true, write: false, metafile: true,
    platform: "browser", format: "esm", target: "es2022", conditions: ["workerd", "worker", "browser"],
    external: ["@poe-code/safe-fs", ...peers], loader: { ".wasm": "binary" },
    alias: { "node:path": platform, "node:stream/web": platform }, inject: [platform], logLevel: "silent",
  });
  const external = Object.values(result.metafile!.outputs).flatMap(output => output.imports).filter(imported => imported.external);
  for (const imported of external) assert.ok(imported.path.startsWith("@poe-code/safe-fs/") || peers.includes(imported.path), imported.path);
});
