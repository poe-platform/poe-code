import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

it.each([true, false])("decodes the embedded engine directly into bytes (native base64: %s)", async native => {
  const directory = new URL("../packages/safe-bash-command-node/", import.meta.url);
  const expected = await readFile(new URL("engine/quickjs.wasm", directory));
  const artifact = await build({
    entryPoints: [fileURLToPath(new URL("dist/platform/wasm.js", directory))],
    bundle: true, write: false, format: "cjs"
  });
  let nativeCalls = 0;
  let fallbackCalls = 0;
  let compiledBytes: Uint8Array | undefined;
  const module = { exports: {} as { default: WebAssembly.Module } };
  const context = createContext({ module, exports: module.exports,
    decodeBase64(text: string) { nativeCalls++; return new Uint8Array(Buffer.from(text, "base64")); },
    atob(text: string) { fallbackCalls++; return atob(text); },
    WebAssembly: { Module: class extends WebAssembly.Module {
      constructor(bytes: Uint8Array) { super(bytes); compiledBytes = bytes; }
    } }
  });
  runInContext(`Uint8Array.from = () => { throw new Error("Iterable decoding allocates intermediate arrays"); };
    Uint8Array.fromBase64 = ${native ? "decodeBase64" : "undefined"};`, context);
  runInContext(artifact.outputFiles[0]!.text, context);
  expect(Buffer.from(compiledBytes!).equals(expected)).toBe(true);
  expect(module.exports.default).toBeInstanceOf(WebAssembly.Module);
  expect(nativeCalls).toBe(native ? 1 : 0);
  expect(fallbackCalls).toBe(native ? 0 : 1);
});

it("initializes the built portable Node command without native providers or Node globals", async () => {
  const directory = fileURLToPath(new URL("../packages/safe-bash-command-node/", import.meta.url));
  const artifact = await build({
    entryPoints: [directory + "dist/commands/node/browser.js"],
    bundle: true, write: false, platform: "browser", format: "cjs", metafile: true
  });
  expect(Object.values(artifact.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const inputs = Object.keys(artifact.metafile!.inputs);
  for (const native of ["host.js", "values.js", "worker-provider.js"])
    expect(inputs.some(name => name.endsWith(`/commands/node/${native}`))).toBe(false);
  expect(inputs.some(name => !name.split("/").includes("node_modules") && name.includes("/src/"))).toBe(false);
  const module = { exports: {} as { createNodeCommand(): { name: string } } };
  runInContext(artifact.outputFiles[0]!.text, createContext({ module, exports: module.exports,
    TextEncoder, TextDecoder, URL, AbortController, AbortSignal, setTimeout, clearTimeout }));
  expect(module.exports.createNodeCommand().name).toBe("node");
});
