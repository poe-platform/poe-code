import { portableEntries } from "./workerd-package.fixture.js";
portableEntries(["@poe-code/image-ast"], ["packages/image-ast/src/index.ts"]);

import { build } from "esbuild";
import { expect, it } from "vitest";
import { Miniflare } from "miniflare";
import { runInNewContext } from "node:vm";
import path from "node:path";
import { workerdBundle } from "./workerd-bundle.fixture.js";
it("the default image bundle has no Node builtins", async () => {
  await build({ entryPoints: ["packages/image-ast/dist/index.js"], bundle: true, platform: "browser", format: "esm", write: false });
});

it.each(["browser", "workerd"] as const)("keeps synchronous AVIF encoding and decoding in %s bundles", async condition => {
  const contents = `import {decodeImage, encodeImage} from '@poe-code/image-ast';
    const input = decodeImage(undefined, {create: {width: 2, height: 1, channels: 4, background: 'red'}});
    const avif = encodeImage(input, {format: 'avif', lossless: true}).data;
    const decoded = decodeImage(avif);
    export const result = {width: decoded.width, height: decoded.height, pixels: Array.from(decoded.data)};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/image-ast")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "heif"} : {}), outdir: "/memory/heif",
    loader: {".wasm": "copy"}, write: false});
  let result: unknown;
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      heif: undefined as {result: unknown} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.heif!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try {result = await (await runtime.dispatchFetch("https://heif.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result).toEqual({width: 2, height: 1, pixels: [254, 0, 0, 255, 254, 0, 0, 255]});
});

it.each(["browser", "workerd"] as const)("preserves original JPEG bytes in PDF through Rust hashing in %s", async condition => {
  const contents = `import {decodeImage, encodeImage} from '@poe-code/image-ast/portable';
    import {PdfDocument, dictGet} from '@poe-code/pdf-ast';
    const jpeg = encodeImage({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 128, 255, 255),
      format: 'raw', channels: 3, space: 'srgb', depth: 'uchar', density: 72, hasAlpha: false}, {format: 'jpeg'}).data;
    const decoded = decodeImage(jpeg);
    const pdf = PdfDocument.load(encodeImage(decoded, {format: 'pdf'}).data);
    const objects = pdf.cos.resolveDict(dictGet(pdf.getPage(0).getResourcesDict(), 'XObject'));
    const image = pdf.cos.resolve(objects.entries[0].value);
    export const result = {source: Array.from(jpeg), embedded: Array.from(image.rawBytes), filter: dictGet(image.dict, 'Filter').decoded};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/image-ast")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "jpeg"} : {}), outdir: "/memory/jpeg-sha256",
    loader: {".wasm": "copy"}, write: false});
  let result: {source: number[]; embedded: number[]; filter: string};
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      jpeg: undefined as {result: typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.jpeg!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try {result = await (await runtime.dispatchFetch("https://jpeg-sha256.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result.filter).toBe("DCTDecode");
  expect(result.embedded).toEqual(result.source);
});
