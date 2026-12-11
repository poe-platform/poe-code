import path from "node:path";
import {readFile} from "node:fs/promises";
import {createContext, runInContext} from "node:vm";
import {build, type BuildResult} from "esbuild";
import {beforeAll, it, expect} from "vitest";
const root = process.cwd();
const wasmAssets: {bytes: Uint8Array; module: WebAssembly.Module}[] = [];
let browserFixtureBuild: BuildResult;
beforeAll(async () => {
  const options = { absWorkingDir: root, bundle: true, write: false, metafile: true, platform: "browser" as const, conditions: ["workerd"], format: "esm" as const, target: "es2022", define: { "import.meta.url": JSON.stringify("https://fixtures.example/safe-packages-browser.js") }, outdir: path.join(root, "out/browser-fixture") };
  browserFixtureBuild = await build({ ...options,
    entryPoints: [path.join(root, "scripts/fixtures/safe-packages-browser.mjs")],
    minifyWhitespace: true,
    plugins: [{ name: "fixture-wasm", setup(builder) {
      builder.onLoad({ filter: /\.wasm$/ }, async args => {
        const bytes = new Uint8Array(await readFile(args.path));
        const module = await WebAssembly.compile(bytes);
        const index = wasmAssets.push({bytes, module}) - 1;
        return {contents: `export default globalThis.wasmModules[${index}];`, loader: "js"};
      });
    } }],
  });
});

it("executes the maintained browser fixture with all top-level workflows in a Node VM", async () => {
  const result = browserFixtureBuild;
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.exports)).toEqual([]);
  const sandbox = createContext({ TextEncoder, TextDecoder, Error, TypeError, Uint8Array, ArrayBuffer, TransformStream, ReadableStream, WritableStream, DecompressionStream, AbortController, AbortSignal, setTimeout, clearTimeout, queueMicrotask, crypto: globalThis.crypto, performance, URL, FormData, Blob, Response, btoa, atob, structuredClone, wasmModules: wasmAssets.map(asset => asset.module) });
  const vmObjectProto = runInContext("Object.prototype", sandbox);
  const vmArrayProto = runInContext("Array.prototype", sandbox);
  const vmMapProto = runInContext("Map.prototype", sandbox);
  const vmSetProto = runInContext("Set.prototype", sandbox);
  const adoptRealm = (val: unknown, seen = new Set<object>()): unknown => {
    if (val === null || typeof val !== "object" || seen.has(val)) return val;
    seen.add(val);
    if (Array.isArray(val)) {
      Object.setPrototypeOf(val, vmArrayProto);
      for (let i = 0; i < val.length; i++) adoptRealm(val[i], seen);
      return val;
    }
    if (val instanceof Map) {
      Object.setPrototypeOf(val, vmMapProto);
      for (const [k, v] of val.entries()) { adoptRealm(k, seen); adoptRealm(v, seen); }
      return val;
    }
    if (val instanceof Set) {
      Object.setPrototypeOf(val, vmSetProto);
      for (const v of val.values()) adoptRealm(v, seen);
      return val;
    }
    if (Object.getPrototypeOf(val) === Object.prototype) {
      Object.setPrototypeOf(val, vmObjectProto);
      for (const v of Object.values(val)) adoptRealm(v, seen);
    }
    return val;
  };
  Object.assign(sandbox, { URL, TypeError, console,
    structuredClone: (val: unknown, opts?: StructuredSerializeOptions) => adoptRealm(structuredClone(val, opts)),
    fetch: async () => { throw new Error("Unexpected fetch in browser fixture"); },
  });
  expect(runInContext("typeof Buffer + ':' + typeof process + ':' + typeof require", sandbox)).toBe("undefined:undefined:undefined");
  await runInContext(`(async () => { ${result.outputFiles![0]!.text} })()`, sandbox);
}, 120_000);