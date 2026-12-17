import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {readFileSync, existsSync} from "node:fs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = `
import {formatFloat, formatInteger, printfInteger, quotedNumber, quotePrintf, widePrintf} from "./packages/safe-bash-command-printf/src/numeric.ts";
import {numericLocale} from "./packages/safe-bash-command-printf/src/locale.ts";
import {printfTime} from "./packages/safe-bash-command-printf/src/printf-time.ts";
import {encodeLocale, legacyQuote, legacyWide} from "./packages/safe-bash-command-printf/src/character-locale.ts";
export async function run() {
  return [
    formatFloat("0".repeat(20000) + "1", "g", undefined, "", 0),
    formatFloat("1,5", "f", 1, "", 0, numericLocale("de_DE.UTF-8")),
    {text: formatInteger(1234567n, "d", undefined, "'", 0, numericLocale("fr_FR.UTF-8"))},
    formatFloat("9007199254740993", "f", 0, "", 0),
    formatFloat("1.5", "a", undefined, "", 0),
    formatFloat("2", "e", 1, "+", 0),
    formatFloat("2", "f", 0, "#", 0),
    formatFloat("-1e-5000", "g", undefined, "", 0),
    {text: printfInteger(" ".repeat(12299) + "-0B101", false).value.toString()},
    {text: printfInteger("18446744073709551615", true).value.toString()},
    {text: formatInteger(18446744073709551615n, "X", undefined, "#", 0)},
    {text: formatInteger(-42n, "d", 4, "-0", 8)},
    {text: new TextDecoder().decode(await quotePrintf(new Uint8Array([195, 169, 255]), true, new AbortController().signal))},
    await widePrintf(new Uint8Array([252, 132, 128, 128, 128, 128, 97]), false, 1, new AbortController().signal)
      .then(result => ({bytes: Array.from(result.bytes), characters: result.characters})),
    await widePrintf(new Uint8Array([195, 169, 255]), false, 1, new AbortController().signal)
      .then(result => ({bytes: Array.from(result.bytes), characters: result.characters})),
    {text: String(quotedNumber(new Uint8Array([252, 132, 128, 128, 128, 128]), true))},
    {text: await printfTime("%EY|%Od", 1704450030n, {LC_TIME: "ja_JP.UTF-8", TZ: "UTC0"}, new AbortController().signal)},
    {bytes: Array.from(await encodeLocale("あ", "eucjp", new AbortController().signal))},
    {bytes: Array.from(await legacyQuote(new Uint8Array([164, 162, 255]), "eucjp", new AbortController().signal, false))},
    await legacyWide(new Uint8Array([164, 162, 120]), "eucjp", false, 1, new AbortController().signal)
      .then(result => ({bytes: Array.from(result.bytes), characters: result.characters}))
  ];
}`;

it.each(["browser", "workerd"] as const)("shares printf extended precision in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/printf",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "printf"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {AbortSignal, AbortController, TextEncoder, TextDecoder, Uint8Array, WebAssembly, atob, setTimeout, clearTimeout,
      printf: undefined as {run(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(await context.printf!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://printf.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual([{text: "1"}, {text: "1,5"}, {text: "1\u202f234\u202f567"}, {text: "9007199254740993"}, {text: "0xcp-3"}, {text: "+2.0e+00"}, {text: "2."}, {text: "-0", error: "Numerical result out of range"}, {text: "-5"}, {text: "18446744073709551615"}, {text: "0XFFFFFFFFFFFFFFFF"}, {text: "-0042   "}, {text: "$'é\\377'"},
    {bytes: [252, 132, 128, 128, 128, 128], characters: 1}, {bytes: [], characters: 1}, {text: "67108864"}, {text: "令和06年|五"}, {bytes: [164, 162]},
    {bytes: [36, 39, 164, 162, 92, 51, 55, 55, 39]}, {bytes: [164, 162], characters: 1}]);
});

it("keeps the printf Wasm loader conditional in the command package", async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#printf-wasm"]};
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/printf.js", splitting: false,
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports).filter(item => item.path === "#printf-wasm"))
    .toEqual([{path: "#printf-wasm", kind: "import-statement", external: true}]);
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-printf/package.json", import.meta.url), "utf8"));
  expect(manifest.imports["#printf-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#printf-wasm"]) as string[])
    expect(existsSync(new URL("../packages/safe-bash-command-printf/" + target, import.meta.url))).toBe(true);
});
