import { deepStrictEqual } from "node:assert";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import {workerdBundle} from "../../../scripts/workerd-bundle.fixture.js";
import { legacyHeifFixture } from "@poe-code/image-ast/legacy-heif-fixture";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import sharp from "@poe-code/image-ast";
it.each([["png", "png"], ["heif", "png"], ["png", "pdf"]] as const)("mutates and inspects %s to %s using external Worker storage and bounded allocations", async (format, outputFormat) => {
    const pixelBytes = format === "png" && outputFormat === "png" ? defaultStorageCacheBytes : 1024 * 1024;
    const options = { create: { width: 8192, height: Math.ceil(pixelBytes/(8192*4))+1, channels: 4 as const, background: "red" } };
    const input = format === "heif" ? legacyHeifFixture(decodeImage(undefined, options), { format }) : await sharp(options).toFormat(format).toBuffer();
    const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../../../", import.meta.url)), sourcefile: "sips-worker.ts", contents: `
 import {runSipsCli,runIdentifyCli} from 'safe-bash-command-sips';
 import {FsError} from '@poe-code/safe-fs/contracts';
 export default {async fetch(request,env){
  const {size}=await request.json();let handles=0,closed=0,sourceClosed=0,writes=0,maxAllocation=0;
  const root={},input={},revision={};const stat=ino=>ino===root?{type:'directory',size:0n,anonymousFiles:true,atomicPublication:true}:ino===input?{type:'file',size:BigInt(size),revision}:{type:'file',size:ino.size??0n,revision};
  const fs={root,async lookup(parent,name){if(parent===root&&new TextDecoder().decode(name)==='in')return {ino:input,attr:stat(input)};throw new FsError('ENOENT');},async forget(){},async access(){},async getattr(ino){return stat(ino);},async open(ino){if(ino!==input)throw Error('unexpected open');return {};},
   async createAnonymous(){const ino={id:++handles,size:0n};return {ino,fh:{},attr:stat(ino),creation:'created'};},
   async read(ino,fh,position,length){if(length>16384)throw Error('large read');const result=await env.IO.fetch('https://io/'+(ino===input?'input':'scratch/'+ino.id)+'?position='+position+'&length='+length);return new Uint8Array(await result.arrayBuffer());},
   async write(ino,fh,position,bytes){if(bytes.length>16384)throw Error('large scratch write');writes++;await env.IO.fetch('https://io/scratch/'+ino.id+'?position='+position,{method:'PUT',body:bytes});ino.size=position+BigInt(bytes.length)>ino.size?position+BigInt(bytes.length):ino.size;return bytes.length;},
   async release(ino){if(ino===input)sourceClosed++;else{closed++;await env.IO.fetch('https://io/scratch/'+ino.id,{method:'DELETE'});}},
   async publish(parent,name,source,options){if(parent!==root||new TextDecoder().decode(name)!=='out'||options.expected!==null)throw Error('publication receipt');let size=0n;for await(const bytes of source){if(bytes.length>16384)throw Error('large output');await env.IO.fetch('https://io/output',{method:'POST',body:bytes});size+=BigInt(bytes.length);}const ino={size};return {ino,attr:stat(ino)};}};
  const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.byteLength??value?.length??0;maxAllocation=Math.max(maxAllocation,length);if(length>65536)throw new Error('large allocation');return Reflect.construct(target,args);}});
  try{const inspection=await runIdentifyCli(['-verbose','in'],{filesystem:fs,cwd:'/'});if(inspection.exitCode!==0)throw new Error(inspection.stderr);const result=await runSipsCli(['-f','horizontal','-s','format','${outputFormat}','in','-o','out'],{filesystem:fs,cwd:'/'});return Response.json({result,handles,closed,sourceClosed,writes,maxAllocation,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});}
  finally{globalThis.Uint8Array=Native;}
 }};` }, bundle: true, write: false, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", metafile: true, logLevel: "silent" });
    expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm")))).toEqual([]);
    const scratch = new Map<string, Uint8Array>(), output: Uint8Array[] = [];
    const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, "export default api.default;"), serviceBindings: { IO: async (request: Request) => {
                const url = new URL(request.url), position = Number(url.searchParams.get("position")), length = Number(url.searchParams.get("length")), key = url.pathname + ":" + position;
                if (url.pathname === "/input")
                    return new Response(input.slice(position, position + length));
                if (url.pathname === "/output") {
                    output.push(new Uint8Array(await request.arrayBuffer()));
                    return new Response();
                }
                if (request.method === "DELETE") {
                    for (const key of scratch.keys()) if(key.startsWith(url.pathname+":")) scratch.delete(key);
                    return new Response();
                }
                if (request.method === "PUT") {
                    scratch.set(key, new Uint8Array(await request.arrayBuffer()));
                    return new Response();
                }
                // Sparse anonymous files return zeros for unwritten pages.
                return new Response(scratch.get(key)?.slice(0, length) ?? new Uint8Array(length));
            } } });
    try {
        const response = await runtime.dispatchFetch("https://worker/", { method: "POST", body: JSON.stringify({ size: input.length }) });
        if(response.status!==200)throw new Error(await response.text());
        const result = await response.json() as {
            result: {
                exitCode: number;
                stderr: string;
            };
            handles: number;
            closed: number;
            sourceClosed: number;
            writes: number;
            maxAllocation: number;
            nodeGlobals: boolean;
        };
        expect(scratch.size).toBe(0);
        if (format === "heif") {
            expect(result.result.exitCode).toBe(1);
            expect(result.result.stderr).toContain("no HEVC/AV1 encode delegate");
            expect(result.closed).toBe(result.handles);
            expect(output).toEqual([]);
            return;
        }
        expect(result.result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(result.handles).toBeGreaterThan(0);
        expect(result.closed).toBe(result.handles);
        expect(result.sourceClosed).toBe(2);
        expect(result.writes).toBeGreaterThan(0);
        expect(result.maxAllocation).toBeLessThanOrEqual(65536);
        expect(result.nodeGlobals).toBe(false);
        const bytes = new Uint8Array(output.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of output) {
            bytes.set(chunk, offset);
            offset += chunk.length;
        }
        expect(await sharp(bytes).metadata()).toMatchObject({ width: options.create.width, height: options.create.height });
        deepStrictEqual(await sharp(bytes).raw().toBuffer(), await sharp(input).flop().raw().toBuffer());
    }
    finally {
        await runtime.dispose();
    }
}, 15000);
