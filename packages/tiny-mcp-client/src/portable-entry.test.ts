import { build } from "esbuild";
import { expect, it } from "vitest";

it.each(["workerd", "browser"])("bundles HTTP directly under %s without Node shims", async condition => {
  const result = await build({
    entryPoints: ["packages/tiny-mcp-client/src/index.browser.ts"],
    mainFields: ["module", "main"], bundle: true, platform: "neutral", format: "esm", conditions: [condition],
    write: false, metafile: true, logLevel: "silent",

  });
  expect(Object.keys(result.metafile!.inputs).some(path => path.endsWith("spawn.node.ts") || path.endsWith("stream.node.ts"))).toBe(false);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
});
