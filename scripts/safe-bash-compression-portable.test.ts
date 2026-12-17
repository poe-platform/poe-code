import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { gzipSync, gunzipSync, zstdCompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { wasmVmFixture } from "./wasm-vm.fixture.js";

it("bundles synchronous compression for workerd and preserves gzip and bzip2 byte results", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const wasm = wasmVmFixture();
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["packages/safe-bash/src/commands/bytes/compression/index.ts"],
    bundle: true, platform: "browser", conditions: ["workerd"], format: "cjs", write: false, plugins: [wasm.plugin],
  });
  const module = { exports: {} as { evalSyncCompression: (name: string, input: Uint8Array, args: string[]) => Uint8Array | undefined } };
  runInNewContext(result.outputFiles[0]!.text, { module, TextEncoder, TextDecoder, AbortController, AbortSignal, performance,
    WebAssembly: { Instance: WebAssembly.Instance, Memory: WebAssembly.Memory, Module: { imports: WebAssembly.Module.imports } }, wasmModules: wasm.wasmModules });
  const run = module.exports.evalSyncCompression;
  const input = Uint8Array.from([0, 255, 128, 65, 0, 10]);
  const encoded = run("gzip", input, ["-c"]);
  expect(encoded).toBeDefined();
  expect([...gunzipSync(encoded!)]).toEqual([...input]);
  expect([...run("gunzip", gzipSync(input), ["-c"])!]).toEqual([...input]);
  // Python bz2.compress(input): the Worker receives a precompiled Rust module.
  const bzip2 = Buffer.from("425a68393141592653590af90352000000c440c010200040000000a00030cd00c680171c5dc914e142402be40d48", "hex");
  expect([...run("bzip2", input, ["-c"])!]).toEqual([...bzip2]);
  expect([...run("bunzip2", bzip2, ["-c"])!]).toEqual([...input]);
  expect([...run("zstdcat", zstdCompressSync(input), [])!]).toEqual([...input]);
  // Invalid compressed input returns to the command's diagnostic path.
  expect(run("zstdcat", Uint8Array.from([0x28, 0xb5, 0x2f, 0xfd, 0]), [])).toBeUndefined();
});
