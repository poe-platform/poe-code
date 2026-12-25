import { build } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import { wasmVmFixture } from "../../../scripts/wasm-vm.fixture.js";

it.each(["index", "portable"])("runs %s sharp pixel, stream and safe-fs file workflows without Node globals", async entry => {
  const wasm = wasmVmFixture();
  const output = await build({
    entryPoints: [new URL("../tests/portable-sharp.ts", import.meta.url).pathname],
    bundle: true, platform: "browser", conditions: ["workerd"],
    format: "iife", globalName: "checks", write: false, logLevel: "silent", plugins: [wasm.plugin],
    alias: {
      "@poe-code/image-ast/portable": new URL(`./${entry}.ts`, import.meta.url).pathname,
    },
  });
  const context = createContext({ TextEncoder, TextDecoder, Uint8Array, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, DOMException, atob, btoa, performance, wasmModules: wasm.wasmModules },
    {codeGeneration: {strings: false, wasm: false}});
  runInContext(output.outputFiles[0]!.text, context);
  expect(await runInContext("checks.run()", context)).toBe(true);
});

it("imports image-ast without Node builtins or globals", async () => {
  const wasm = wasmVmFixture();
  const output = await build({
    entryPoints: [new URL("./index.ts", import.meta.url).pathname],
    bundle: true, platform: "browser", conditions: ["workerd"], minify: true,
    format: "iife", globalName: "commands", write: false, logLevel: "silent", plugins: [wasm.plugin],
    alias: {
      "@poe-code/image-ast": new URL("./", import.meta.url).pathname,
    },
  });
  const context = createContext({ TextEncoder, TextDecoder, Uint8Array, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, DOMException, btoa, atob, performance, wasmModules: wasm.wasmModules },
    {codeGeneration: {strings: false, wasm: false}});
  runInContext(output.outputFiles[0]!.text, context);
  expect(runInContext("typeof commands.default", context)).toBe("function");
  expect(runInContext('"Buffer" in globalThis || "process" in globalThis', context)).toBe(false);
});
