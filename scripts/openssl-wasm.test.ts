import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {webcrypto} from "node:crypto";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const commands = [
  ["dgst", "-sha512"],
  ["dgst", "-sha384", "-hmac", "key".repeat(50)],
  ["passwd", "-1", "-salt", "salt", "password"],
  ["passwd", "-6", "-salt", "rounds=1000$salt", "password"],
  ["enc", "-aes-256-cbc", "-nosalt", "-k", "password", "-a", "-A"],
];
// Native OpenSSL 3, with stdin "abc".
const expected = [
  "SHA2-512(stdin)= ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\n",
  "SHA2-384(stdin)= 53dbbbfbb629d3a9ff531d65e6e72dab4553998d2752698cfa53db525355e697422cc4ad9c8814424b40f07214b4f9bc\n",
  "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n",
  "$6$rounds=1000$salt$O0nhCLTaysO7YRx7RhswA9LUudDbe8n/29Fg0mCv48MlTSygeX82/gn5a5m7.zIERei.MTm0LX6AbQbQLYGS5.\n",
  "9hutjDzui/Mkow4qTTvuxQ==",
];
const source = `
import {createOpensslCommand} from "safe-bash-command-openssl";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
export async function run() {
  const results = [];
  for (const args of ${JSON.stringify(commands)}) {
    let stdout = "", stderr = "";
    const result = await createOpensslCommand().execute({
      command: "openssl", args, cwd: "/", env: {}, fs: createMemoryFileSystem(),
      signal: new AbortController().signal,
      stdin: (async function* () { yield new TextEncoder().encode("abc"); })(),
      stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
    });
    if (result.exitCode !== 0) throw new Error(stderr);
    results.push(stdout);
  }
  return results;
}`;

it.each(["browser", "workerd"] as const)("OpenSSL reuses Rust digests in %s", async condition => {
  const result = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {}), outdir: "/memory/openssl",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  const inputs = Object.values(result.metafile!.outputs).flatMap(output =>
    Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0).map(([name]) => name));
  expect(inputs.some(name => name.includes("safe-bash-checksum-engine/dist/hash.js"))).toBe(true);
  expect(inputs.some(name => name.endsWith("/@noble/hashes/legacy.js") || name.endsWith("/@noble/hashes/sha2.js"))).toBe(false);
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, btoa,
      AbortSignal, AbortController, setTimeout, clearTimeout, crypto: webcrypto,
      openssl: undefined as {run(): Promise<string[]>} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(Array.from(await context.openssl!.run())).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {async fetch() { return Response.json(await api.run()); }};')});
    try {
      const response = await runtime.dispatchFetch("https://openssl.test");
      expect(await response.json()).toEqual(expected);
    } finally { await runtime.dispose(); }
  }
});
