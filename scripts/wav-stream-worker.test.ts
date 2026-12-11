import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";

let runtime: Miniflare;
beforeAll(async () => {
  const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
    export {createFfprobeCommand} from 'safe-bash-command-ffprobe';
    export {createCommandArguments} from 'safe-bash-contracts/command';
    export {createMemoryFuseFileSystem, writeFuseFile} from '@poe-code/safe-fs/core';
  ` }, bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", write: false, metafile: true });
  for (const output of Object.values(bundle.metafile!.outputs)) expect(output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm"))).toEqual([]);
  expect(Object.keys(bundle.metafile!.inputs).some(path => path.startsWith("node:"))).toBe(false);
  runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, `
    export default {async fetch(request){
      const params=new URL(request.url).searchParams, route=params.get('route'), mode=params.get('mode');
      const payload=32*1024*1024, head=new Uint8Array(44), zero=new Uint8Array(16384), view=new DataView(head.buffer);
      for(const [offset,text] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])head.set(new TextEncoder().encode(text),offset);
      view.setUint32(4,payload+36,true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);
      view.setUint32(24,8000,true);view.setUint32(28,32000,true);view.setUint16(32,4,true);view.setUint16(34,16,true);view.setUint32(40,payload,true);
      if(mode==='read-failure')head.fill(0,0,4);
      const base=api.createMemoryFuseFileSystem(), controller=new AbortController();
      let closed=false, reads=0, output='', diagnostic='', admitted=0;
      async function* source(){try{
        reads++;yield head;
        if(mode==='read-failure')throw new Error('late read failure');
        for(let offset=0;offset<payload;offset+=zero.length){
          if(mode==='cancel')controller.abort(new Error('cancelled stream'));
          reads++;yield zero;
        }
      }finally{closed=true;}}
      await api.writeFuseFile(base,'/input.wav',head);
      let input;
      const fs=new Proxy(base,{get(target,key){
        // These injected streams own open/read; do not inherit the memory provider's atomic readers.
        if(key==='openReadRange'||key==='openSnapshot')return undefined;
        if(key==='lookup')return async(...args)=>{const entry=await target.lookup(...args);return {...entry,attr:{...entry.attr,size:BigInt(payload+44)}};};
        if(key==='getattr')return async(...args)=>{const stat=await target.getattr(...args);return stat.type==='file'?{...stat,size:BigInt(payload+44)}:stat;};
        if(key==='open')return async(...args)=>{const fh=await target.open(...args);input=source();return fh;};
        if(key==='fileInfo')return async(...args)=>({...await target.fileInfo(...args),seekable:false});
        if(key==='read')return async()=>{const next=await input.next();return next.done?new Uint8Array():next.value;};
        if(key==='release')return async(...args)=>{try{await input.return();}finally{await target.release(...args);}};
        if(['create','createAnonymous','write'].includes(key))return()=>{throw new Error('Spill access forbidden');};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Original=globalThis.Uint8Array;
      globalThis.Uint8Array=new Proxy(Original,{construct(target,args){
        if(typeof args[0]==='number'&&args[0]>65536)throw new Error('Whole-payload allocation forbidden');
        return Reflect.construct(target,args);
      }});
      let result, thrown;
      try{result=await api.createFfprobeCommand({limits:{maxInputBytes:mode==='limit'?1024:payload+44}}).execute({
        command:'ffprobe',...api.createCommandArguments(['-f','wav','-of','json','-show_entries','stream=duration,nb_frames',route==='stdin'?'-':'/input.wav']),
        cwd:'/',env:{},fs,signal:controller.signal,inputBudget:{maxBytes:payload+44,check(value){admitted=value;}},
        stdin:route==='stdin'?source():{async *[Symbol.asyncIterator](){throw new Error('Unexpected stdin');}},
        stdout:{async write(chunk){if(!closed)throw new Error('Input not closed');if(mode==='sink')throw Object.assign(new Error('sink failed'),{code:'EPIPE'});output+=new TextDecoder().decode(chunk);}},
        stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}
      });}catch(error){thrown={message:error.message,code:error.code};}finally{globalThis.Uint8Array=Original;}
      return Response.json({code:result?.exitCode,thrown,closed,reads,output,diagnostic,admitted,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
    }};`)
  });
});
afterAll(async () => { await runtime?.dispose(); });

for (const route of ["stdin", "file"]) for (const mode of ["success", "limit", "read-failure", "cancel", "sink"]) {
  it(`streams WAV ${route} metadata in a Node-free Worker: ${mode}`, async () => {
    const response = await runtime.dispatchFetch(`http://worker/?route=${route}&mode=${mode}`);
    expect(response.status).toBe(200);
    const result = await response.json() as { code?: number; thrown?: { message: string; code?: string }; closed: boolean; reads: number; output: string; diagnostic: string; admitted: number; nodeFree: boolean };
    expect(result.nodeFree).toBe(true); expect(result.closed).toBe(true);
    if (mode === "success") {
      expect(result.code, result.diagnostic).toBe(0); expect(result.reads).toBe(2049); expect(result.admitted).toBe(32 * 1024 * 1024 + 44);
      // Native ffprobe 9.0.1 omits duration for non-seekable WAV stdin.
      expect(JSON.parse(result.output)).toEqual({ programs: [], stream_groups: [], streams: [route === "stdin" ? {} : { duration: "1048.576000" }] });
    } else {
      expect(result.output).toBe("");
      if (mode === "limit") { expect(result.code).toBe(1); expect(result.reads).toBe(2); }
      if (mode === "read-failure") { expect(result.code).toBe(1); expect(result.diagnostic).toContain("late read failure"); }
      if (mode === "cancel") { expect(result.thrown?.message).toBe("cancelled stream"); expect(result.reads).toBe(2); }
      if (mode === "sink") expect(result.thrown?.code).toBe("EPIPE");
    }
  });
}
