import { deflateSync } from "node:zlib";
import { fixture } from "../tests/fixtures.js";
import { pngChunk } from "./png.js";
import { build } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { it } from "node:test";
import assert from "node:assert/strict";
import { wasmVmFixture } from "../../../scripts/wasm-vm.fixture.js";

it("imports exiftool without Node builtins or globals", async () => {
  const wasm = wasmVmFixture();
  const output = await build({
    entryPoints: [new URL("./index.ts", import.meta.url).pathname],
    bundle: true, platform: "browser", conditions: ["workerd"], minify: true,
    format: "iife", globalName: "commands", write: false, logLevel: "silent", plugins: [wasm.plugin],

  });
  const context = createContext({ TextEncoder, TextDecoder, Uint8Array, ReadableStream, WritableStream,
    WebAssembly: { Instance: WebAssembly.Instance }, AbortController, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, DOMException, btoa, atob, performance, wasmModules: wasm.wasmModules },
    {codeGeneration: {strings: false, wasm: false}});
  runInContext(output.outputFiles[0]!.text, context);
  assert.equal(runInContext("typeof commands.exiftoolCommands", context), "function");
  assert.equal(runInContext('"Buffer" in globalThis || "process" in globalThis', context), false);
  const base = fixture();
  const compressed = pngChunk("zTXt", Buffer.concat([Buffer.from("Title\0\0"), deflateSync("Portable PNG")]));
  context.pngBytes = Array.from(Buffer.concat([base.subarray(0, 33), compressed, base.subarray(33)]));
  assert.equal(runInContext('commands.evalSyncExiftool(undefined, ["-s3", "-Title", "image.png"], () => Uint8Array.from(pngBytes))', context), "Portable PNG\n");
  assert.equal(runInContext('commands.evalSyncExiftool(undefined, ["-z", "-Title=Compressed PNG", "image.png"], () => Uint8Array.from(pngBytes), (path, bytes) => { if (path === "image.png") globalThis.edited = bytes; return true; })', context), "    1 image files updated\n");
  assert.equal(runInContext('commands.evalSyncExiftool(undefined, ["-s3", "-Title", "image.png"], () => edited)', context), "Compressed PNG\n");
});
