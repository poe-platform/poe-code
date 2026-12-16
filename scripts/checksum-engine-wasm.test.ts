import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {createCipheriv, createHash, pbkdf2Sync} from "node:crypto";
import {readFileSync, existsSync} from "node:fs";
import {runInNewContext} from "node:vm";
import path from "node:path";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const source = 'export {sha1} from "safe-bash-checksum-engine/sha1"; export {sha256} from "safe-bash-checksum-engine/sha256"; export {md5} from "safe-bash-checksum-engine/md5";';
const variantsSource = source + 'import {createHasher} from "safe-bash-checksum-engine"; export const sha512_224 = createHasher("sha512/224"), sha512_256 = createHasher("sha512/256"), ripemd160 = createHasher("ripemd160");';
const numericSource = 'import {evalSyncChecksum} from "safe-bash-checksum-engine"; export const results = ["crc", "crc32b", "bsd", "sysv"].map(algorithm => evalSyncChecksum("cksum", new TextEncoder().encode("abc"), ["-a", algorithm]));';
const numericExpected = ["1219131554 3\n", "891568578 3\n", "16556     1\n", "294 1\n"];

it.each(["browser", "workerd"] as const)("shares seeded Adler-32 through Rust in %s", async condition => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/adler32.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" ").map(Number)).filter(([length]) => length === 65537);
  expect(vectors.map(([, seed]) => seed)).toEqual([0, 1, 0x12345678, 0xffffffff]);
  const contents = `import {adler32} from "safe-bash-checksum-engine/adler32";
    export const results = ${JSON.stringify(vectors)}.map(([length, seed]) => {
      const input = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      return [adler32(input, seed), adler32(input.subarray(65536), adler32(input.subarray(0, 65536), seed))];
    });`;
  const expected = vectors.map(([, , value]) => [value, value]);
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "checksums"} : {}), outdir: "/memory/adler32",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {Uint8Array, ArrayBuffer, WebAssembly, atob,
      checksums: undefined as {results: number[][]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.checksums!.results, row => Array.from(row))).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() { return Response.json(api.results); }};')});
    try { expect(await (await runtime.dispatchFetch("https://adler32.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("shares non-reflected CRC32 through Rust in %s", async condition => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/crc32-be.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" ").map(Number)).filter(([length]) => length === 65537);
  expect(vectors.map(([, seed]) => seed)).toEqual([0, 0x12345678, 0xffffffff]);
  const contents = `import {crc32Be} from "safe-bash-checksum-engine/crc32-be";
    export const results = ${JSON.stringify(vectors)}.map(([length, seed]) => {
      const bytes = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      return crc32Be(bytes.subarray(65536), crc32Be(bytes.subarray(0, 65536), seed));
    });`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "checksums"} : {}), outdir: "/memory/crc32-be",
    loader: {".wasm": "copy"}, write: false});
  const expected = vectors.map(([, , checksum]) => checksum);
  if (condition === "browser") {
    const context = {atob, checksums: undefined as {results: number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.checksums!.results)).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.results);}};')});
    try { expect(await (await runtime.dispatchFetch("https://crc32-be.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("applies AES and Blowfish through shared Rust WASM in %s", async condition => {
  const contents = 'import {RustBlowfishCfb} from "safe-bash-checksum-engine/blowfish"; import {RustAes} from "safe-bash-checksum-engine/aes"; const aes = new RustAes(new Uint8Array(32)); const encrypted = aes.xorZipCtr(new Uint8Array(37), 15); const iv = new Uint8Array(16); const cbc = aes.encryptCbc(new Uint8Array(29), iv); const blowfish = new RustBlowfishCfb(new Uint8Array(8), new Uint8Array(8), 8); const block = new Uint8Array(8); blowfish.transform(block); blowfish.destroy(); export const results = [encrypted, cbc, aes.decryptCbc(cbc, iv), block].map(bytes => Array.from(bytes)); aes.destroy();';
  const counters = Buffer.alloc(64);
  for (let block = 0; block < 4; block++) counters.writeBigUInt64LE(BigInt(block + 1), block * 16);
  const cipher = createCipheriv("aes-256-ecb", new Uint8Array(32), null);
  cipher.setAutoPadding(false);
  const cbc = createCipheriv("aes-256-cbc", new Uint8Array(32), new Uint8Array(16));
  const expected = [Array.from(Buffer.concat([cipher.update(counters), cipher.final()]).subarray(15, 52)),
    Array.from(Buffer.concat([cbc.update(new Uint8Array(29)), cbc.final()])), Array(29).fill(0), Array.from(Buffer.from("4ef997456198dd78", "hex"))];
  const result = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "aes"} : {}), outdir: "/memory/aes",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {Uint8Array, ArrayBuffer, WebAssembly, atob, aes: undefined as {results: number[][]} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(Array.from(context.aes!.results, bytes => Array.from(bytes))).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {fetch() { return Response.json(api.results); }};')});
    try { expect(await (await runtime.dispatchFetch("https://aes.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("derives PBKDF2 keys through Rust WASM in %s", async condition => {
  const contents = `import {RustHash} from "safe-bash-checksum-engine";
    export async function result() {
      const password = new Uint8Array(129).fill(173), salt = new Uint8Array(129).fill(29);
      const sync = RustHash.pbkdf2("sha512", password, salt, 17, 129);
      const [key, cancelled] = await Promise.all([
        RustHash.pbkdf2Async("sha512", password, salt, 513, 129, new AbortController().signal),
        (async () => {
          const controller = new AbortController(), reason = new Error("cancel PBKDF2");
          const timer = setTimeout(() => controller.abort(reason), 0);
          try { await RustHash.pbkdf2Async("sha1", password, salt, Number.MAX_SAFE_INTEGER, 32, controller.signal); return false; }
          catch (error) { return error === reason; }
          finally { clearTimeout(timer); }
        })()
      ]);
      return [Array.from(sync), Array.from(key), cancelled];
    }`;
  const expected = [...[17, 513].map(iterations => Array.from(pbkdf2Sync(new Uint8Array(129).fill(173), new Uint8Array(129).fill(29), iterations, 129, "sha512"))), true];
  const result = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "keys"} : {}), outdir: "/memory/pbkdf2",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController, setTimeout, clearTimeout,
      keys: undefined as {result(): Promise<unknown>} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(await context.keys!.result()).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {async fetch() { return Response.json(await api.result()); }};')});
    try { expect(await (await runtime.dispatchFetch("https://pbkdf2.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it("runs numeric checksum commands in a browser", async () => {
  const result = await build({stdin: {contents: numericSource, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: ["browser"], format: "iife", globalName: "checksums", write: false});
  const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController,
    checksums: undefined as {results: string[]} | undefined};
  runInNewContext(result.outputFiles![0]!.text, context);
  expect(Array.from(context.checksums!.results)).toEqual(numericExpected);
});

it("runs numeric checksum commands with precompiled WASM in Workerd", async () => {
  const result = await build({stdin: {contents: numericSource, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/checksum",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(result, 'export default {fetch() { return Response.json(api.results); }};')});
  try {
    const response = await runtime.dispatchFetch("https://checksum.test");
    expect(await response.json()).toEqual(numericExpected);
  } finally { await runtime.dispose(); }
});

it.each(["md5", "sha1", "sha256"])("removes unused %s imports without initializing WASM", async name => {
  const result = await build({stdin: {contents: `import {${name}} from "safe-bash-checksum-engine/${name}"; export const answer = 42;`, resolveDir: path.resolve("packages/safe-bash-checksum-engine")},
    bundle: true, platform: "browser", format: "esm", write: false});
  expect(result.outputFiles![0]!.text).not.toContain("WebAssembly");
  expect(result.outputFiles![0]!.text.length).toBeLessThan(150);
});

it("defers bundled hash initialization until use without Node builtins or network loading", async () => {
  const result = await build({stdin: {contents: variantsSource, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: ["browser"], format: "iife", globalName: "hashes", write: false});
  let modules = 0, instances = 0;
  const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, atob, AbortController, AbortSignal,
    WebAssembly: {
      Module: new Proxy(WebAssembly.Module, {construct(target, args) { modules++; return Reflect.construct(target, args); }}),
      Instance: new Proxy(WebAssembly.Instance, {construct(target, args) { instances++; return Reflect.construct(target, args); }}),
    },
    hashes: undefined as Record<string, (bytes: Uint8Array) => Uint8Array> | undefined};
  runInNewContext(result.outputFiles![0]!.text, context);
  expect({modules, instances}).toEqual({modules: 0, instances: 0});
  for (const name of ["md5", "sha1", "sha256", "sha512_224", "sha512_256", "ripemd160"]) {
    const input = new Uint8Array(131073).fill(7);
    expect(Buffer.from(context.hashes![name]!(input))).toEqual(createHash(name.replace("_", "-")).update(input).digest());
  }
  expect({modules, instances}).toEqual({modules: 1, instances: 1});
});

it("hashes with precompiled WASM in Workerd", async () => {
  const result = await build({stdin: {contents: variantsSource, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/checksum",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(result, 'export default {fetch() { return Response.json(["md5", "sha1", "sha256", "sha512_224", "sha512_256", "ripemd160"].map(name => Array.from(api[name](new TextEncoder().encode("abc")), b => b.toString(16).padStart(2, "0")).join(""))); }};')});
  try {
    const response = await runtime.dispatchFetch("https://checksum.test");
    expect(await response.json()).toEqual(["md5", "sha1", "sha256", "sha512-224", "sha512-256", "ripemd160"].map(name => createHash(name).update("abc").digest("hex")));
  } finally { await runtime.dispose(); }
});

it("keeps the checksum loader conditional after bundling", async () => {
  const directory = path.resolve("packages/safe-bash-checksum-engine");
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const result = await build({ bundle: true, write: false, metafile: true, platform: "browser", format: "esm",
    external: ["#checksum-wasm"], outfile: "/memory/checksum.js",
    stdin: {contents: source, resolveDir: path.resolve("packages/safe-bash-checksum-engine")}});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: "#checksum-wasm", kind: "import-statement", external: true}]);
  expect(manifest.imports["#checksum-wasm"]).toMatchObject({ default: "./dist/module.js", workerd: "./dist/module.workerd.js" });
  for (const target of ["./dist/module.js", "./dist/module.workerd.js"]) expect(existsSync(path.join(directory, target))).toBe(true);
});
