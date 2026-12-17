import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";
import { wasmVmFixture } from "../../../scripts/wasm-vm.fixture.js";
import { fixture } from "../tests/fixtures.js";

for (const condition of ["bun", "node", "workerd"]) {
  test(`${condition} bundle initializes PDF only when required by its runtime`, async () => {
    const wasm = wasmVmFixture();
    const output = await build({
      entryPoints: [new URL("../dist/index.js", import.meta.url).pathname],
      bundle: true, platform: "browser", conditions: [condition],
      format: "iife", globalName: "commands", write: false, logLevel: "silent",
      plugins: [{ name: "observe-pdf-initialization", setup(builder) {
        builder.onLoad({ filter: /\/pdf\.[jt]s$/ }, async args => ({
          contents: "globalThis.pdfInitializations++;\n" + await readFile(args.path, "utf8"), loader: "ts",
        }));
      } }, wasm.plugin],
    });
    const context = createContext({ TextEncoder, TextDecoder, Uint8Array, WebAssembly, ReadableStream, WritableStream,
      AbortController, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, DOMException,
      btoa, atob, performance, wasmModules: wasm.wasmModules, pdfInitializations: 0 },
    { codeGeneration: { strings: false, wasm: false } });
    runInContext(output.outputFiles[0]!.text, context);
    assert.equal(context.pdfInitializations, condition === "bun" ? 0 : 1);
    const files = new Map([
      ["image.png", fixture()],
      ["image.jpg", new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/Canon.jpg", import.meta.url)))],
      ["document.bin", new TextEncoder().encode("%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count 1 /Kids [] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n")],
    ]);
    context.read = (path: string) => files.get(path);
    context.write = (path: string, bytes: Uint8Array) => { files.set(path, bytes); return true; };
    const invoke = (args: string[]) => {
      context.args = args;
      const result: unknown = runInContext("commands.evalSyncExiftool(undefined, args, read, write)", context);
      assert.equal(typeof result, "string", JSON.stringify(args));
      return result as string;
    };
    for (let cycle = 0; cycle < 20; cycle++) for (const file of ["image.jpg", "image.png"]) {
      invoke(["-j", "-ImageWidth", "-ImageHeight", "-Orientation", file]);
      invoke(["-overwrite_original", "-Artist=Test", file]);
      assert.equal(JSON.parse(invoke(["-j", "-Artist", file]))[0].Artist, "Test");
    }
    assert.equal(context.pdfInitializations, condition === "bun" ? 0 : 1);
    invoke(["-overwrite_original", "-Title=Deferred PDF", "document.bin"]);
    assert.equal(context.pdfInitializations, 1);
    assert.equal(JSON.parse(invoke(["-j", "-Title", "document.bin"]))[0].Title, "Deferred PDF");
    invoke(["-overwrite_original", "-tagsFromFile", "document.bin", "-Title", "image.png"]);
    assert.equal(JSON.parse(invoke(["-j", "-Title", "image.png"]))[0].Title, "Deferred PDF");
    assert.equal(context.pdfInitializations, 1);
  });
}
