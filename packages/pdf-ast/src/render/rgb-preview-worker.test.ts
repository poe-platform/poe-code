import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";
import { workerdBundle } from "../../../../scripts/workerd-bundle.fixture.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { PdfDocument } from "../document.js";
import { cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";

it("streams RGB previews in a Worker under file and individual allocation bounds", async () => {
  const document = PdfDocument.create(), page = document.addPage([16, 16]);
  const image = cosStream(deflateSync(new Uint8Array(512 * 256 * 3).fill(255)), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(512), Height: cosNumber(256),
    BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"), Filter: cosName("FlateDecode")
  }) });
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Scan: document.cos.allocateObject(image) }) }));
  page.setRawContentStream(new TextEncoder().encode("16 0 0 16 0 0 cm /Scan Do"));
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../../../../", import.meta.url)), sourcefile: "rgb-preview-worker.ts", contents: `
import {createMemoryFuseFileSystem,createQuotaFuseFileSystem} from '@poe-code/safe-fs';
import {mkdirFusePath,writeFuseFile} from '@poe-code/safe-fs/runtime-core';
import {PagedStorage} from '@poe-code/safe-fs/storage';
import {PdfFileSource} from './packages/pdf-ast/src/source.ts';
import {PdfRetainedDocument} from './packages/pdf-ast/src/retained-document.ts';
import {renderRetainedPagePixels} from './packages/pdf-ast/src/render/retained-page-pixels.ts';
export default {async fetch(request){
 const Native=Uint8Array; let maximum=0;
 globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const size=typeof args[0]==='number'?args[0]:args[0]?.byteLength??0;maximum=Math.max(maximum,size);if(size>262144)throw Error('whole sample allocation');return Reflect.construct(target,args);}});
 const fs=createQuotaFuseFileSystem(createMemoryFuseFileSystem(),{maxOpenFiles:32,maxFileBytes:262144});
 let source,document,backing;
 try{
  await mkdirFusePath(fs,'/scratch');await writeFuseFile(fs,'/input',new Uint8Array(await request.arrayBuffer()));
  source=await PdfFileSource.open(fs,'/input');const storage={fs,directory:'/scratch'};
  document=await PdfRetainedDocument.open(source,storage);backing=new PagedStorage({fs,cwd:'/scratch',env:{},signal:new AbortController().signal});
  const page=(await document.pages().next()).value;
  const preview=await renderRetainedPagePixels(page,storage,{scale:1,splashImageSampling:true,imageStorage:backing});
  const pixels=[];for await(const chunk of preview.pixels)pixels.push(...chunk);
  return Response.json({pixels,maximum,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }finally{await backing?.close();await document?.close();await source?.close();globalThis.Uint8Array=Native;}
}};` }, bundle: true, write: false, platform: "browser", conditions: ["workerd"], loader: { ".wasm": "copy" }, outdir: "out/pdf-worker", format: "esm", logLevel: "silent" });
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, "export default api.default;") });
  try {
    const response = await runtime.dispatchFetch("https://verify/", { method: "POST", body: document.save() });
    if (response.status !== 200) throw new Error(await response.text());
    const result = await response.json() as { pixels: number[]; maximum: number; nodeGlobals: boolean };
    expect(result.pixels).toEqual([...renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1, splashImageSampling: true }).data]); expect(result.maximum).toBeLessThanOrEqual(262144); expect(result.nodeGlobals).toBe(false);
  } finally { await runtime.dispose(); }
}, 15000);
