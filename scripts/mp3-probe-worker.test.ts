import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import { mp3Ast } from "@poe-code/mp4-ast";

// MPEG-1 Layer III, 128 kbps, 44.1 kHz: 417 bytes per unpadded frame.
// Native ffprobe -count_frames -count_packets reports 5030 for these bytes.
const frameCount = 5030;
const size = frameCount * 417;
function mp3Bytes(offset: number, length: number) {
  const bytes = new Uint8Array(length);
  const header = [255, 251, 144, 0];
  for (let index = 0; index < length; index++) bytes[index] = header[(offset + index) % 417] ?? 0;
  return bytes;
}
const bytes = mp3Bytes(0, size);
function golden(filename: string) {
  const probe = mp3Ast().probe(bytes, { filename });
  const result = { streams: probe.streams.map(stream => ({ ...stream, nb_read_frames: String(frameCount), nb_read_packets: String(frameCount) })), format: { ...probe.format } };
  // FFprobe JSON omits the empty format tags for this untagged fixture.
  delete result.format.tags;
  if (filename === "-") {
    for (const stream of result.streams) {
      delete stream.duration;
      delete stream.duration_ts;
    }
    delete result.format.duration;
    delete result.format.size;
  }
  return result;
}
let runtime: Miniflare;
beforeAll(async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    export {createFfprobeCommand} from 'safe-bash-command-ffprobe';
    export {createCommandArguments} from 'safe-bash-contracts/command';
    export {createMemoryFuseFileSystem, writeFuseFile} from '@poe-code/safe-fs/core';
  ` }, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", write: false, metafile: true, logLevel: "silent" });
  for (const output of Object.values(bundle.metafile!.outputs)) expect(output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm"))).toEqual([]);
  expect(Object.keys(bundle.metafile!.inputs).some(path => path.startsWith("node:"))).toBe(false);
  runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, `
    export default {async fetch(request){
      const [selection,route,mode]=new URL(request.url).pathname.slice(1).split('/'),base=api.createMemoryFuseFileSystem(),controller=new AbortController();
      const mp3Bytes=${mp3Bytes.toString()},header=mp3Bytes(0,12);await api.writeFuseFile(base,'/input.mp3',header);
      let closed=0,read=0,output='',diagnostic='',thrown,largestAllocation=0,admitted=0;
      async function* source(){try{yield header;
        for(let offset=12;offset<${size};offset+=16384){read++;if(mode==='source'&&read===10)throw new Error('reader failed');if(mode==='cancel'&&read===10)controller.abort(new Error('cancelled input'));yield mp3Bytes(offset,Math.min(16384,${size}-offset));}
      }finally{closed++;}}
      let input;
      const fs=new Proxy(base,{get(target,key){
        if(route==='stream'&&(key==='openReadRange'||key==='openSnapshot'))return undefined;
        if(key==='lookup')return async(...args)=>{const entry=await target.lookup(...args);return {...entry,attr:{...entry.attr,size:BigInt(${size})}};};
        if(key==='getattr')return async(...args)=>{const stat=await target.getattr(...args);return stat.type==='file'?{...stat,size:BigInt(${size})}:stat;};
        if(key==='open')return async(...args)=>{const fh=await target.open(...args);if(route==='stream')input=source();return fh;};
        if(key==='fileInfo')return async(...args)=>({...await target.fileInfo(...args),seekable:route==='retained'});
        if(key==='read')return async(_ino,_fh,position,length)=>{
          if(route==='stream'){const next=await input.next();return next.done?new Uint8Array():next.value;}
          const offset=Number(position);read++;if(offset<0||offset+length>${size})throw new Error('Out-of-bounds read');if(mode==='source')throw new Error('reader failed');if(mode==='cancel')controller.abort(new Error('cancelled input'));return mp3Bytes(offset,length);
        };
        if(key==='release')return async(...args)=>{try{if(input)await input.return();else closed++;}finally{await target.release(...args);}};
        if(['create','createAnonymous','write'].includes(key))return()=>{throw new Error('Unexpected backing');};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=globalThis.Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=Reflect.construct(target,args);largestAllocation=Math.max(largestAllocation,value.length);if(value.length>65536)throw new Error('Unbounded allocation');return value;}});
      let result;try{result=await api.createFfprobeCommand({limits:{maxInputBytes:mode==='limit'?100000:${size},maxOutputBytes:mode==='output-limit'?30:1000000}}).execute({command:'ffprobe',...api.createCommandArguments([...(selection==='explicit'?['-f','mp3']:[]),'-of','json','-count_packets','-count_frames','-show_streams','-show_format',route==='stdin'?'-':'/input.mp3']),cwd:'/',env:{},fs,signal:controller.signal,inputBudget:{maxBytes:${size},check(total){admitted=total;}},stdin:route==='stdin'?source():{async *[Symbol.asyncIterator](){}},
        stdout:{async write(chunk){if(closed!==1)throw new Error('Input open');if(mode==='sink')throw Object.assign(new Error('pipe failed'),{code:'EPIPE'});output+=new TextDecoder().decode(chunk);}},stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}
      });}catch(error){thrown={message:error.message,code:error.code};}finally{globalThis.Uint8Array=Native;}
      return Response.json({code:result?.exitCode,thrown,output,diagnostic,read,closed,admitted,largestAllocation,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
    }};`)
  });
});
afterAll(async () => { await runtime?.dispose(); });
for (const selection of ["explicit", "automatic"]) for (const route of ["retained", "stream", "stdin"]) for (const mode of ["success", "limit", "output-limit", "cancel", "source", "sink"]) {
  it(`probes ${selection} MP3 in a Node-free Worker via ${route}: ${mode}`, async () => {
    const response = await runtime.dispatchFetch(`http://worker/${selection}/${route}/${mode}`); expect(response.status).toBe(200);
    const r = await response.json() as { code?: number; thrown?: { message: string; code?: string }; output: string; diagnostic: string; read: number; closed: number; admitted: number; largestAllocation: number; nodeFree: boolean };
    expect(r.nodeFree).toBe(true); expect(r.closed).toBe(1); expect(r.largestAllocation).toBeLessThanOrEqual(65536);
    if (mode === "success") { expect(r.code, r.diagnostic).toBe(0); expect(JSON.parse(r.output)).toEqual(golden(route === "stdin" ? "-" : "/input.mp3")); expect(r.admitted).toBe(size); if (route === "retained") expect(r.read).toBeGreaterThan(1); }
    else {
      expect(r.output).toBe("");
      if (mode === "cancel") expect(r.thrown?.message).toBe("cancelled input");
      else if (mode === "sink") expect(r.thrown?.code).toBe("EPIPE");
      else { expect(r.code).toBe(1); expect(r.diagnostic).toContain(mode === "limit" ? "maxInputBytes" : mode === "output-limit" ? "maxOutputBytes" : "reader failed"); }
    }
  });
}
