import { readFileSync, existsSync } from "node:fs";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";
import path from "node:path";
import {installedPackage} from "./safe-bash-published.fixture.js";

it("preserves conditional LZW loaders through the shared shell bundle", async () => {
  const directory = installedPackage("safe-bash-byte-codec-engine");
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const result = await build({ bundle: true, write: false, metafile: true, platform: "browser", format: "esm",
    external: ["#byte-codec-wasm"], outfile: "/memory/lzw.js",
    stdin: {contents: 'export {RustLzwEncoder} from "safe-bash-byte-codec-engine";', resolveDir: path.resolve("packages/safe-bash")}});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: "#byte-codec-wasm", kind: "import-statement", external: true}]);
  expect(manifest.imports["#byte-codec-wasm"]).toMatchObject({ default: "./dist/module.js", workerd: "./dist/module.workerd.js" });
  for (const target of ["./dist/module.js", "./dist/module.workerd.js"]) expect(existsSync(path.join(directory, target))).toBe(true);
});

it.each(["browser", "workerd"] as const)("shares Rust LZW between PDF, TIFF and GIF in %s", async condition => {
  const contents = `import {RustLzwEncoder, RustByteDecoder, RustByteCodec, CodecStatus, CodecFormat, encodeBase64Chunks} from 'safe-bash-byte-codec-engine';
    import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
    import {base64Text} from "safe-bash-byte-engine";
    import {encodeLzw, encodeRunLength, decodePdfFilter} from '${path.join(installedPackage("@poe-code/pdf-ast"), "dist/cos/filters.js")}';
    import {createTiffCompressor} from '${path.join(installedPackage("@poe-code/image-ast"), "dist/codecs/tiff-compression.js")}';
    export async function result() {
      if (base64Text(Uint8Array.of(0, 128, 255, 1)) !== 'AID/AQ==') throw Error('Binary JSON Base64 mismatch');
      async function* chunks() { yield Uint8Array.of(0); yield Uint8Array.of(128, 255, 1); }
      let encoded = '';
      for await (const chunk of encodeBase64Chunks(chunks(), new AbortController().signal)) encoded += chunk;
      if (encoded !== 'AID/AQ==') throw Error('Streaming Base64 mismatch');
      if (quoteBytes(Uint8Array.of(255), false).join() !== '39,92,51,55,55,39') throw Error('Diagnostic quoting mismatch');
      if (quoteBytes(Uint8Array.of(239,187,191), "filename", true).join() !== '239,187,191') throw Error('Filename quoting mismatch');
      if (quoteBytes(Uint8Array.of(255), true).join() !== '39,39,36,39,92,51,55,55,39') throw Error('Shell quoting mismatch');
      if (encodeRunLength(Uint8Array.of(7, 7, 8)).join() !== '255,7,0,8,128') throw Error('PDF RunLength encoding mismatch');
      const base = new RustByteDecoder(CodecFormat.Base64, true);
      try {
        const bytes = new Uint8Array(5), step = base.push(new TextEncoder().encode('Zm\\r9vZh=='), bytes, true);
        if (step.status !== CodecStatus.Invalid || step.written !== 4 || bytes.subarray(0, 4).join() !== '102,111,111,102') throw Error('Base64 mismatch');
      } finally {base.close();}
      const encoder = new RustByteCodec(CodecFormat.Base64, 3, true);
      try {
        const bytes = new Uint8Array(8), step = encoder.push(Uint8Array.of(255), bytes, true);
        if (step.status !== CodecStatus.End || new TextDecoder().decode(bytes.subarray(0, step.written)) !== '/w=\\n=\\n') throw Error('Base64 encoding mismatch');
      } finally {encoder.close();}
      const z85 = new RustByteCodec(CodecFormat.Z85, 5, true);
      try {
        const bytes = new Uint8Array(16), step = z85.push(Uint8Array.of(0x86, 0x4f, 0xd2, 0x6f, 0xb5, 0x59, 0xf7, 0x5b), bytes, true);
        if (step.status !== CodecStatus.End || new TextDecoder().decode(bytes.subarray(0, step.written)) !== 'Hello\\nWorld\\n') throw Error('Z85 mismatch');
      } finally {z85.close();}
      const gif = new RustByteDecoder(CodecFormat.Gif, 2);
      try {
        const pixels = new Uint8Array(3), step = gif.push(Uint8Array.of(0x8c, 0x0b), pixels);
        if (step.status !== CodecStatus.End || step.written !== 3 || pixels.some(value => value !== 1)) throw Error('GIF LZW mismatch');
      } finally {gif.close();}
      const packbits = new RustByteDecoder(CodecFormat.PackBits);
      try {
        const pixels = new Uint8Array(4), step = packbits.push(Uint8Array.of(128, 1, 10, 20, 255, 30), pixels, true);
        if (step.status !== CodecStatus.Output || step.written !== 4 || pixels.join() !== '10,20,30,30') throw Error('TIFF PackBits mismatch');
      } finally {packbits.close();}
      for (const [name, input, expected] of [
        ['ASCIIHexDecode', new TextEncoder().encode('41 F>ignored'), [65, 240]],
        ['ASCII85Decode', new TextEncoder().encode('z!!~>'), [0, 0, 0, 0, 0]],
        ['RunLengthDecode', Uint8Array.of(0, 65, 254), [65, 0, 0, 0]],
      ]) {
        const decoded = decodePdfFilter(name, input, undefined, expected.length);
        if (decoded.length !== expected.length || decoded.some((value, i) => value !== expected[i])) throw Error('PDF byte codec mismatch');
        try {decodePdfFilter(name, input, undefined, expected.length - 1); throw Error('PDF byte limit ignored');}
        catch (error) {if (error.code !== 'E_LIMIT') throw error;}
      }
      return [254, 1528, 7152].map(length => {
        const bytes = Uint8Array.from({length}, (_, i) => i);
        const encoder = new RustLzwEncoder(7);
        const tiff = createTiffCompressor({tiffCompression: 'lzw', tiffPredictor: 1}, length, 1);
        try {
          return [Array.from(encodeLzw(bytes)), [...encoder.push(bytes, true)].flatMap(part => Array.from(part)),
            [...tiff.push(bytes, true)].flatMap(part => Array.from(part))].map(output => {
              const packed = Uint8Array.from(output), decoder = new RustByteDecoder();
              let at = 0, total = 0;
              try {
                for (;;) {
                  const window = new Uint8Array(17), step = decoder.push(packed.subarray(at, at + 7), window);
                  for (let i = 0; i < step.written; i++) if (window[i] !== bytes[total + i]) throw Error('LZW byte mismatch');
                  at += step.read; total += step.written;
                  if (step.status === CodecStatus.End) break;
                  if (step.status === CodecStatus.Invalid || (!step.read && !step.written)) throw Error('LZW decode failed');
                }
                if (total !== bytes.length) throw Error('LZW output length mismatch');
              } finally {decoder.close();}
              if (decodePdfFilter('LZW', packed, undefined, length).length !== length) throw Error('PDF LZW mismatch');
              try {decodePdfFilter('LZW', packed, undefined, 10); throw Error('LZW limit ignored');}
              catch (error) {if (error.code !== 'E_LIMIT') throw error;}
              return [output.length, ...output.slice(-4)];
            });
        } finally {encoder.close(); tiff.close();}
      });
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "lzw"} : {}), outdir: "/memory/lzw",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-byte-codec-engine/dist/index.js"))).toBe(true);
  const expected = [[289, 241, 250, 128, 128], [929, 225, 238, 64, 64], [2337, 137, 248, 32, 32]].map(vector => [vector, vector, vector]);
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, AbortController, atob, lzw: undefined as {result(): Promise<number[][][]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(JSON.parse(JSON.stringify(await context.lzw!.result()))).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try {expect(await (await runtime.dispatchFetch("https://lzw.test")).json()).toEqual(expected);}
    finally {await runtime.dispose();}
  }
});

it("removes unused LZW imports without initializing Wasm", async () => {
  const result = await build({stdin: {contents: 'import {RustLzwEncoder} from "safe-bash-byte-codec-engine"; export const answer = 42;', resolveDir: path.resolve("packages/safe-bash")},
    bundle: true, platform: "browser", format: "esm", write: false});
  expect(result.outputFiles![0]!.text).not.toContain("WebAssembly");
  expect(result.outputFiles![0]!.text.length).toBeLessThan(150);
});
