import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = `
import {compare, formatted, inputValue, number, numeric, string, text} from "safe-bash-command-awk/awk-values";
import {arithmetic, bitwise, counter, decodeString, fieldWidths, fixedFields, strtonum} from ${JSON.stringify(fileURLToPath(new URL("../node_modules/safe-bash-command-awk/dist/float.js", import.meta.url)))};
export function run() {
  const order = compare(numeric(strtonum("+nan")), numeric(0), "%.6g");
  return {
    counters: [1.5, -1.5, 1e20, Infinity, NaN].map(value => counter(value).toString()),
    widths: [...fieldWidths("1:2 3 *")],
    fixed: [...fixedFields([1, 2, 0, 3, 0, 4294967295], 9)],
    widthErrors: ["0:2", "4294967296", "* 2"].map(source => {
      try {return [...fieldWidths(source)];} catch (error) {return error.message;}
    }),
    escapes: ["x80", "xff", "400", "777", "x4142", ""].map(spelling =>
      Array.from(decodeString(String.fromCharCode(92) + spelling), byte => byte.charCodeAt(0))),
    modifiers: ["%ld", "%hd", "%Lf"].map(format => formatted(format, [numeric(123)], text)),
    formatErrors: ["%d %d", "%*d", "%.*f", "%999999999999999999999999d"].map(format => {
      try {formatted(format, [numeric(1)], text); return null;} catch (error) {return error.message;}
    }),
    initialNaNs: Array.from({length: 16}, (_, index) => index % 2 ? "+nan" : "-nan").map(spelling => [
      formatted("%g", [numeric(strtonum(spelling))], text),
      formatted("%g", [inputValue(spelling)], text),
      formatted("%g", [numeric(number(string(spelling)))], text),
    ]),
    formatting: [["%.0f", 2.5], ["%+.0f", -0], ["%.0f", 1e21], ["%.100g", .000125], ["%.1g", Number.MIN_VALUE]]
      .map(([format, value]) => formatted(format, [numeric(value)], text)),
    integers: [["%#.0o", 0], ["%#.0x", 0], ["%+012d", -.5], ["%u", -1], ["%x", 4294967296], ["%#o", 1e20]]
      .map(([format, value]) => formatted(format, [numeric(value)], text)),
    nonfinite: ["%010g", "%10.8d", "%#x", "%G", "%8s", "%.2s"]
      .map(format => formatted(format, [numeric(strtonum("-nan"))], text)),
    conversions: [strtonum("0777"), strtonum("0129"), strtonum("0x10000000000000000")],
    input: [inputValue("\\v0\\f").kind, number(inputValue("\\f-2\\v")), inputValue("+nan").kind,
      Number.isNaN(number(inputValue("+nan"))), Object.is(number(string("-0x10")), 0),
      inputValue("1\\u00a0").kind, number(string("2😀")), number(string(""))],
    bitwise: [bitwise("compl", [1]), bitwise("or", [9007199254740992, 1]), bitwise("lshift", [3, 18446744073709551616])],
    arithmetic: [arithmetic("^", 1, NaN), arithmetic("^", -1, Infinity), arithmetic("^", 2.5, 2.5),
      arithmetic("*", Number.MAX_VALUE, 2) === Infinity, Object.is(arithmetic("/", 1, -Infinity), -0)],
    comparisons: [order === 0, order !== 0, order < 0, order <= 0, order > 0, order >= 0],
  };
}`;

it.each(["browser", "workerd"] as const)("shares AWK numeric behavior in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/awk",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "awk"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController, setTimeout, clearTimeout, performance,
      awk: undefined as {run(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(context.awk!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://awk.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual({
    counters: ["1", "-1", ...Array(3).fill("-9223372036854775808")],
    widths: [[1, 2], [0, 3], [0, 4294967295]],
    fixed: [[1, 3], [3, 6], [6, 9]],
    widthErrors: Array(3).fill("invalid FIELDWIDTHS value"),
    escapes: [[128], [255], [0], [255], [65, 52, 50], [92]],
    modifiers: ["123", "123", "123.000000"],
    formatErrors: ["not enough arguments for format", "not enough arguments for format", "not enough arguments for format", "excessive format width or precision"],
    initialNaNs: Array.from({length: 16}, (_, index) => Array(3).fill(index % 2 ? "+nan" : "-nan")),
    formatting: ["2", "-0", "1000000000000000000000", "0.000125000000000000002602085213965210641617886722087860107421875", "5e-324"],
    integers: ["0", "0", "+00000000000", "18446744073709551615", "100000000", "1.00000e+20"],
    nonfinite: ["      -nan", "      -nan", "-nan", "-NAN", "    -nan", "-n"],
    conversions: [511, 129, 18446744073709551616],
    input: ["numeric", -2, "numeric", true, true, "string", 2, 0],
    bitwise: [18014398509481982, 1, 0],
    arithmetic: [1, 1, 9.882117688026186, true, true],
    comparisons: [false, true, false, false, false, false],
  });
});

it("keeps the AWK Wasm loader conditional in the published command package", async () => {
  const bundle = await build({bundle: true, platform: "browser", format: "esm", write: false, metafile: true,
    external: ["#awk-wasm"], outfile: "/memory/awk.js",
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports).filter(item => item.path === "#awk-wasm"))
    .toEqual([{path: "#awk-wasm", kind: "import-statement", external: true}]);
  const root = new URL("../node_modules/safe-bash-command-awk/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  expect(manifest.imports["#awk-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#awk-wasm"]) as string[]) {
    expect(await readFile(new URL(target, root), "utf8")).toContain("loadWasm");
  }
});
