import { build } from "esbuild";
import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import { wasmVmFixture } from "../../../scripts/wasm-vm.fixture.js";

it.each(["imagemagick"])("imports %s without Node builtins or globals", async command => {
  const wasm = wasmVmFixture();
  const output = await build({
    entryPoints: [new URL("./index.ts", import.meta.url).pathname],
    bundle: true, platform: "browser", conditions: ["workerd"], minify: true,
    format: "iife", globalName: "commands", write: false, logLevel: "silent", plugins: [wasm.plugin],

  });
  const context = createContext({ TextEncoder, TextDecoder, Uint8Array, ReadableStream, WritableStream,
    AbortController, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, DOMException, btoa, atob, performance, wasmModules: wasm.wasmModules },
    {codeGeneration: {strings: false, wasm: false}});
  runInContext(output.outputFiles[0]!.text, context);
  expect(runInContext(`typeof commands.${command === "image-ast" ? "default" : `${command}Commands`}`, context)).toBe("function");
  expect(runInContext('"Buffer" in globalThis || "process" in globalThis', context)).toBe(false);
});
