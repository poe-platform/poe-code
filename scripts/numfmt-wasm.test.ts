import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {readFileSync, existsSync} from "node:fs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = `
import {parseDecimal, parseSuffix, parseFormat, parseNumber, scaleNumber, formatNumber, unitSize, integerOption} from "./packages/safe-bash-command-numfmt/src/numeric.ts";
import {fields} from "./packages/safe-bash-command-numfmt/src/selection.ts";
import {numericLocale, localizeNumber} from "./packages/safe-bash-command-numfmt/src/locale.ts";
import {byteText, textBytes} from "./packages/safe-bash-command-numfmt/src/presentation.ts";
import {displayWidth} from "./packages/safe-bash-command-numfmt/src/padding.ts";
export function run() {
  const parsed = parseDecimal(new TextEncoder().encode("-.125Ki"));
  const overflow = parseDecimal(new TextEncoder().encode("0".repeat(1_000_000) + "9".repeat(34)));
  const bytes = Uint8Array.from({length: 8207}, (_, index) => index % 256).subarray(7, 8200);
  const text = byteText(bytes);
  return [
    text.length === bytes.length && bytes.every((value, index) => text.charCodeAt(index) === value),
    textBytes(text).every((value, index) => value === bytes[index]),
    formatNumber(parseNumber("9007199254740993"), 0n, 0, 0, "from-zero").text,
    formatNumber(parseNumber("1", "1", 10), 0n, 10, 0, "up").text,
    formatNumber(parseNumber("", "9999999999", 10), 0n, 10, 0, "down").text,
    formatNumber(scaleNumber(parseNumber("8192", "1", 12), 1024, 1), 0n, 0, 0, "from-zero").text,
    formatNumber(parseNumber("1000"), undefined, 0, 1000, "from-zero").text,
    ...["+1", "  +2Ki", "1 ", "K", " K", "18446744073709551615", "18446744073709551616", "0".repeat(1_000_000) + "2Ki"]
      .map(value => unitSize(value).toString()),
    fields("3-5,1-3", false, 2).map(range => range.map(String)),
    fields("4294967296,18446744073709551614", false, 2).map(range => range.map(String)),
    [formatNumber(parsed.value, 3n, 3, 0, "from-zero").text, parsed.end, parsed.precision, parsed.work, parsed.loss, parsed.error],
    [overflow.error, overflow.work],
    String(parseFormat(new TextEncoder().encode("%-4294967296f")).width),
    String(parseFormat(new TextEncoder().encode("%.9223372036854775807f")).precision),
    ...[true, false].flatMap(header => ["18446744073709551615", "-9223372036854775807", "-9223372036854775808", "  +2"]
      .map(value => integerOption(new TextEncoder().encode(value), header).toString())),
    parseSuffix(new TextEncoder().encode(" \0iX"), 1, 1),
    parseSuffix(new TextEncoder().encode("·Ki"), 4, 1, new TextEncoder().encode("·")),
    localizeNumber(formatNumber(parseDecimal(new TextEncoder().encode("1.234,5"), ",", ".").value,
      1n, 1, 0, "from-zero").text, numericLocale("de_DE.UTF-8"), true),
    localizeNumber("123456789", numericLocale("en_IN.UTF-8"), true),
    ...["1é", "1字", "1😀", "1e\\u0301", "1\\u202f234"].map(value => displayWidth(byteText(new TextEncoder().encode(value)), true)),
  ];
}`;

it.each(["browser", "workerd"] as const)("shares numfmt extended precision in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/numfmt",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "numfmt"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, WebAssembly, atob, AbortSignal, AbortController,
      numfmt: undefined as {run(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(context.numfmt!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://numfmt.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual([true, true, "9007199254740993", "2", "0", "8388609", "1.0",
    "1", "2048", "0", "1000", "0", "18446744073709551615", "0", "2048",
    [["1", "5"]], [["4294967296", "4294967296"], ["18446744073709551614", "18446744073709551614"]],
    ["-0.125", 5, 3, 3, false, 0], [2, 1_000_033], "-4294967296", "9223372036854775807",
    "18446744073709551615", "0", "0", "2", "0", "-9223372036854775807", "0", "2",
    {error: 0, resetPrecision: true, power: 0, base: 1024, end: 3},
    {error: 0, resetPrecision: true, power: 1, base: 1024, end: 4}, "1.234,5", "12,34,56,789", 2, 3, 3, 2, 5]);
});

it("keeps the numfmt Wasm loader conditional in the command package", async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#numfmt-wasm"]};
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/numfmt.js", splitting: false,
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports).filter(item => item.path === "#numfmt-wasm"))
    .toEqual([{path: "#numfmt-wasm", kind: "import-statement", external: true}]);
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-numfmt/package.json", import.meta.url), "utf8"));
  expect(manifest.imports["#numfmt-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#numfmt-wasm"]) as string[])
    expect(existsSync(new URL("../packages/safe-bash-command-numfmt/" + target, import.meta.url))).toBe(true);
});
