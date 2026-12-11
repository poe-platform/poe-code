import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {readFileSync, existsSync} from "node:fs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = `
import {parseSize} from "./packages/safe-bash-command-truncate/src/numeric.ts";
export function run() {
  return ["-9223372036854775808", "9223372036854775807", "0".repeat(131077) + "2KiB", "8E", "<-1", "%0", "  < 1x"]
    .map(input => {const result = parseSize(new TextEncoder().encode(input), "absolute"); return {...result, value: String(result.value)};});
}`;

it.each(["browser", "workerd"] as const)("shares truncate size parsing in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/truncate",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "truncate"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, Uint8Array, WebAssembly, atob,
      truncate: undefined as {run(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(context.truncate!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://truncate.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual([
    {value: "-9223372036854775808", mode: "relative", error: 0, start: 0},
    {value: "9223372036854775807", mode: "absolute", error: 0, start: 0},
    {value: "2048", mode: "absolute", error: 0, start: 0},
    {value: "0", mode: "absolute", error: 2, start: 0},
    {value: "0", mode: "absolute", error: 3, start: 1},
    {value: "0", mode: "absolute", error: 4, start: 1},
    {value: "0", mode: "absolute", error: 1, start: 4},
  ]);
});

it("keeps the truncate Wasm loader conditional in the command package", async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#truncate-wasm"]};
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/truncate.js", splitting: false,
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: "#truncate-wasm", kind: "import-statement", external: true}]);
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-truncate/package.json", import.meta.url), "utf8"));
  expect(manifest.imports["#truncate-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#truncate-wasm"]) as string[])
    expect(existsSync(new URL("../packages/safe-bash-command-truncate/" + target, import.meta.url))).toBe(true);
});
