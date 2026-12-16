import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {createHash, createHmac, webcrypto} from "node:crypto";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const program = `
  const crypto = require("node:crypto");
  console.log(crypto.createHash("SHA-512").update([0, 255, 128, 65]).update("café").digest("base64url"));
  console.log(crypto.createHmac("sha384", "k".repeat(131073)).update("abc").digest("hex"));
  console.log(JSON.stringify(crypto.createHmac("sha256", "").update("abc").digest()));
`;
const expected = [
  createHash("sha512").update(Uint8Array.of(0, 255, 128, 65)).update("café").digest("base64url"),
  createHmac("sha384", "k".repeat(131073)).update("abc").digest("hex"),
  JSON.stringify(createHmac("sha256", "").update("abc").digest()),
].join("\n") + "\n";
const source = `
import {createNodeCommand} from "safe-bash-command-node/commands/node/browser";
import {createMemoryFuseFileSystem, toByteSource} from "@poe-code/safe-fs/core";
export async function run() {
  let stdout = "", stderr = "";
  const result = await createNodeCommand().execute({
    command: "node", args: ["-e", ${JSON.stringify(program)}], fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
    stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
  });
  if (result.exitCode !== 0) throw new Error(stderr);
  return stdout;
}`;

it.each(["browser", "workerd"] as const)("SafeJS node crypto runs shared Rust digests in %s", async condition => {
  const result = await build({stdin: {contents: source, resolveDir: process.cwd() + "/packages/safe-bash-command-node"}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "nodeCrypto"} : {}), outdir: "/memory/node-crypto",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  const inputs = Object.values(result.metafile!.outputs).flatMap(output =>
    Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0).map(([name]) => name));
  expect(inputs.some(name => name.includes("safe-bash-checksum-engine/dist/hash.js"))).toBe(true);
  const cryptoImports = result.metafile!.inputs["packages/safe-bash-command-node/dist/commands/node/safejs.js"]!.imports;
  expect(cryptoImports.some(entry => entry.path.includes("safe-bash-checksum-engine/dist/index.js"))).toBe(true);
  expect(cryptoImports.some(entry => entry.path.includes("/@noble/hashes/"))).toBe(false);
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, btoa, URL, URLSearchParams, DOMException,
      Int8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
      Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView,
      AbortSignal, AbortController, setTimeout, clearTimeout, queueMicrotask, performance, structuredClone, crypto: webcrypto,
      nodeCrypto: undefined as {run(): Promise<string>} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(await context.nodeCrypto!.run()).toBe(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {async fetch() { return new Response(await api.run()); }};')});
    try {
      const response = await runtime.dispatchFetch("https://node-crypto.test");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(expected);
    } finally { await runtime.dispose(); }
  }
});
