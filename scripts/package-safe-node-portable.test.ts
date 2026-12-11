import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";

it("initializes the built portable Node command without native providers or Node globals", async () => {
  const directory = fileURLToPath(new URL("../packages/safe-bash-command-node/", import.meta.url));
  const artifact = await build({
    entryPoints: [directory + "dist/commands/node/browser.js"],
    bundle: true, write: false, platform: "browser", format: "cjs", metafile: true
  });
  expect(Object.values(artifact.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const inputs = Object.keys(artifact.metafile!.inputs);
  for (const native of ["host.js", "values.js", "worker-provider.js"])
    expect(inputs.some(name => name.endsWith(`/commands/node/${native}`))).toBe(false);
  expect(inputs.some(name => !name.split("/").includes("node_modules") && name.includes("/src/"))).toBe(false);
  const module = { exports: {} as { createNodeCommand(): { name: string } } };
  runInContext(artifact.outputFiles[0]!.text, createContext({ module, exports: module.exports,
    TextEncoder, TextDecoder, URL, AbortController, AbortSignal, setTimeout, clearTimeout }));
  expect(module.exports.createNodeCommand().name).toBe("node");
});
