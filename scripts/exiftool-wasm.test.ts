import {runInNewContext} from "node:vm";
import {deflateSync} from "node:zlib";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

it.each(["browser", "workerd"] as const)("reads ExifTool compressed PDF metadata through Rust in %s", async condition => {
  const compressed = deflateSync('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" pdf:Producer="Shared Rust metadata"/></rdf:RDF>');
  const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj << /Type /Metadata /Filter /FlateDecode >> stream\n'), compressed, Buffer.from('\nendstream\nendobj\n%%EOF')]);
  const contents = `import {evalSyncExiftool} from "safe-bash-command-exiftool";
    export function result() {
      return JSON.parse(evalSyncExiftool(undefined, ['-j', '-Producer', 'metadata.pdf'], () => Uint8Array.from(${JSON.stringify(Array.from(bytes))})));
    }`;
  const bundle = await build({stdin: {contents, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/exiftool",
    loader: {".wasm": "copy"}, metafile: true, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "exiftool"} : {})});
  expect(Object.keys(bundle.metafile!.inputs).some(name => name.endsWith("safe-bash-byte-codec-engine/dist/inflate.js"))).toBe(true);
  let result: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, atob, AbortController, AbortSignal,
      exiftool: undefined as {result(): unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = JSON.parse(JSON.stringify(context.exiftool!.result()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {result = await (await runtime.dispatchFetch("https://exiftool.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result).toEqual([{SourceFile: "metadata.pdf", Producer: "Shared Rust metadata"}]);
});
