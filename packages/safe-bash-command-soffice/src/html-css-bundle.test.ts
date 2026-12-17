import assert from "node:assert/strict";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

it("bundles CSS lengths without runtime filesystem data", async () => {
  const result = await build({
    entryPoints: [new URL("./html-css-length.ts", import.meta.url).pathname],
    bundle: true, platform: "node", format: "cjs", write: false,
  });
  const context = { module: { exports: {} as typeof import("./html-css-length.js") } };
  runInNewContext(result.outputFiles[0]!.text, context);
  assert.equal(context.module.exports.cssLength({ type: "Dimension", value: "2", unit: "in" }), 144);
  assert.equal(context.module.exports.cssLength({ type: "Dimension", value: "16", unit: "p\\78" }), 12);
});
