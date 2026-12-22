import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

it("automatically probes a large WAV with the strict audio schema in a Node-free Worker", async () => {
  const bundle = await build({
    stdin: { resolveDir: process.cwd() + "/packages/safe-bash-command-ffprobe", contents: `export {probeWavSource} from '@poe-code/audio-ast'; export {createFfprobeCommand} from './src/index.ts'; export {createCommandArguments} from 'safe-bash-contracts/command'; export {createMemoryFuseFileSystem, writeFuseFile} from '@poe-code/safe-fs/core';` },
    bundle: true, platform: "browser", conditions: ["workerd"], format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture", write: false, metafile: true
  });
  for (const output of Object.values(bundle.metafile!.outputs)) expect(output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm"))).toEqual([]);
  expect(Object.keys(bundle.metafile!.inputs).some(path => path.startsWith("node:"))).toBe(false);
  const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false, ...workerdBundle(bundle, `
    export default {async fetch(){
      const size=512*1024*1024+44, bytes=new Uint8Array(44), view=new DataView(bytes.buffer);
      for(const [offset,text] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']])bytes.set(new TextEncoder().encode(text),offset);
      view.setUint32(4,size-8,true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,2,true);
      view.setUint32(24,8000,true);view.setUint32(28,32000,true);view.setUint16(32,4,true);view.setUint16(34,16,true);view.setUint32(40,size-44,true);
      let reads=0, largest=0;
      const result=await api.probeWavSource({size,async read(offset,length){
        reads++;largest=Math.max(largest,length);
        if(offset+length>44)throw new Error('Payload read');
        return bytes.slice(offset,offset+length);
      }});
      const base=api.createMemoryFuseFileSystem(); await api.writeFuseFile(base,'/input.wav',bytes);
      let closes=0, commandReads=0, output='', diagnostic='';
      const fs=new Proxy(base,{get(target,key){
        if(key==='lookup')return async(...args)=>{const entry=await target.lookup(...args);return {...entry,attr:{...entry.attr,size:BigInt(size)}};};
        if(key==='getattr')return async(...args)=>{const stat=await target.getattr(...args);return stat.type==='file'?{...stat,size:BigInt(size)}:stat;};
        if(key==='read')return async(_ino,_fh,position,length)=>{const offset=Number(position);commandReads++;if(length>16||offset+length>44)throw new Error('Payload read');return bytes.slice(offset,offset+length);};
        if(key==='release')return async(...args)=>{await target.release(...args);closes++;};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const command=await api.createFfprobeCommand().execute({command:'ffprobe',...api.createCommandArguments(['-of','json','-show_streams','-show_format','/input.wav']),
        cwd:'/',env:{},fs,signal:new AbortController().signal,stdin:{async *[Symbol.asyncIterator](){}},
        stdout:{async write(chunk){output+=new TextDecoder().decode(chunk);}},stderr:{async write(chunk){diagnostic+=new TextDecoder().decode(chunk);}}});
      return Response.json({result,reads,largest,commandReads,closes,code:command.exitCode,output,diagnostic,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
    }};`)
  });
  try {
    const response = await runtime.dispatchFetch("http://worker/");
    expect(response.status).toBe(200);
    const actual = await response.json() as { result: { streams: { duration: number; samples: number }[] }; reads: number; largest: number; nodeFree: boolean; commandReads: number; closes: number; code: number; output: string; diagnostic: string };
    expect(actual.nodeFree).toBe(true); expect(actual.reads).toBe(4); expect(actual.largest).toBe(16);
    expect(actual.code, actual.diagnostic).toBe(0); expect(actual.commandReads).toBe(9); expect(actual.closes).toBe(1);
    expect(JSON.parse(actual.output)).toEqual({ streams: [{ index: 0, codec_name: "pcm_s16le", codec_long_name: "PCM signed 16-bit little-endian", codec_type: "audio", codec_tag_string: "[1][0][0][0]", codec_tag: "0x0001", sample_fmt: "s16", sample_rate: "8000", channels: 2, bits_per_sample: 16, initial_padding: 0, r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: "1/8000", duration_ts: 134217728, duration: "16777.216000", bit_rate: "256000", disposition: { default: 0, dub: 0, original: 0, comment: 0, lyrics: 0, karaoke: 0, forced: 0, hearing_impaired: 0, visual_impaired: 0, clean_effects: 0, attached_pic: 0, timed_thumbnails: 0, non_diegetic: 0, captions: 0, descriptions: 0, metadata: 0, dependent: 0, still_image: 0, multilayer: 0 } }], format: { filename: "/input.wav", nb_streams: 1, nb_programs: 0, nb_stream_groups: 0, format_name: "wav", format_long_name: "WAV / WAVE (Waveform Audio)", duration: "16777.216000", size: String(512 * 1024 * 1024 + 44), bit_rate: "256000", probe_score: 99 } });
    expect(actual.result.streams[0]).toMatchObject({ duration: 16777.216, samples: 134217728 });
  } finally { await runtime.dispose(); }
});
