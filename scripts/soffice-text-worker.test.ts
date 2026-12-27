import { workerdBundle } from "./workerd-bundle.fixture.js";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "../packages/safe-bash-command-soffice/src/docx-parts.js";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";

// Spill the input snapshot without making XML parsing dominate this IO check.
const inputBytes = defaultStorageCacheBytes + 16384;
let runtime: Miniflare;
let pending: ReturnType<Miniflare["dispatchFetch"]> | undefined;

// Bundle and start workerd once; each request still owns its namespace and backing.
beforeAll(async () => {
  const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    export * as soffice from "safe-bash-command-soffice";
    export { createCommandArguments } from "safe-bash-contracts/command";
    export { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
    export { createR2PagedFixture } from "./scripts/pandoc-r2-storage.fixture.mjs";
  ` }, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/soffice", loader: { ".wasm": "copy" }, write: false, metafile: true, logLevel: "silent",
    plugins: [{ name: "reject-node-builtins", setup(builder) { builder.onResolve({ filter: /.*/ }, args =>
      builtins.has(args.path) || args.path.startsWith("node:") ? { errors: [{ text: "Forbidden Node import: " + args.path }] } : undefined); } }] });
  expect(Object.keys(bundle.metafile!.inputs).filter(path => path.includes("/src/"))).toEqual([]);
  runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    let activeRequest;
    export default {async fetch(request,env){
      if(new URL(request.url).pathname==='/abort'){if(activeRequest)activeRequest.cancel=true;return new Response(null);}
      const variant=new URL(request.url).pathname.slice(1),docx=variant.startsWith('docx-'),rtf=variant.startsWith('rtf-'),odt=variant.startsWith('odt-'),xlsx=variant.startsWith('xlsx-'),mode=variant.split('-').at(-1),namespace=api.createMemoryFuseFileSystem();await api.mkdirFusePath(namespace,'/spill');
      const {fs:backing,events}=api.createR2PagedFixture(namespace,env.PAGES);
      let inputClosed=0,inputReads=0,largestInput=0,largestAllocation=0;
      const inputPath=docx?'/input.docx':rtf?'/input.rtf':odt?'/input.odt':xlsx?'/input.xlsx':'/input';await api.writeFuseFile(namespace,inputPath,new Uint8Array());
      const input=await backing.lookup(backing.root,new TextEncoder().encode(inputPath.slice(1))),meta=await env.PAGES.head('input');
      const fs=new Proxy(backing,{get(target,key){
        if(key==='fileInfo')return (ino,fh,options)=>ino===input.ino?Promise.resolve({seekable:false}):target.fileInfo(ino,fh,options);
        if(key==='read')return async(ino,fh,position,length,options)=>{
          if(ino!==input.ino)return target.read(ino,fh,position,length,options);
          await target.getattr(ino,fh,options);
          const count=Math.min(length,16384,Math.max(0,meta.size-Number(position)));if(!count)return new Uint8Array();
          const object=await env.PAGES.get('input',{range:{offset:Number(position),length:count},onlyIf:{etagMatches:meta.etag}});
          if(!object?.body)throw new Error('Source identity changed');const bytes=new Uint8Array(await object.arrayBuffer());inputReads++;largestInput=Math.max(largestInput,bytes.length);return bytes;
        };
        if(key==='release')return async(ino,fh)=>{try{await target.release(ino,fh);}finally{if(ino===input.ino)inputClosed++;}};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.length??0;largestAllocation=Math.max(largestAllocation,length);if(length>65536)throw new Error('Unbounded allocation');return Reflect.construct(target,args);}});
      const controller=new AbortController(),reason=new Error('cancelled'),operation={cancel:false};activeRequest=operation;
      // Signal listeners must run in the request that owns the conversion.
      const watch=(async()=>{while(activeRequest===operation){await scheduler.wait(10);if(operation.cancel){controller.abort(reason);return;}}})();
      let length=0,largest=0,active=0,peak=0,cancelled=false;
      const textBytes=mode==='command'?32:docx||rtf||odt||xlsx?65536:${inputBytes};
      const stdout={async write(bytes){active++;peak=Math.max(peak,active);try{await scheduler.wait(1);largest=Math.max(largest,bytes.length);for(const byte of bytes){const expected=docx&&length<3?[239,187,191][length]:length===textBytes+(docx?3:0)?10:97;if(byte!==expected)throw new Error('Unexpected output at '+length);length++;}if(mode==='cancel')controller.abort(reason);}finally{active--;}}};
      const stderr={async write(bytes){throw new Error(new TextDecoder().decode(bytes));}};
      let result;
      try{
        const args=['--cat',docx?'/input.docx':rtf?'/input.rtf':odt?'/input.odt':xlsx?'/input.xlsx':'/input'];
        if(mode==='command')result=await api.soffice.createSofficeCommand().execute({command:'soffice',...api.createCommandArguments(args),cwd:'/spill',env:{},fs,signal:controller.signal,stdout,stderr,stdin:(async function*(){})()});
        else result=await api.soffice.runSofficeFileCli(args,{filesystem:fs,cwd:'/spill',signal:controller.signal,stdout,stderr});
      }catch(error){if(!controller.signal.aborted||error!==controller.signal.reason)throw error;cancelled=true;}finally{globalThis.Uint8Array=Native;activeRequest=undefined;await watch;}
      await backing.forget(input.ino,1);
      await env.PAGES.delete('input');
      return Response.json({result,cancelled,length,largest,peak,inputClosed,inputReads,largestInput,largestAllocation,events,
        remaining:(await env.PAGES.list({limit:1})).objects.length,namespace:await api.readFuseDirectory(namespace,'/spill'),hostGlobals:[typeof process,typeof Buffer,typeof require]});
    }};
  `) });
  await runtime.ready;
});
afterEach(async () => {
  await runtime.dispatchFetch("https://soffice.test/abort");
  const response = await pending?.catch(() => undefined);
  if (response && !response.bodyUsed) await response.arrayBuffer();
  pending = undefined;
  const bucket = await runtime.getR2Bucket("PAGES");
  for (;;) {
    const page = await bucket.list({ limit: 100 });
    if (!page.objects.length) break;
    await bucket.delete(page.objects.map(object => object.key));
  }
});
afterAll(async () => { await runtime?.dispose(); });

it.for(["sdk", "command", "cancel", "rtf-sdk", "rtf-command", "rtf-cancel", "odt-sdk", "odt-command", "odt-cancel", "xlsx-sdk", "xlsx-command", "xlsx-cancel", "docx-sdk", "docx-command", "docx-cancel"])("streams Soffice text through external Worker backing (%s)", { timeout: 15000 }, async (mode, context) => {
  const bucket = await runtime.getR2Bucket("PAGES");
  expect((await bucket.list({ limit: 1 })).objects).toEqual([]);
  // The command delegates to the SDK; keep spill coverage in SDK/cancellation
  // cases and exercise command output wiring with a small input.
  const paddingBytes = mode.endsWith("command") ? 0 : inputBytes;
  const payloadBytes = mode.endsWith("command") ? 32 : mode.includes("-") ? 65536 : inputBytes;
  // Each binary span occupies one 16 KiB input page, including its 10-byte
  // control. Parsing still revisits every spilled page without walking 8 MiB of
  // ignored text byte by byte; plain-comment parsing has its own unit coverage.
  const source = mode.startsWith("rtf-") ? new TextEncoder().encode("{\\rtf1 {\\*\\comment " + ("\\bin16374 " + "a".repeat(16374)).repeat(paddingBytes / 16384) + "}" + "a".repeat(payloadBytes) + "\\par }") : new Uint8Array(payloadBytes).fill(97);
  await bucket.put("input", mode.startsWith("docx-") ? createStoredZipArchive({ ...Object.fromEntries(Object.entries(docxMetadata).map(([name, xml]) => [name, new TextEncoder().encode(xml)])), "word/document.xml": new TextEncoder().encode(docxDocumentPrefix + "<w:p><w:r><w:t>" + "a".repeat(payloadBytes) + "</w:t></w:r></w:p>" + docxDocumentSuffix), "padding.bin": new Uint8Array(paddingBytes) }) : mode.startsWith("odt-") ? createStoredZipArchive({
    "padding.bin": new Uint8Array(paddingBytes),
    "content.xml": new TextEncoder().encode("<office><text:p>" + "a".repeat(payloadBytes) + "</text:p></office>")
  }) : mode.startsWith("xlsx-") ? createStoredZipArchive({
    "padding.bin": new Uint8Array(paddingBytes),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode('<worksheet><row><c t="s"><v>0</v></c></row></worksheet>'),
    "xl/sharedStrings.xml": new TextEncoder().encode("<sst><si><t>" + "a".repeat(payloadBytes) + "</t></si></sst>")
  }) : source);
  const response = await (pending = runtime.dispatchFetch("https://soffice.test/" + mode));
  context.signal.throwIfAborted();
  expect(response.status, response.status === 200 ? undefined : await response.clone().text()).toBe(200);
  const result = await response.json() as { result?: { exitCode: number }; cancelled: boolean; length: number; largest: number; peak: number; inputClosed: number; inputReads: number; largestInput: number; largestAllocation: number; events: { opened: number; closed: number; writes: number; reads: number; largestTransfer: number }; remaining: number; namespace: unknown[]; hostGlobals: string[] };
  expect(result.cancelled).toBe(mode.endsWith("cancel"));
  const expectedLength = payloadBytes + (mode.startsWith("docx-") ? 4 : 1); // DOCX includes the UTF-8 BOM.
  if (mode.endsWith("cancel")) expect(result.length).toBeLessThan(expectedLength);
  else { expect(result.result?.exitCode).toBe(0); expect(result.length).toBe(expectedLength); }
  expect(result.peak).toBe(1); expect(result.largest).toBeLessThanOrEqual(49152);
  expect(result.inputClosed).toBe(1); expect(result.inputReads).toBeGreaterThan(0);
  expect(result.largestInput).toBeLessThanOrEqual(16384); expect(result.largestAllocation).toBeLessThanOrEqual(65536);
  expect(result.events.closed).toBe(result.events.opened);
  if (!mode.endsWith("command")) {
    expect(result.inputReads).toBeGreaterThan(defaultStorageCacheBytes / 16384);
    expect(result.events.opened).toBeGreaterThan(0);
    expect(result.events.reads).toBeGreaterThan(0); expect(result.events.writes).toBeGreaterThan(0);
    if (mode.startsWith("rtf-")) expect(result.events.reads).toBeGreaterThanOrEqual(defaultStorageCacheBytes / 16384);
  }
  expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);
  expect(result.remaining).toBe(0); expect(result.namespace).toEqual([]); expect(result.hostGlobals).toEqual(["undefined", "undefined", "undefined"]);
});
