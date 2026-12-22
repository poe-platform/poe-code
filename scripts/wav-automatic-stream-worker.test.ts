import { smallProbeStorage } from "../packages/safe-bash-command-ffprobe/scripts/storage-fixture.js";
import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";

const payload = 512 * 1024, size = payload + 44, duration = (payload / 16000).toFixed(6);
const golden = (filename: string) => JSON.stringify({ streams: [{ index: 0, codec_name: "pcm_s16le", codec_long_name: "PCM signed 16-bit little-endian", codec_type: "audio", codec_tag_string: "[1][0][0][0]", codec_tag: "0x0001", sample_fmt: "s16", sample_rate: "8000", channels: 1, bits_per_sample: 16, initial_padding: 0, r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: "1/8000", ...(filename === "-" ? {} : { duration_ts: payload / 2, duration }), bit_rate: "128000", disposition: { default: 0, dub: 0, original: 0, comment: 0, lyrics: 0, karaoke: 0, forced: 0, hearing_impaired: 0, visual_impaired: 0, clean_effects: 0, attached_pic: 0, timed_thumbnails: 0, non_diegetic: 0, captions: 0, descriptions: 0, metadata: 0, dependent: 0, still_image: 0, multilayer: 0 } }], format: { filename, nb_streams: 1, nb_programs: 0, nb_stream_groups: 0, format_name: "wav", format_long_name: "WAV / WAVE (Waveform Audio)", ...(filename === "-" ? {} : { duration, size: String(size) }), bit_rate: filename === "-" ? "128000" : String(Math.floor(size * 8 / Number(duration))), probe_score: 99 } }, null, 4) + "\n";
let runtime: Miniflare;
beforeAll(async () => {
  const bundle = await build({plugins: [smallProbeStorage],  stdin: { resolveDir: process.cwd(), contents: `
    export {createFfprobeCommand} from 'safe-bash-command-ffprobe';
    export {createCommandArguments} from 'safe-bash-contracts/command';
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile} from '@poe-code/safe-fs/core';
    export {createR2PagedFixture} from './scripts/pandoc-r2-storage.fixture.mjs';
  ` }, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", write: false, metafile: true, logLevel: "silent" });
  for (const output of Object.values(bundle.metafile!.outputs)) expect(output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm"))).toEqual([]);
  expect(Object.keys(bundle.metafile!.inputs).some(path => path.startsWith("node:"))).toBe(false);
  runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, r2Buckets: ["PAGES"], ...workerdBundle(bundle, `
    export default {async fetch(request,env){
      const [route,mode]=new URL(request.url).pathname.slice(1).split('/'),namespace=api.createMemoryFuseFileSystem();
      await api.mkdirFusePath(namespace,'/spill');const backing=api.createR2PagedFixture(namespace,env.PAGES),controller=new AbortController();
      let sourceClosed=false,reads=0,output='',diagnostic='',thrown,largestAllocation=0;
      const header=new Uint8Array(44),view=new DataView(header.buffer);
      for(const [offset,text] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])header.set(new TextEncoder().encode(text),offset);
      view.setUint32(4,${payload + 36},true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
      view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);view.setUint32(40,${payload},true);
      async function* source(){const borrowed=new Uint8Array(16384);try{
        reads++;yield header;
        for(let offset=0;offset<${payload};offset+=borrowed.length){reads++;if(reads===10&&mode==='source')throw new Error('source failed');if(reads===10&&mode==='cancel')controller.abort(new Error('cancelled input'));borrowed.fill(reads);yield borrowed;}
      }finally{sourceClosed=true;}}
      await api.writeFuseFile(namespace,'/input.wav',header);
      const inputs=new Map(),scratch=new Set();
      const fs=new Proxy(backing.fs,{get(target,key){
        // These injected streams own open/read; do not inherit the memory provider's atomic readers.
        if(key==='openReadRange'||key==='openSnapshot')return undefined;
        if(key==='getattr')return async(ino,...args)=>{const stat=await target.getattr(ino,...args);return stat.type==='file'&&stat.nlink>0n?{...stat,size:BigInt(${size})}:stat;};
        if(key==='open')return async(ino,...args)=>{const fh=await target.open(ino,...args);inputs.set(fh,{iterator:true?source():undefined,pending:new Uint8Array()});return fh;};
        if(key==='fileInfo')return async(ino,fh,...args)=>{const info=await target.fileInfo(ino,fh,...args);return inputs.has(fh)&&(true)?{...info,seekable:false}:info;};
        if(key==='createAnonymous')return async(...args)=>{const receipt=await target.createAnonymous(...args);scratch.add(receipt.fh);return receipt;};
        if(key==='read')return async(ino,fh,offset,length,...args)=>{
          const input=inputs.get(fh);
          if(input){
            if(!input.iterator){throw new Error('Unexpected positioned source read');}
            if(!input.pending.length){const next=await input.iterator.next();if(next.done)return new Uint8Array();input.pending=next.value;}
            const bytes=input.pending.subarray(0,length);input.pending=input.pending.subarray(bytes.length);return bytes;
          }
          if(scratch.has(fh)&&mode==='backing-read')throw new Error('backing read failed');return target.read(ino,fh,offset,length,...args);
        };
        if(key==='write')return async(ino,fh,...args)=>{if(scratch.has(fh)&&mode==='backing-write')throw new Error('backing write failed');return target.write(ino,fh,...args);};
        if(key==='release')return async(ino,fh,...args)=>{
          const input=inputs.get(fh);inputs.delete(fh);
          try{if(input){await input.iterator?.return();sourceClosed=true;}}finally{await target.release(ino,fh,...args);}
          if(scratch.delete(fh)&&mode==='close')throw new Error('backing close failed');
        };
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=globalThis.Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=Reflect.construct(target,args);largestAllocation=Math.max(largestAllocation,value.length);if(value.length>65536)throw new Error('Unbounded allocation');return value;}});
      let result;try{result=await api.createFfprobeCommand({limits:{maxInputBytes:mode==='limit'?100000:${size}}}).execute({command:'ffprobe',...api.createCommandArguments(['-of','json','-show_streams','-show_format',route==='stdin'?'-':'/input.wav']),cwd:'/spill',env:{},fs,signal:controller.signal,stdin:route==='stdin'?source():{async *[Symbol.asyncIterator](){}},
        stdout:{async write(chunk){if(!sourceClosed||backing.events.opened!==backing.events.closed)throw new Error('Input still open');if(mode==='sink')throw Object.assign(new Error('pipe failed'),{code:'EPIPE'});output+=new TextDecoder().decode(chunk);}},
        stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}
      });}catch(error){thrown={message:error.message,code:error.code};}finally{globalThis.Uint8Array=Native;}
      return Response.json({code:result?.exitCode,thrown,output,diagnostic,reads,sourceClosed,largestAllocation,events:backing.events,remaining:(await env.PAGES.list()).objects.length,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
    }};`)
  });
});
afterAll(async () => { await runtime?.dispose(); });
for (const route of ["stdin", "file"]) for (const mode of ["success", "limit", "cancel", "source", "sink", "backing-write", "backing-read", "close"]) {
  it(`probes automatic WAV from ${route} through external backing: ${mode}`, async () => {
    const response = await runtime.dispatchFetch(`http://worker/${route}/${mode}`); expect(response.status).toBe(200);
    const result = await response.json() as { code?: number; thrown?: { message: string; code?: string }; output: string; diagnostic: string; reads: number; sourceClosed: boolean; largestAllocation: number; events: { opened: number; closed: number; largestTransfer: number }; remaining: number; nodeFree: boolean };
    expect(result.nodeFree).toBe(true); expect(result.sourceClosed).toBe(true); expect(result.events.opened, result.diagnostic || result.thrown?.message).toBe(1); expect(result.events.closed).toBe(1); expect(result.remaining).toBe(0);
    expect(result.events.largestTransfer).toBeLessThanOrEqual(16384); expect(result.largestAllocation).toBeLessThanOrEqual(65536);
    if (mode === "success") { expect(result.code, result.diagnostic).toBe(0); expect(result.output).toBe(golden(route === "stdin" ? "-" : "/input.wav")); expect(result.reads).toBe(33); }
    else {
      expect(result.output).toBe("");
      if (mode === "cancel") expect(result.thrown?.message).toBe("cancelled input");
      else if (mode === "sink") expect(result.thrown?.code).toBe("EPIPE");
      else { expect(result.code).toBe(1); expect(result.diagnostic).toContain(mode === "limit" ? "maxInputBytes" : mode === "source" ? "source failed" : mode === "close" ? "backing close failed" : mode === "backing-read" ? "backing read failed" : "backing write failed"); }
    }
  });
}
