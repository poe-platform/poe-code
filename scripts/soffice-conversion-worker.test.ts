import { workerdBundle } from "./workerd-bundle.fixture.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "../packages/safe-bash-command-soffice/src/docx-parts.js";
import { xlsxMetadata, xlsxDocumentPrefix, xlsxDocumentSuffix } from "../packages/safe-bash-command-soffice/src/xlsx-parts.js";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { PdfDocument, encodePng, extractDocumentImages } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries } from "safe-bash-command-soffice";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { parseXml } from "@poe-code/safe-fs/xml";

const xlsxParts: Record<string, string> = xlsxMetadata("Sheet1");
xlsxParts["[Content_Types].xml"] = xlsxParts["[Content_Types].xml"]!.replace('</Types>', '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>');
xlsxParts["xl/_rels/workbook.xml.rels"] = xlsxParts["xl/_rels/workbook.xml.rels"]!.replace('</Relationships>', '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>');

// PDF writers embed and subset fixed built-in fonts; keep that allowance below
// the large source size so a whole-document copy still fails.
const pdfFontBytes = 1024 * 1024;
const inputBytes = defaultStorageCacheBytes + 16384;
let runtime: Miniflare;
let pending: ReturnType<Miniflare["dispatchFetch"]> | undefined;

// Bundle and start workerd once; each request still owns its namespace and backing.
beforeAll(async () => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../", import.meta.url)), contents: `
    export * as soffice from "safe-bash-command-soffice";
    export { createCommandArguments } from "safe-bash-contracts/command";
    export { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, statFusePath } from "@poe-code/safe-fs/core";
    export { createR2PagedFixture } from "./scripts/pandoc-r2-storage.fixture.mjs";
  ` }, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/soffice", loader: { ".wasm": "copy" }, write: false, metafile: true, logLevel: "silent" });
  expect(Object.keys(bundle.metafile!.inputs).filter(path => path.includes("/src/") || path.startsWith("node:"))).toEqual([]);
  runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    let active,paused=false;
    export default {async fetch(request,env){
      const url=new URL(request.url);
      if(url.pathname==='/status')return Response.json({paused});
      if(url.pathname==='/abort'){if(active)active.cancel=true;return new Response(null);}
      if(url.pathname==='/download'){
        const prefix=url.searchParams.get('prefix'),count=Number(url.searchParams.get('count'));let index=0;
        return new Response(new ReadableStream({async pull(controller){
          if(index===count){controller.close();return;}
          const key=prefix+index++,object=await env.PAGES.get(key);
          if(!object)throw new Error('Missing publication page');
          const bytes=new Uint8Array(await object.arrayBuffer());
          if(bytes.length>16384)throw new Error('Oversized publication page');
          if(index%100===0||index===count){
            const first=Math.floor((index-1)/100)*100;
            await env.PAGES.delete(Array.from({length:index-first},(_,offset)=>prefix+(first+offset)));
          }
          controller.enqueue(bytes);
        }}));
      }
      const rawMode=new URL(request.url).pathname.slice(1),pptxInput=rawMode.startsWith('pptx-input-'),docxRich=pptxInput||rawMode.startsWith('docx-input-'),docxInput=docxRich||rawMode.startsWith('docx-text-'),textKind=rawMode.split('-')[0],csvInput=['csv','txt','md'].includes(textKind),mode=docxRich?rawMode.replace(pptxInput?'pptx-input-':'docx-input-','odt-'):docxInput?rawMode.replace('docx-text-','xlsx-'):csvInput?'xlsx-'+rawMode.slice(textKind.length+1):rawMode,copy=mode==='copy',xlsx=mode.startsWith('xlsx-'),xlsxHtml=mode.startsWith('xlsx-html-'),csv=mode.startsWith('xlsx-csv-'),rewrite=mode.startsWith('xlsx-rewrite-'),odt=mode.startsWith('odt-'),odtHtml=mode.startsWith('odt-html-'),plain=mode.includes('plain'),docx=mode.includes('docx'),pdf=mode.includes('pdf'),cancel=mode.endsWith('cancel'),namespace=api.createMemoryFuseFileSystem();
      await api.mkdirFusePath(namespace,'/spill');await api.mkdirFusePath(namespace,'/out');
      const {fs:backing,events}=api.createR2PagedFixture(namespace,env.PAGES);
      const controller=new AbortController(),reason=new Error('cancelled'),operation={cancel:false};active=operation;
      // Abort in the owning request: workerd cannot dispatch native signal listeners across requests.
      const watch=(async()=>{while(active===operation){await scheduler.wait(10);if(operation.cancel){controller.abort(reason);return;}}})();
      let published,created=0,removed=0,closed=0,largestWrite=0,inputClosed=0,largestAllocation=0;
      const inputPath=pptxInput?'/input.pptx':docxInput?'/input.docx':copy||plain?'/input.txt':odt?'/input.odt':xlsx?(pptxInput?'/input.pptx':docxInput?'/input.docx':csvInput?'/input.'+textKind:'/input.xlsx'):'/input.rtf';await api.writeFuseFile(namespace,inputPath,new Uint8Array());
      const input=await backing.lookup(backing.root,new TextEncoder().encode(inputPath.slice(1))),meta=await env.PAGES.head('input');
      const fs=new Proxy(backing,{get(target,key){
        if(key==='fileInfo')return (ino,fh,options)=>ino===input.ino?Promise.resolve({seekable:false}):target.fileInfo(ino,fh,options);
        if(key==='read')return async(ino,fh,position,length,options)=>{
          if(ino!==input.ino)return target.read(ino,fh,position,length,options);
          await target.getattr(ino,fh,options);
          if(rawMode==='rtf-interrupt'&&position>${defaultStorageCacheBytes}n){paused=true;while(!controller.signal.aborted)await scheduler.wait(1);controller.signal.throwIfAborted();}
          const count=Math.min(length,16384,Math.max(0,meta.size-Number(position)));if(!count)return new Uint8Array();
          const object=await env.PAGES.get('input',{range:{offset:Number(position),length:count},onlyIf:{etagMatches:meta.etag}});
          if(!object?.body)throw new Error('Source identity changed');const bytes=new Uint8Array(await object.arrayBuffer());return bytes;
        };
        if(key==='release')return async(ino,fh)=>{try{await target.release(ino,fh);}finally{if(ino===input.ino)inputClosed++;}};
        if(key==='publish')return async(parent,name,source,options)=>{
          const info={prefix:'output-'+crypto.randomUUID()+'/',count:0,size:0};created++;
          try{
            for await(const bytes of source){
              options?.signal?.throwIfAborted();if(bytes.length>16384)throw new Error('Oversized publication write');largestWrite=Math.max(largestWrite,bytes.length);
              await env.PAGES.put(info.prefix+info.count++,bytes);info.size+=bytes.length;
              if(cancel)controller.abort(reason);options?.signal?.throwIfAborted();
            }
            // The native commit retains an empty namespace receipt; immutable
            // external pages own the published payload.
            const entry=await target.publish(parent,name,(async function*(){})(),options);published=info;return entry;
          }finally{
            closed++;removed++;
            if(published!==info)for(let index=0;index<info.count;index++)await env.PAGES.delete(info.prefix+index);
          }
        };
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.length??0;largestAllocation=Math.max(largestAllocation,length);if(length>(pdf?${pdfFontBytes}:65536))throw new Error('Unbounded allocation '+length);return Reflect.construct(target,args);}});
      const stdout={async write(bytes){if(bytes.length>65536)throw new Error('Oversized status');}},stderr={async write(bytes){throw new Error(new TextDecoder().decode(bytes));}};
      const args=['--convert-to',rewrite?'xlsx':docx?'docx':pdf?(docxInput&&!pptxInput?'pdf:writer_pdf_Export:{"UseLosslessCompression":true,"ReduceImageResolution":false}':'pdf'):csv?'csv':xlsxHtml?'html':copy||xlsx||odt&&!odtHtml?'txt':'html','--outdir','/out',pptxInput?'/input.pptx':docxInput?'/input.docx':copy||plain?'/input.txt':odt?'/input.odt':xlsx?(pptxInput?'/input.pptx':docxInput?'/input.docx':csvInput?'/input.'+textKind:'/input.xlsx'):'/input.rtf'];let result,cancelled=false;
      try{
        if(mode.endsWith('command'))result=await api.soffice.createSofficeCommand().execute({command:'soffice',...api.createCommandArguments(args),cwd:'/spill',env:{},fs,signal:controller.signal,stdout,stderr,stdin:(async function*(){})()});
        else result=await api.soffice.runSofficeFileCli(args,{filesystem:fs,cwd:'/spill',signal:controller.signal,stdout,stderr});
      }catch(error){if(!controller.signal.aborted||error!==controller.signal.reason)throw error;cancelled=true;}finally{globalThis.Uint8Array=Native;active=undefined;paused=false;await watch;}
      const binary=docx||pdf||rewrite;let length=binary&&published?published.size:0,hash=2166136261;
      if(published&&!binary)for(let index=0;index<published.count;index++){
        const object=await env.PAGES.get(published.prefix+index),bytes=new Uint8Array(await object.arrayBuffer());
        for(const byte of bytes)hash=Math.imul(hash^byte,16777619)>>>0;length+=bytes.length;
        if((index+1)%100===0||index+1===published.count){
          const first=Math.floor(index/100)*100;
          await env.PAGES.delete(Array.from({length:index-first+1},(_,offset)=>published.prefix+(first+offset)));
        }
      }
      const outputs=(await api.readFuseDirectory(namespace,'/out')).map(entry=>({name:new TextDecoder('utf-8',{ignoreBOM:true}).decode(entry.name),type:entry.type}));
      for(const entry of outputs)if((await api.statFusePath(namespace,'/out/'+entry.name)).size!==0n)throw new Error('Resident output payload');
      await backing.forget(input.ino,1);
      await env.PAGES.delete('input');
      return Response.json({publication:binary&&published?{prefix:published.prefix,count:published.count}:undefined,result,cancelled,length,hash,created,removed,closed,largestWrite,inputClosed,largestAllocation,events,
        remaining:(await env.PAGES.list({limit:1})).objects.length,scratch:await api.readFuseDirectory(namespace,'/spill'),outputs,hostGlobals:[typeof process,typeof Buffer,typeof require]});
    }};
  `) });
  await runtime.ready;
});
afterEach(async () => {
  // Vitest timeouts do not stop a fetch. Abort and drain it before reusing R2
  // or disposing Miniflare, whose proxy waits for outstanding requests.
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

for (const leaveRunning of [true, false]) it(leaveRunning ? "drains an unfinished request before reusing the Worker" : "cleans backing after external cancellation", async context => {
  const bucket = await runtime.getR2Bucket("PAGES");
  expect((await bucket.list()).objects).toEqual([]);
  await bucket.put("input", new TextEncoder().encode("{\\rtf1 " + "a".repeat(defaultStorageCacheBytes + 32768) + "\\par }"));
  pending = runtime.dispatchFetch("https://soffice.test/rtf-interrupt");
  for (;;) {
    const status = await runtime.dispatchFetch("https://soffice.test/status");
    const state = await status.json() as { paused: boolean };
    context.signal.throwIfAborted();
    if (state.paused) break;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  if (leaveRunning) return;
  await runtime.dispatchFetch("https://soffice.test/abort");
  const response = await pending;
  expect(response.status, response.status === 200 ? undefined : await response.clone().text()).toBe(200);
  const result = await response.json() as { cancelled: boolean; inputClosed: number; created: number; remaining: number; scratch: unknown[]; outputs: unknown[]; events: { opened: number; closed: number } };
  expect(result.cancelled).toBe(true);
  expect(result.inputClosed).toBe(1);
  expect(result.created).toBe(0);
  expect(result.events.opened).toBe(1);
  expect(result.events.closed).toBe(result.events.opened);
  expect(result.remaining).toBe(0);
  expect(result.scratch).toEqual([]);
  expect(result.outputs).toEqual([]);
  expect((await bucket.list()).objects).toEqual([]);
}, 20000);

it.for(["copy", "rtf-sdk", "rtf-command", "cancel", "docx-sdk", "docx-command", "docx-cancel", "plain-sdk", "plain-command", "plain-cancel", "docx-plain-sdk", "docx-plain-command", "pdf-sdk", "pdf-command", "pdf-cancel", "pdf-plain-sdk", "odt-sdk", "odt-command", "odt-cancel", "odt-html-sdk", "odt-html-command", "odt-html-cancel", "odt-docx-sdk", "odt-docx-command", "odt-docx-cancel", "odt-pdf-sdk", "odt-pdf-command", "odt-pdf-cancel", "xlsx-sdk", "xlsx-command", "xlsx-cancel", "xlsx-html-sdk", "xlsx-html-command", "xlsx-html-cancel", "xlsx-docx-sdk", "xlsx-docx-command", "xlsx-docx-cancel", "xlsx-pdf-sdk", "xlsx-pdf-command", "xlsx-pdf-cancel", "xlsx-csv-sdk", "xlsx-csv-command", "xlsx-csv-cancel", "xlsx-rewrite-sdk", "xlsx-rewrite-command", "xlsx-rewrite-cancel", "csv-text-sdk", "csv-text-command", "csv-text-cancel", "csv-html-sdk", "csv-html-command", "csv-html-cancel", "csv-docx-sdk", "csv-docx-command", "csv-docx-cancel", "csv-pdf-sdk", "csv-pdf-command", "csv-pdf-cancel", "csv-csv-sdk", "csv-csv-command", "csv-csv-cancel", "csv-rewrite-sdk", "csv-rewrite-command", "csv-rewrite-cancel", "txt-csv-sdk", "txt-csv-command", "txt-csv-cancel", "txt-rewrite-sdk", "txt-rewrite-command", "txt-rewrite-cancel", "md-csv-sdk", "md-csv-command", "md-csv-cancel", "md-rewrite-sdk", "md-rewrite-command", "md-rewrite-cancel", "docx-text-sdk", "docx-text-command", "docx-text-cancel", "docx-input-html-sdk", "docx-input-html-command", "docx-input-html-cancel", "docx-input-docx-sdk", "docx-input-docx-command", "docx-input-docx-cancel", "docx-input-pdf-sdk", "docx-input-pdf-command", "docx-input-pdf-cancel", "pptx-input-txt-sdk", "pptx-input-txt-command", "pptx-input-txt-cancel", "pptx-input-html-sdk", "pptx-input-html-command", "pptx-input-html-cancel", "pptx-input-docx-sdk", "pptx-input-docx-command", "pptx-input-docx-cancel", "pptx-input-pdf-sdk", "pptx-input-pdf-command", "pptx-input-pdf-cancel"])("publishes Soffice conversion through external Worker staging (%s)", { timeout: 20000 }, async (mode, context) => {
  const pptxInput = mode.startsWith("pptx-input-"), docxRich = pptxInput || mode.startsWith("docx-input-"), docxInput = docxRich || mode.startsWith("docx-text-");
  if (docxRich) mode = mode.replace(pptxInput ? "pptx-input-" : "docx-input-", "odt-");
  else if (docxInput) mode = mode.replace("docx-text-", "xlsx-");
  const textKind = mode.split("-")[0]!, csvInput = ["csv", "txt", "md"].includes(textKind);
  if (csvInput) mode = "xlsx-" + mode.slice(textKind.length + 1);
  // Keep layout fixtures small: a single enormous table row cannot fit on a
  // PDF page. Padding still forces archived/RTF input through remote storage.
  // The command delegates to the SDK. Exercise its argument/output wiring with
  // small inputs; SDK and cancellation cases retain the full spill checks.
  const paddingBytes = mode.endsWith("command") ? 0 : inputBytes;
  const payload = "a".repeat(mode === "copy" ? inputBytes : mode.endsWith("command") || mode.includes("pdf") ? 32 : 32768);
  const source = mode === "copy" ? payload : mode.includes("plain") ? payload + "\n" : "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\f0\\fs24 {\\*\\comment " + "a".repeat(paddingBytes) + "}" + payload + "\\par }";
  const withImage = docxRich && mode.includes("pdf"), pixels = withImage ? new Uint8Array(257 * 1025 * 4) : undefined;
  if (pixels) { let seed = 17; for (let index = 0; index < pixels.length; index++) { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; pixels[index] = seed & 255; } }
  const media = pixels ? encodePng({width: 257, height: 1025, data: pixels.slice()}) : undefined;
  const encoder = new TextEncoder();
  let parts: Record<string, Uint8Array> | undefined;
  if (pptxInput) {
    parts = {
      "ppt/slides/slide1.xml": encoder.encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>' + payload + '</a:t></a:r></a:p></p:txBody></p:sp>' + (withImage ? '<p:pic><a:off x="0" y="0"/><a:ext cx="304800" cy="304800"/><a:blip r:embed="pic"/></p:pic>' : "") + '</p:spTree></p:cSld></p:sld>'),
      ...(media ? {"ppt/media/pic.png": media, "ppt/slides/_rels/slide1.xml.rels": encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="pic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/pic.png"/></Relationships>')} : {})
    };
  } else if (docxInput) {
    parts = {
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, xml]) => [name, encoder.encode(xml)])),
      "word/document.xml": encoder.encode(docxDocumentPrefix.replace('<w:body>', '<w:body xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">') + "<w:p>" + (docxRich ? '<w:pPr><w:pStyle w:val="CustomSection"/></w:pPr>' : "") + "<w:r><w:t>" + payload + "</w:t></w:r></w:p>" + (withImage ? '<w:p><w:r><w:drawing><wp:extent cx="304800" cy="304800"/><a:blip r:embed="pic"/></w:drawing></w:r></w:p>' : "") + docxDocumentSuffix),
      ...(media ? {"word/media/pic.png": media} : {}),
      ...(docxRich ? {
        "word/_rels/document.xml.rels": encoder.encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' + (media ? '<Relationship Id="pic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic.png"/>' : "") + '</Relationships>'),
        "word/styles.xml": encoder.encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="CustomSection"><w:name w:val="Custom Section"/></w:style></w:styles>')
      } : {})
    };
  } else if (!csvInput && mode.startsWith("odt-")) {
    parts = { "content.xml": encoder.encode(mode.startsWith("odt-pdf-") ? "<office><table:table><table:table-row><table:table-cell>" + payload + "</table:table-cell></table:table-row></table:table></office>" : "<office><text:" + (mode.startsWith("odt-html-") ? "h" : "p") + ">" + payload + "</text:" + (mode.startsWith("odt-html-") ? "h" : "p") + "></office>") };
  } else if (!csvInput && mode.startsWith("xlsx-")) {
    parts = {
      ...Object.fromEntries(Object.entries(xlsxParts).map(([name, xml]) => [name, encoder.encode(xml)])),
      "xl/worksheets/sheet1.xml": encoder.encode(xlsxDocumentPrefix + '<row r="1"><c r="A1" t="s"><v>0</v></c></row>' + xlsxDocumentSuffix),
      "xl/sharedStrings.xml": encoder.encode('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>' + payload + '</t></si></sst>')
    };
  }
  if (parts) parts["padding.bin"] = new Uint8Array(paddingBytes);
  const input = parts ? createStoredZipArchive(parts) : encoder.encode(csvInput ? textKind === "md" ? "|" + payload + "|\n|-|\n" : '"' + payload + '"\r\n' : source);
  const bucket = await runtime.getR2Bucket("PAGES");
  expect((await bucket.list({ limit: 1 })).objects).toEqual([]);
  await bucket.put("input", input);
  const response = await (pending = runtime.dispatchFetch("https://soffice.test/" + (docxRich ? mode.replace("odt-", pptxInput ? "pptx-input-" : "docx-input-") : docxInput ? mode.replace("xlsx-", "docx-text-") : csvInput ? mode.replace("xlsx-", textKind + "-") : mode))); context.signal.throwIfAborted(); expect(response.status, response.status === 200 ? undefined : await response.text()).toBe(200);
  const result = await response.json() as { publication?: { prefix: string; count: number }; result?: { exitCode: number }; cancelled: boolean; length: number; hash: number; created: number; removed: number; closed: number; largestWrite: number; inputClosed: number; largestAllocation: number; events: { opened: number; closed: number; reads: number; writes: number; largestTransfer: number }; remaining: number; scratch: unknown[]; outputs: { name: string }[]; hostGlobals: string[] };
  expect(result.cancelled).toBe(mode.endsWith("cancel"));
  if (mode.endsWith("cancel")) { expect(result.outputs).toEqual([]); expect(result.length).toBe(0); }
  else if (mode.includes("docx") || mode.includes("pdf") || mode.startsWith("xlsx-rewrite-")) {
    expect(result.result?.exitCode).toBe(0);
    expect(result.outputs.map(entry => entry.name)).toEqual([mode.includes("pdf") ? "input.pdf" : mode.startsWith("xlsx-rewrite-") ? "input.xlsx" : "input.docx"]);
    const download = await runtime.dispatchFetch("https://soffice.test/download?" + new URLSearchParams({
      prefix: result.publication!.prefix, count: String(result.publication!.count)
    }));
    expect(download.status).toBe(200);
    const archive = new Uint8Array(await download.arrayBuffer());
    expect(archive.length).toBe(result.length);
    if (mode.includes("pdf")) {
      const document = PdfDocument.load(archive);
      expect(document.pageCount).toBe(1);
      if (withImage) {
        const images = extractDocumentImages(document.cos);
        expect(images).toHaveLength(1); expect(images[0]!.bitmap.width).toBe(257); expect(images[0]!.bitmap.height).toBe(1025);
        expect(images[0]!.bitmap.data.length).toBe(pixels!.length);
        expect(images[0]!.bitmap.data.every((byte, index) => byte === pixels![index])).toBe(true);
      }
      expect(document.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).toBe(payload);
    } else {
    const entries = readZipArchiveEntries(archive);
    const rewrite = mode.startsWith("xlsx-rewrite-");
    expect(Array.from(entries.keys()).sort()).toEqual((docxInput && !pptxInput ? Object.keys(parts!) : rewrite ? ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml", "xl/styles.xml", ...(!csvInput ? ["docProps/app.xml", "docProps/core.xml", "docProps/custom.xml"] : [])] : ["[Content_Types].xml", "_rels/.rels", "word/document.xml", ...(pptxInput ? ["word/_rels/document.xml.rels", "word/styles.xml"] : mode.startsWith("odt-") ? ["docProps/app.xml", "word/_rels/document.xml.rels", "word/settings.xml"] : [])]).sort());
    if (pptxInput) {
      const styles = parseXml(new TextDecoder().decode(entries.get("word/styles.xml")));
      expect(styles.children.map(style => [style.localName, style.attributes.find(a => a.localName === "styleId")?.value])).toEqual([["style", "Heading1"]]);
      expect(styles.children[0]!.children.find(node => node.localName === "pPr")?.children.map(node => [node.localName, node.attributes.find(a => a.localName === "val")?.value])).toEqual([["outlineLvl", "0"]]);
      const relationships = parseXml(new TextDecoder().decode(entries.get("word/_rels/document.xml.rels")));
      expect(relationships.children.map(node => [node.attributes.find(a => a.localName === "Type")?.value, node.attributes.find(a => a.localName === "Target")?.value])).toEqual([
        ["http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles", "styles.xml"]
      ]);
      const types = parseXml(new TextDecoder().decode(entries.get("[Content_Types].xml")));
      expect(types.children.find(node => node.attributes.some(a => a.localName === "PartName" && a.value === "/word/styles.xml"))?.attributes.find(a => a.localName === "ContentType")?.value).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml");
    }
    if (docxInput && !pptxInput) {
      expect(archive.length).toBe(input.length);
      expect(archive.every((byte, index) => byte === input[index])).toBe(true);
    }
    const nodes = [parseXml(new TextDecoder().decode(entries.get(rewrite ? "xl/worksheets/sheet1.xml" : "word/document.xml")))];
    let text = "";
    while (nodes.length) {
      const node = nodes.pop()!;
      if (node.localName === "t") text += node.text;
      else nodes.push(...node.children.toReversed());
    }
    expect(text).toBe(payload);
    }
    expect((await bucket.list()).objects).toEqual([]);
  }
  else {
    const xlsxHtml = mode.startsWith("xlsx-html-");
    const paragraph = mode.startsWith("rtf-")
      ? '<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%;page-break-inside:auto;page-break-after:auto;widows:1;orphans:1"><span style="color:#000000;font-size:12pt;font-family:&quot;Arial&quot;">' + payload + '</span></p>'
      : docxRich && !pptxInput
        ? '<h1 style="margin-bottom:0pt;line-height:100%"><span style="font-weight:normal">' + payload + '</span></h1>'
        : '<' + (mode.startsWith("odt-html-") ? "h1" : "p") + '>' + payload + '</' + (mode.startsWith("odt-html-") ? "h1" : "p") + '>';
    const expected = (docxInput && !docxRich || !docxInput && mode.startsWith("odt-") && !mode.startsWith("odt-html-")) ? "\uFEFF" + payload + "\n" : pptxInput && mode.startsWith("odt-txt-") ? payload + "\n\n" : xlsxHtml ? '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>input</title></head><body>\n' + (csvInput ? '<table>\n' : '<h1>Overview</h1>\n<ul>\n<li><a href="#sheet-1">Sheet1</a></li>\n</ul>\n<h1 id="sheet-1">Sheet 1: <em>Sheet1</em></h1>\n<table cellspacing="0">\n<colgroup>\n<col span="1" style="width:61px">\n</colgroup>\n') + '  <tr><td>' + payload + '</td></tr>\n</table>\n</body></html>\n' : mode === "copy" ? payload : (mode.startsWith("xlsx-") || mode.startsWith("odt-") && !mode.startsWith("odt-html-")) ? payload + "\n" : '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>input</title></head><body>\n' + paragraph + '\n</body></html>\n';
    const bytes = new TextEncoder().encode(expected); let hash = 2166136261;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
    expect(result.result?.exitCode).toBe(0); expect(result.length).toBe(bytes.length); expect(result.hash).toBe(hash);
    expect(result.outputs.map(entry => entry.name)).toEqual([xlsxHtml ? "input.html" : mode.startsWith("xlsx-csv-") ? "input.csv" : mode === "copy" || (mode.startsWith("xlsx-") || mode.startsWith("odt-") && !mode.startsWith("odt-html-")) ? "input.txt" : "input.html"]);
  }
  expect(result.created).toBe(1); expect(result.removed).toBe(1); expect(result.closed).toBe(1);
  expect(result.inputClosed).toBe(1); expect(result.largestWrite).toBeLessThanOrEqual(16384); expect(result.largestAllocation).toBeLessThanOrEqual(mode.includes("pdf") ? pdfFontBytes : 65536);
  // Cache residency decides the number of backing handles. Large inputs must
  // actually spill; every acquired handle must drain on success and cancellation.
  if (input.length > defaultStorageCacheBytes) {
    expect(result.events.opened).toBeGreaterThan(0);
    expect(result.events.reads).toBeGreaterThan(0);
    expect(result.events.writes).toBeGreaterThan(0);
  }
  expect(result.events.closed).toBe(result.events.opened);
  expect(result.events.largestTransfer).toBeLessThanOrEqual(16384); expect(result.remaining).toBe(result.publication ? 1 : 0); expect(result.scratch).toEqual([]);
  expect(result.hostGlobals).toEqual(["undefined", "undefined", "undefined"]);
});
