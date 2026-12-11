import { smallProbeStorage } from "../packages/safe-bash-command-ffprobe/scripts/storage-fixture.js";
import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";

const payload = 1024 * 1024;
function head() {
  const bytes = new Uint8Array(44), view = new DataView(bytes.buffer);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const) bytes.set(new TextEncoder().encode(text), offset);
  view.setUint32(4, payload + 36, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, payload, true); return bytes;
}
function fingerprint(bytes: Uint8Array) { let hash = 2166136261; for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619) >>> 0; return [bytes.length, hash]; }
// Independently constructed PCM16 records: ffprobe 9.0.1 and
// n9.0.2-57-gd838f9f9ae agree on 512-sample packets and interleaving.
// Keep the existing pkt_duration aliases in their public field order.
const records = Array.from({ length: payload / 1024 }, (_, index) => {
  const pts = index * 512, time = (pts / 8000).toFixed(6), pos = String(44 + index * 1024);
  return [
    { type: "packet", codec_type: "audio", stream_index: 0, pts, pts_time: time,
      dts: pts, dts_time: time, duration: 512, duration_time: "0.064000", size: "1024", pos, flags: "K__" },
    { type: "frame", media_type: "audio", stream_index: 0, key_frame: 1, pts, pts_time: time,
      pkt_dts: pts, pkt_dts_time: time, best_effort_timestamp: pts, best_effort_timestamp_time: time,
      pkt_duration: 512, pkt_duration_time: "0.064000", duration: 512, duration_time: "0.064000",
      pkt_size: "1024", pkt_pos: pos, sample_fmt: "s16", nb_samples: 512, channels: 1 }
  ];
}).flat();
const golden = Object.fromEntries(["success", "compact"].map(mode => [mode, fingerprint(new TextEncoder().encode(mode === "compact"
  ? '{\n    "packets_and_frames": [\n' + records.map(row => '        { ' + Object.entries(row).filter(([, value]) => value !== undefined).map(([key, value]) => JSON.stringify(key) + ': ' + JSON.stringify(value)).join(', ') + ' }').join(',\n') + '\n    ]\n}\n'
  : JSON.stringify({ packets_and_frames: records }, null, 4) + "\n"))]));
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
      const [route,mode]=new URL(request.url).pathname.slice(1).split('/'),header=new Uint8Array(${JSON.stringify([...head()])}),namespace=api.createMemoryFuseFileSystem();
      await api.mkdirFusePath(namespace,'/spill');await api.writeFuseFile(namespace,'/input.wav',header);
      const backing=api.createR2PagedFixture(namespace,env.PAGES),controller=new AbortController();
      let inputClosed=0,total=0,hash=2166136261,largestWrite=0,largestAllocation=0,diagnostic='',thrown;
      async function* source(){const chunk=new Uint8Array(16384);try{yield header;for(let offset=0;offset<${payload};offset+=chunk.length)yield chunk;}finally{inputClosed++;}}
      const inputs=new Map(),scratch=new Set();
      const fs=new Proxy(backing.fs,{get(target,key){
        // These injected streams own open/read; do not inherit the memory provider's atomic readers.
        if(key==='openReadRange'||key==='openSnapshot')return undefined;
        if(key==='getattr')return async(ino,...args)=>{const stat=await target.getattr(ino,...args);return stat.type==='file'&&stat.nlink>0n?{...stat,size:BigInt(${payload + 44})}:stat;};
        if(key==='open')return async(ino,...args)=>{const fh=await target.open(ino,...args);inputs.set(fh,{iterator:route==='file'?source():undefined,pending:new Uint8Array()});return fh;};
        if(key==='fileInfo')return async(ino,fh,...args)=>{const info=await target.fileInfo(ino,fh,...args);return inputs.has(fh)&&(route==='file')?{...info,seekable:false}:info;};
        if(key==='createAnonymous')return async(...args)=>{const receipt=await target.createAnonymous(...args);scratch.add(receipt.fh);return receipt;};
        if(key==='read')return async(ino,fh,offset,length,...args)=>{
          const input=inputs.get(fh);
          if(input){
            if(!input.iterator){if(offset+BigInt(length)>44n)throw new Error('Payload read');return header.slice(Number(offset),Number(offset)+length);}
            if(!input.pending.length){const next=await input.iterator.next();if(next.done)return new Uint8Array();input.pending=next.value;}
            const bytes=input.pending.subarray(0,length);input.pending=input.pending.subarray(bytes.length);return bytes;
          }
          if(scratch.has(fh)&&mode==='backing-read')throw new Error('backing read failed');return target.read(ino,fh,offset,length,...args);
        };
        if(key==='write')return async(ino,fh,...args)=>{if(scratch.has(fh)&&mode==='backing-write')throw new Error('backing write failed');if(scratch.has(fh)&&mode==='cancel')controller.abort(new Error('cancelled records'));return target.write(ino,fh,...args);};
        if(key==='release')return async(ino,fh,...args)=>{
          const input=inputs.get(fh);inputs.delete(fh);
          try{if(input){await input.iterator?.return();if(!input.iterator)inputClosed++;}}finally{await target.release(ino,fh,...args);}
          if(scratch.delete(fh)&&mode==='close')throw new Error('backing close failed');
        };
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=globalThis.Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=Reflect.construct(target,args);largestAllocation=Math.max(largestAllocation,value.length);if(value.length>65536)throw new Error('Unbounded allocation');return value;}});
      let result;
      try{result=await api.createFfprobeCommand({limits:{maxOutputBytes:mode==='limit'?100000:4000000}}).execute({command:'ffprobe',...api.createCommandArguments([...(route==='explicit'?['-f','wav']:[]),'-of',mode==='compact'?'json=c=1':'json','-show_packets','-show_frames',route==='stdin'?'-':'/input.wav']),cwd:'/spill',env:{},fs,signal:controller.signal,stdin:route==='stdin'?source():{async *[Symbol.asyncIterator](){}},
        stdout:{async write(chunk){if(inputClosed!==1)throw new Error('Input still open');largestWrite=Math.max(largestWrite,chunk.length);if(mode==='sink')throw Object.assign(new Error('pipe failed'),{code:'EPIPE'});total+=chunk.length;for(const byte of chunk)hash=Math.imul(hash^byte,16777619)>>>0;}},
        stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}
      });}catch(error){thrown={message:error.message,code:error.code};}finally{globalThis.Uint8Array=Native;}
      return Response.json({code:result?.exitCode,thrown,total,hash,largestWrite,largestAllocation,inputClosed,diagnostic,events:backing.events,remaining:(await env.PAGES.list()).objects.length,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
    }};`)
  });
});
afterAll(async () => { await runtime?.dispose(); });
for (const route of ["explicit", "automatic", "stdin", "file"]) for (const mode of ["success", "compact", "limit", "cancel", "sink", "backing-write", "backing-read", "close"]) {
  it(`streams WAV packet/frame output through external Worker backing from ${route}: ${mode}`, async () => {
    const response = await runtime.dispatchFetch(`http://worker/${route}/${mode}`); expect(response.status).toBe(200);
    const result = await response.json() as { code?: number; thrown?: { message: string; code?: string }; total: number; hash: number; largestWrite: number; largestAllocation: number; inputClosed: number; diagnostic: string; events: { opened: number; closed: number; largestTransfer: number }; remaining: number; nodeFree: boolean };
    expect(result.nodeFree).toBe(true); expect(result.inputClosed).toBe(1); expect(result.events.opened).toBe(1); expect(result.events.closed).toBe(1); expect(result.remaining).toBe(0);
    expect(result.largestWrite).toBeLessThanOrEqual(16384); expect(result.events.largestTransfer).toBeLessThanOrEqual(16384); expect(result.largestAllocation).toBeLessThanOrEqual(65536);
    if (mode === "success" || mode === "compact") { expect(result.code, result.diagnostic).toBe(0); expect([result.total, result.hash]).toEqual(golden[mode]); }
    else if (mode === "close") { expect(result.code).toBe(1); expect(result.diagnostic).toContain("backing close failed"); expect([result.total, result.hash]).toEqual(golden.success); }
    else {
      expect(result.total).toBe(0);
      if (mode === "cancel") expect(result.thrown?.message).toBe("cancelled records");
      else if (mode === "sink") expect(result.thrown?.code).toBe("EPIPE");
      else { expect(result.code).toBe(1); expect(result.diagnostic).toContain(mode === "limit" ? "maxOutputBytes" : mode === "backing-read" ? "backing read failed" : "backing write failed"); }
    }
  });
}
