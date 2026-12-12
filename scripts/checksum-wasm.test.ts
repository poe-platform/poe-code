import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {createCipheriv, pbkdf2Sync} from "node:crypto";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import path from "node:path";
import {workerdBundle} from "./workerd-bundle.fixture.js";

it.each(["browser", "workerd"] as const)("runs synchronous OpenSSL AES through Rust in %s", async condition => {
  const salt = Buffer.from("0102030405060708", "hex"), key = pbkdf2Sync("password", salt, 2, 48, "sha256");
  const input = Uint8Array.from({length: 257}, (_, i) => i * 197 + 11);
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
  const wire = Buffer.concat([Buffer.from("Salted__"), salt, cipher.update(input), cipher.final()]);
  const contents = `import {evalSyncOpenssl} from '@poe-platform/safe-bash/commands/openssl';
    export function result() {
      let output;
      const status = evalSyncOpenssl(new Uint8Array(${JSON.stringify(Array.from(wire))}),
        ['enc', '-aes-256-cbc', '-d', '-pbkdf2', '-iter', '2', '-k', 'password', '-out', '/plain'], undefined,
        (_, bytes) => {output = bytes; return true;});
      if (status !== '') throw new Error('synchronous OpenSSL decryption failed');
      return Array.from(output);
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {}), outdir: "/memory/openssl-sync-aes",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-checksum-engine/dist/aes.js"))).toBe(true);
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, btoa, AbortSignal, AbortController,
      openssl: undefined as {result(): number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.openssl!.result())).toEqual(Array.from(input));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {expect(await (await runtime.dispatchFetch("https://openssl-sync.test")).json()).toEqual(Array.from(input));}
    finally {await runtime.dispose();}
  }
});
