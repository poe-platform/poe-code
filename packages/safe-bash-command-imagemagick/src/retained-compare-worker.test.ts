import {workerdBundle} from "../../../scripts/workerd-bundle.fixture.js";
import { strictEqual } from "node:assert";
import { isDeepStrictEqual } from "node:util";
import { PdfDocument } from "@poe-code/pdf-ast";
import { beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import sharp, { decodeImage } from "@poe-code/image-ast";
import { runCompareCli, runConvertCli, runMogrifyCli, runCompositeCli, runMontageCli } from "./index.js";

// Every case executes the same worker module in a fresh, isolated runtime.
// Compare storage uses 64 KiB scratch pages; the backing service stores 16 KiB pages.
let workerModules: ReturnType<typeof workerdBundle>;
beforeAll(async () => {
    const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../../../", import.meta.url)), sourcefile: "pdf-metadata-worker.ts", contents: `
 import {runCompareCli,runConvertCli,runMogrifyCli,runCompositeCli,runMontageCli} from './packages/safe-bash-command-imagemagick/src/index.ts';
 import {FsError} from '@poe-code/safe-fs/contracts';
 export default {async fetch(request,env){const {size,stdout,operand,tool,args}=await request.json();let outputSize=0;const output={async write(bytes){await env.BACKING.fetch('https://backing/result?position='+outputSize,{method:'PUT',body:bytes});outputSize+=bytes.length;}};let id=0,opened=0,closed=0,removed=0,maxAllocation=0,fontHeapViews=0,reads=0;const scope={},files=new Map([['/input',{id:'input',size}]]);
 const root={id:'root',size:0,revision:{}},anonymous=new Set();for(const file of files.values())file.revision={};
 const stat=(file)=>({type:file===root?'directory':'file',size:BigInt(file.size),allocatedBytes:BigInt(file.size),mode:448,nlink:1,uid:0,gid:0,mtimeNs:0n,ctimeNs:0n,atimeNs:0n,revision:file.revision,anonymousFiles:true,atomicPublication:true});
 const fs={root,async lookup(parent,name){const file=files.get('/'+new TextDecoder().decode(name));if(!file)throw new FsError('ENOENT');return {ino:file,attr:stat(file)};},async getattr(ino){return stat(ino);},async access(){},async forget(){},async readlink(){throw new FsError('EINVAL');},
 async open(ino){opened++;return {ino,cursor:0n};},async fileInfo(ino){return {seekable:true};},
 async createAnonymous(){const ino={id:String(++id),size:0,revision:{}};anonymous.add(ino);opened++;return {ino,fh:{ino},attr:stat(ino)};},
 async write(ino,fh,position,bytes){if(bytes.length>65536)throw new Error('large scratch write');await env.BACKING.fetch('https://backing/'+ino.id+'?position='+position,{method:'PUT',body:bytes});ino.size=Math.max(ino.size,Number(position)+bytes.length);ino.revision={};return bytes.length;},
 async read(ino,fh,position,length){if(length>65536)throw new Error('large request');if(!true){if(position!==fh.cursor)throw new FsError('ESPIPE');length=Math.min(length,16384);}reads++;const response=await env.BACKING.fetch('https://backing/'+ino.id+'?position='+position+'&length='+length);const bytes=new Uint8Array(await response.arrayBuffer());fh.cursor=position+BigInt(bytes.length);return bytes;},
 async release(ino){closed++;if(anonymous.delete(ino)){removed++;await env.BACKING.fetch('https://backing/'+ino.id,{method:'DELETE'});}},
 async publish(parent,name,source){const path='/'+new TextDecoder().decode(name),key=path==='/middle.bmp'?'middle':'result';let size=0;for await(const bytes of source){await env.BACKING.fetch('https://backing/'+key+'?position='+size,{method:'PUT',body:bytes});size+=bytes.length;}if(key==='result')outputSize=size;const ino={id:key,size,revision:{}};files.set(path,ino);return {ino,attr:stat(ino)};},
 };

 // FreeType owns a fixed 4 MiB heap, independent of image dimensions.
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.byteLength??value?.length??0;if(operand.startsWith('label:')&&value instanceof ArrayBuffer&&value.byteLength===4194304){fontHeapViews++;return Reflect.construct(target,args);}maxAllocation=Math.max(maxAllocation,length);if(length>65536)throw new Error('unbounded compare allocation '+length);return Reflect.construct(target,args);}});
 try{const input={filesystem:fs,cwd:'/',...(stdout?{stdout:output}:{})};const metadata=tool==='montage'?await runMontageCli([...args,stdout?'png:-':'png:/out.bmp'],input):tool==='composite'?await runCompositeCli([...args,stdout?'png:-':'png:/out.bmp'],input):tool==='compare'?await runCompareCli([operand,operand,stdout?'bmp:-':'/out.bmp'],input):tool==='mogrify'?await runMogrifyCli(["-format","png",...args.slice(3),operand],input):await runConvertCli([...args,tool==='convert-text'?(stdout?"txt:-":"txt:/out.bmp"):tool==='convert-animation'?"gif:/out.bmp":stdout?"png:-":"png:/out.bmp"],input);return Response.json({metadata,opened,closed,removed,files:files.size,reads,maxAllocation,fontHeapViews,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});}finally{globalThis.Uint8Array=Native;}
 }};` }, bundle: true, write: false, alias: { "@poe-code/pdf-ast/image": fileURLToPath(new URL("../../pdf-ast/src/image.ts", import.meta.url)), "@poe-code/pdf-ast": fileURLToPath(new URL("../../pdf-ast/src/index.ts", import.meta.url)), "@poe-code/image-ast/portable": fileURLToPath(new URL("../../image-ast/src/index.ts", import.meta.url)), "@poe-code/image-ast": fileURLToPath(new URL("../../image-ast/src/index.ts", import.meta.url)) }, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", metafile: true, logLevel: "silent" });
    expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm")))).toEqual([]);
    workerModules = workerdBundle(bundle, "export default api.default;");
});

for (const tool of ["compare", "convert", "mogrify", "convert-write", "convert-stack", "convert-animation", "convert-text", "composite", "montage", "convert-sequence", "convert-malformed"] as const)
for (const format of (tool === "compare" ? ["bmp", "svg", "label"] : (tool === "mogrify" || tool === "convert-write" || tool === "convert-stack" || tool === "convert-animation" || tool === "convert-text" || tool === "composite" || tool === "montage" || tool === "convert-sequence" || tool === "convert-malformed") ? ["bmp"] : ["bmp", "gradient", "radial-gradient", "pattern", "tile", "pdf"]) as ("bmp" | "svg" | "label" | "gradient" | "radial-gradient" | "pattern" | "tile" | "pdf")[])
// Keep each worker request below the normal test deadline without shrinking the
// input below the retained-storage threshold or dropping operation coverage.
for (const pipeline of tool === "convert-sequence" ? ["evaluate", "morph", "layers"] : format === "bmp" && (tool === "convert" || tool === "mogrify" || tool === "convert-write") ? ["color", "geometry", "filters", "effects", "drawing"] : ["default"])
describe(`${tool}, input=${format}, pipeline=${pipeline}`, () => {
    let fixture: {
        bytes: Uint8Array;
        generated: boolean;
        operand: string;
        args: string[];
        expectedFiles: Map<string, Uint8Array>;
        expected: Awaited<ReturnType<typeof runConvertCli>>;
    };
    // File and stdout cases share immutable input and the buffered oracle.
    beforeAll(async () => {
        const pixels = new Uint8Array(601 * 601 * 4);
        let state = 1234567;
        for (let i = 0; i < pixels.length; i++) {
            state ^= state << 13;
            state ^= state >>> 17;
            state ^= state << 5;
            pixels[i] = state & 255;
        }
        let bytes = format === "svg" ? new TextEncoder().encode('<svg width="601" height="601">' + " ".repeat(1048576) + '<rect width="601" height="601" fill="red"/><circle cx="300" cy="300" r="70" fill="blue"/></svg>') : await sharp(pixels, { raw: { width: 601, height: 601, channels: 4 } }).toFormat("bmp").toBuffer();
        if (format === "pdf") {
            const doc = PdfDocument.create(), png = await sharp(pixels, { raw: { width: 601, height: 601, channels: 4 } }).png().toBuffer();
            doc.addPage([73, 59]).drawImage(doc.embedPng(png), { x: 0, y: 0, width: 73, height: 59 });
            bytes = doc.save();
        }
        if (tool === "convert-malformed") bytes.fill(255);
        expect(bytes.length).toBeGreaterThan(1048576);
        const generated = ["label", "gradient", "radial-gradient", "pattern", "tile"].includes(format);
        const operand = format === "label" ? "label:" + "x<&😀".repeat(600) : format === "gradient" || format === "radial-gradient" ? format + ":red-blue" : format === "pattern" ? "pattern:checkerboard" : format === "tile" ? "tile:rose:" : "/input";
        const args = ["-size", "601x601", operand];
        if (pipeline === "color" || pipeline === "default") args.push("-flip", "-gamma", "1.4", "-colorspace", "gray");
        else args.push("-colorspace", "gray");
        if (pipeline === "color") args.push(
            "-modulate", "110,90,70", "-function", "Polynomial", "0.5,0.2",
            "-transparent", "red", "-level", "20%,80%,1.3", "-negate",
            "-black-threshold", "30%", "-normalize", "-auto-gamma",
        );
        if (pipeline === "geometry") args.push(
            "-crop", "590x590+5+5", "-background", "#ff00ff80", "-gravity", "center",
            "-extent", "601x601", "-alpha", "shape", "-color-matrix", "0,1,0 0,0,1 1,0,0",
            "-splice", "3x2+4+5", "-chop", "2x3+5+4", "-roll", "+103-77",
        );
        if (pipeline === "filters" || pipeline === "effects") args.push(
            "-background", "#ff00ff80", "-gravity", "center", "-alpha", "shape",
        );
        if (pipeline === "filters") args.push(
            "-emboss", "1", "-morphology", "Open", "3x5", "-statistic", "median", "3x5",
        );
        // Keep virtual-canvas and alpha transitions chained through pixel sampling.
        if (pipeline === "effects") args.push(
            "-shear", "3x2", "-distort", "SRT", "1.1,13", "-vignette", "0x2",
            "-shadow", "75x0.5-2+3", "-fx", "(u+p{w-1-i,h-1-j})/2",
        );
        if (pipeline === "drawing") args.push(
            "-background", "#ff00ff80", "-gravity", "center", "-alpha", "shape",
            "-fill", "#12345680", "-annotate", "+3+4", "Hello gjpqy",
            "-draw", "rectangle 1,2 11,12 circle 15,17 20,21 point 3,4 line 1,2 23,27",
            "-fill", "#65432180", "-fuzz", "100%", "-floodfill", "+0+0", "black",
            "-remap", "pattern:checkerboard",
        );
        if (tool === "convert-write") args.push("-write", "/middle.bmp", "-negate");
        if (tool === "convert-stack") args.splice(0, args.length, "-size", "601x601", operand, "-duplicate", "40", "-reverse", "-delete", "1-39", "(", "+clone", "-negate", ")", "-swap", "0,2", "-fx", "(u+v)/2", "+clone", "-append");
        if (tool === "convert-animation") args.splice(0, args.length, operand, "+clone", "-flop");
        if (tool === "convert-text") args.splice(0, args.length, operand, "-resize", "129x131!");
        if (tool === "composite") args.splice(0, args.length, "-compose", "multiply", "-geometry", "123x97+3+5", operand, operand);
        if (tool === "montage") args.splice(0, args.length, "-tile", "2x1", "-geometry", "307x311+2+3", "-border", "2", "-bordercolor", "#12345680", operand, operand);
        if (pipeline === "evaluate") args.splice(0, args.length, operand, "+clone", "-flop", "-evaluate-sequence", "Median", "+clone", "-negate", "-clut", "-separate", "-combine");
        if (pipeline === "morph") args.splice(0, args.length, operand, "+clone", "-morph", "1", "-append");
        if (pipeline === "layers") args.splice(0, args.length, operand, "-raise", "3", "-transpose", "-transverse", "-layers", "merge", "-tile", "2x3", "-deskew", "40%");
        if (tool === "convert-malformed") args.splice(0, args.length, operand);
        const expectedFiles = new Map([["/input", bytes]]), expected = tool === "montage" ? await runMontageCli([...args, "png:/out.bmp"], expectedFiles) : tool === "composite" ? await runCompositeCli([...args, "png:/out.bmp"], expectedFiles) : tool === "compare" ? await runCompareCli([operand, operand, "/out.bmp"], expectedFiles) : tool === "mogrify" ? await runMogrifyCli(["-format", "png", ...args.slice(3), operand], expectedFiles) : await runConvertCli([...args, tool === "convert-text" ? "txt:/out.bmp" : tool === "convert-animation" ? "gif:/out.bmp" : "png:/out.bmp"], expectedFiles);
        fixture = { bytes, generated, operand, args, expectedFiles, expected };
    });

for (const stdout of (tool === "mogrify" || tool === "convert-write" || tool === "convert-stack" || tool === "convert-animation") ? [false] : [false, true])
    it(`runs ${tool} in Workerd, input=${format}, pipeline=${pipeline}, stdout=${stdout}`, async () => {
        const { bytes, generated, operand, args, expectedFiles, expected } = fixture;
        const runtime = new Miniflare({ cf: false, workers: [
    { name: "image", compatibilityDate: "2026-07-01", ...workerModules, serviceBindings: { BACKING: "backing" } },
    { name: "backing", modules: true, compatibilityDate: "2026-07-01", script: `
      const files = new Map();
      export default { async fetch(request) {
        const url = new URL(request.url), key = url.pathname, position = Number(url.searchParams.get('position'));
        if (key === '/') return Response.json([...files.keys()].sort());
        if (request.method === 'DELETE') { files.delete(key); return new Response(); }
        if (request.method === 'PUT') {
          const chunk = new Uint8Array(await request.arrayBuffer()), file = files.get(key) ?? { size: 0, pages: new Map() };
          for (let offset = 0; offset < chunk.length;) {
            const index = Math.floor((position + offset) / 16384), within = (position + offset) % 16384, count = Math.min(chunk.length - offset, 16384 - within);
            let page = file.pages.get(index); if (!page) { page = new Uint8Array(16384); file.pages.set(index, page); }
            page.set(chunk.subarray(offset, offset + count), within); offset += count;
          }
          file.size = Math.max(file.size, position + chunk.length); files.set(key, file); return new Response();
        }
        const file = files.get(key), length = url.searchParams.has('length') ? Number(url.searchParams.get('length')) : file.size - position;
        const bytes = new Uint8Array(Math.max(0, Math.min(length, file.size - position)));
        for (let offset = 0; offset < bytes.length;) {
          const index = Math.floor((position + offset) / 16384), within = (position + offset) % 16384, count = Math.min(bytes.length - offset, 16384 - within), page = file.pages.get(index);
          if (page) bytes.set(page.subarray(within, within + count), offset); offset += count;
        }
        return new Response(bytes);
      } };` }
] });
        try {
            const backing = await runtime.getWorker("backing");
            await backing.fetch("https://backing/input", { method: "PUT", body: bytes });
            const response = await runtime.dispatchFetch("https://image/", { method: "POST", body: JSON.stringify({ size: bytes.length, stdout, operand, tool, args }) });
            if (response.status !== 200)
                throw new Error(await response.text());
            const result = await response.json() as {
                metadata: unknown;
                opened: number;
                closed: number;
                removed: number;
                files: number;
                reads: number;
                maxAllocation: number;
                fontHeapViews: number;
                nodeGlobals: boolean;
            };
            expect(result.metadata).toEqual(expected);
            expect(result.opened).toBeGreaterThan(generated || tool === "convert-malformed" ? 0 : 1);
            expect(result.closed).toBe(result.opened);
            expect(result.removed).toBe(result.opened - (generated ? 0 : (tool === "compare" || tool === "composite" || tool === "montage") ? 2 : 1));
            expect(result.files).toBe(tool === "convert-write" ? 3 : stdout || tool === "convert-malformed" ? 1 : 2);
            expect(result.reads).toBeGreaterThan(8);
            expect(result.maxAllocation).toBeLessThanOrEqual(65536);
            expect(result.fontHeapViews).toBeLessThanOrEqual(format === "label" ? 8 : 0);
            expect(result.nodeGlobals).toBe(false);
            expect(await (await backing.fetch("https://backing/")).json()).toEqual(tool === "convert-write" ? ["/input", "/middle", "/result"] : tool === "convert-malformed" ? ["/input"] : ["/input", "/result"]);
            if (tool === "convert-malformed") return;
            if (tool === "convert-write") {
                const middle = new Uint8Array(await (await backing.fetch("https://backing/middle")).arrayBuffer());
                expect(middle.length).toBeGreaterThan(1048576);
                // Keep exact deep equality without attaching large rasters to assertion errors.
                strictEqual(isDeepStrictEqual(decodeImage(middle), decodeImage(expectedFiles.get("/middle.bmp")!)), true, "intermediate image differs");
            }
            const actual = new Uint8Array(await (await backing.fetch("https://backing/result")).arrayBuffer()), expectedBytes = expectedFiles.get(tool === "mogrify" ? "/input.png" : "/out.bmp")!;
            if (tool === "convert-text") { expect(actual.length).toBeGreaterThan(65536); strictEqual(isDeepStrictEqual(actual, expectedBytes), true, "text output bytes differ"); }
            else {
                const {data: actualPixels, data16: actualSamples, ...actualMetadata} = decodeImage(actual);
                const {data: expectedPixels, data16: expectedSamples, ...expectedMetadata} = decodeImage(expectedBytes);
                expect(actualMetadata).toEqual(expectedMetadata);
                strictEqual(isDeepStrictEqual(actualPixels, expectedPixels), true, "output pixels differ");
                strictEqual(isDeepStrictEqual(actualSamples, expectedSamples), true, "output samples differ");
            }
            if (tool === "convert-animation") strictEqual(isDeepStrictEqual(decodeImage(actual, { page: 1 }), decodeImage(expectedBytes, { page: 1 })), true, "animation frame differs");
        }
        finally {
            await runtime.dispose();
        }
    });
});
