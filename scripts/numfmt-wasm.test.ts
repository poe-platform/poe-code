import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {resolveBrowserShellBuild} from "./bundle-safe-bash.mjs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = `
import {parseNumber, scaleNumber, formatNumber, unitSize} from "./packages/safe-bash-command-numfmt/src/numeric.ts";
import {fields} from "./packages/safe-bash-command-numfmt/src/selection.ts";
export function run() {
  return [
    formatNumber(parseNumber("9007199254740993"), 0n, 0, 0, "from-zero").text,
    formatNumber(parseNumber("1", "1", 10), 0n, 10, 0, "up").text,
    formatNumber(parseNumber("", "9999999999", 10), 0n, 10, 0, "down").text,
    formatNumber(scaleNumber(parseNumber("8192", "1", 12), 1024, 1), 0n, 0, 0, "from-zero").text,
    formatNumber(parseNumber("1000"), undefined, 0, 1000, "from-zero").text,
    ...["+1", "  +2Ki", "1 ", "K", " K", "18446744073709551615", "18446744073709551616", "0".repeat(1_000_000) + "2Ki"]
      .map(value => unitSize(value).toString()),
    fields("3-5,1-3", false, 2).map(range => range.map(String)),
    fields("4294967296,18446744073709551614", false, 2).map(range => range.map(String)),
  ];
}`;

it.each(["browser", "workerd"] as const)("shares numfmt extended precision in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/numfmt",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "numfmt"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, WebAssembly, atob, AbortSignal,
      numfmt: undefined as {run(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(context.numfmt!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://numfmt.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual(["9007199254740993", "2", "0", "8388609", "1.0",
    "1", "2048", "0", "1000", "0", "18446744073709551615", "0", "2048",
    [["1", "5"]], [["4294967296", "4294967296"], ["18446744073709551614", "18446744073709551614"]]]);
});

it("keeps the numfmt Wasm loader conditional in the shared shell bundle", async () => {
  const options = resolveBrowserShellBuild(process.cwd());
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/numfmt.js", splitting: false,
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports).filter(item => item.path === "#numfmt-wasm"))
    .toEqual([{path: "#numfmt-wasm", kind: "import-statement", external: true}]);
  expect(options.entryPoints["numfmt/module"]).toContain("safe-bash-command-numfmt/dist/module.js");
  expect(options.entryPoints["numfmt/module.workerd"]).toContain("safe-bash-command-numfmt/dist/module.workerd.js");
});
