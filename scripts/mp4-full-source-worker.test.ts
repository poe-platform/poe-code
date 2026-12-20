import { smallProbeStorage } from "../packages/safe-bash-command-ffprobe/scripts/storage-fixture.js";
import { workerdBundle } from "./workerd-bundle.fixture.js";
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll,beforeAll,expect,it } from 'vitest';

// Keep text above the 64 KiB allocation and 4096-character serialization guards.
const count=1000,handler='Handler é😀,"\n'.repeat(4096),title='Title é😀|"\n'.repeat(6000);
const encode=(text:string)=>new TextEncoder().encode(text);
function words(values:number[]){const bytes=new Uint8Array(values.length*4),view=new DataView(bytes.buffer);values.forEach((value,i)=>view.setUint32(i*4,value>>>0));return bytes;}
function join(parts:Uint8Array[]){const bytes=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}return bytes;}
function box(type:string,...parts:Uint8Array[]){const bytes=join([words([8+parts.reduce((n,p)=>n+p.length,0),0]),...parts]);for(let i=0;i<4;i++)bytes[4+i]=type.charCodeAt(i);return bytes;}
function fixture(fragmented:boolean){
  const table=fragmented?box('stsz',words([0,0,0])):join([box('stts',words([0,1,count,2])),box('stsc',words([0,1,1,count,1])),box('stsz',words([0,3,count])),box('stco',words([0,1,1000000])),box('stss',words([0,count/2,...Array.from({length:count/2},(_,i)=>i*2+1)]))]);
  const visual=new Uint8Array(78);new DataView(visual.buffer).setUint16(24,640);new DataView(visual.buffer).setUint16(26,360);
  const config=new Uint8Array(100004);config.set([0x81,0,0x40]);
  const stsd=box('stsd',words([0,1]),box('av01',visual,box('av1C',config)));
  const moov=box('moov',box('trak',box('tkhd',words([0,0,0,9,0,count*2])),box('mdia',box('mdhd',words([0,0,0,1000,count*2,0])),box('hdlr',words([0,0,0x76696465,0,0,0]),encode(handler),new Uint8Array([0]),encode('ignored')),box('minf',box('stbl',stsd,table)))),box('udta',box('meta',words([0]),box('ilst',box('©nam',box('data',words([1,0]),encode(title)))))));
  const fragment=fragmented?box('moof',box('traf',box('tfhd',words([0,9])),box('trun',words([0x00000f01,count,1000000,...Array.from({length:count},(_,i)=>[2,3,i%2?0x01010000:0x02000000,0]).flat()])))):new Uint8Array();
  const head=join([box('ftyp',words([0x69736f6d,512])),moov,fragment,words([1,0x6d646174,256,0])]);
  const name=fragmented?'trun':'stco',at=head.findIndex((_,i)=>[...name].every((c,j)=>head[i+j]===c.charCodeAt(0)));
  new DataView(head.buffer).setUint32(at+12,fragmented?head.length-(16+moov.length):head.length);
  // A large declared mdat is skipped for retained input and clipped for physical stdin.
  return {head,bytes:join([head,new Uint8Array(100000)])};
}
const fixtures={classic:fixture(false),fragmented:fixture(true)};
function expected(kind:'classic'|'fragmented',route:string,mixed:boolean,writer:string){
  const size=route==='stdin'?fixtures[kind].bytes.length:fixtures[kind].head.length-16+2**40;
  const packets=Array.from({length:count},(_,i)=>({stream_index:0,pts:i*2,size:'3'})),frames=Array.from({length:count},(_,i)=>({stream_index:0,pts:i*2,pkt_size:'3'}));
  if(writer.startsWith('json')) {
    const rows=packets.flatMap((packet,i)=>[{type:'packet',...packet},{type:'frame',...frames[i]!}]);
    const records=mixed?'    "packets_and_frames": [\n'+rows.map(row=>'        { '+Object.entries(row).map(([key,value])=>JSON.stringify(key)+': '+JSON.stringify(value)).join(', ')+' }').join(',\n')+'\n    ],\n':'';
    return '{\n    "programs": [\n\n    ],\n    "stream_groups": [\n\n    ],\n'+records+
      '    "streams": [\n        { "index": 0, "codec_name": "av1", "duration": "2.000000"'+(kind==='classic'?', "nb_frames": "'+count+'"':'')+', "nb_read_frames": "'+count+'", "nb_read_packets": "'+count+'",\n            "tags": { "handler_name": '+JSON.stringify(handler)+' },\n            "side_data_list": [\n                {  }\n            ] }\n    ],\n'+
      '    "format": { "nb_streams": 1, "duration": "2.000000", "size": "'+size+'", "bit_rate": "'+Math.floor(size*8/2)+'",\n        "tags": { "title": '+JSON.stringify(title)+' } }\n}\n';
  }
  const escape=(value:string,separator:string)=>{let out='';for(const c of value)out+=c==='\n'?'\\n':c==='\r'?'\\r':c==='\\'||c===separator?'\\'+c:c;return out;};
  const render=(name:string,fields:[string,string|number][])=>{
    if(writer==='csv')return name+','+fields.map(([,v])=>{const t=String(v);return [...t].some(c=>[',','"','\n','\r'].includes(c))?'"'+t.replaceAll('"','""')+'"':t;}).join(',')+'\n';
    if(writer==='compact')return name+'|'+fields.map(([k,v])=>k+'='+escape(String(v),'|')).join('|')+'\n';
    if(writer==='flat')return fields.map(([k,v])=>(name==='stream'?'streams.stream.0.':'format.')+k.replace('tag:','tags.')+'='+(typeof v==='number'?v:'"'+escape(v,'"')+'"')+'\n').join('');
    return '['+name.toUpperCase()+']\n'+fields.map(([k,v])=>k.replace('tag:','TAG:')+'='+v+'\n').join('')+'[/'+name.toUpperCase()+']\n';
  };
  return render('stream',[['index',0],['codec_name','av1'],['duration','2.000000'],['nb_frames',String(count)],['nb_read_frames',String(count)],['nb_read_packets',String(count)],['tag:handler_name',handler]])+render('format',[['nb_streams',1],['duration','2.000000'],['size',String(size)],['bit_rate',String(Math.floor(size*8/2))],['tag:title',title]]);
}
function outputHash(text:string){const bytes=new TextEncoder().encode(text);let hash=2166136261;for(const byte of bytes)hash=Math.imul(hash^byte,16777619)>>>0;return [bytes.length,hash];}
let runtime:Miniflare;
beforeAll(async()=>{
  const bundle=await build({plugins: [smallProbeStorage], stdin:{resolveDir:process.cwd(),contents:`export {createFfprobeCommand} from 'safe-bash-command-ffprobe';export {createCommandArguments} from 'safe-bash-contracts/command';export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile} from '@poe-code/safe-fs/core';export {createR2PagedFixture} from './scripts/pandoc-r2-storage.fixture.mjs';`},bundle:true,platform:'browser',conditions:['workerd'],format: "esm", loader: {".wasm": "copy"}, outdir: "out/workerd-fixture",write:false,metafile:true,logLevel:'silent'});
  for(const output of Object.values(bundle.metafile!.outputs))expect(output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm"))).toEqual([]);expect(Object.keys(bundle.metafile!.inputs).some(path=>path.startsWith('node:'))).toBe(false);
  runtime=new Miniflare({compatibilityDate:'2026-07-01',cf:false,r2Buckets:['PAGES'],...workerdBundle(bundle, `
    export default {async fetch(request,env){
      const [kind,route,mode,records,writer]=new URL(request.url).pathname.slice(1).split('/'),headSize=kind==='classic'?${fixtures.classic.head.length}:${fixtures.fragmented.head.length},physical=headSize+100000;
      const namespace=api.createMemoryFuseFileSystem();await api.mkdirFusePath(namespace,'/spill');await api.writeFuseFile(namespace,'/input.mp4',new Uint8Array());
      const backing=api.createR2PagedFixture(namespace,env.PAGES),controller=new AbortController();let inputClosed=0,reads=0,largest=0,total=0,hash=2166136261,diagnostic='',error;
      async function read(offset,length){reads++;if(length>16384)throw new Error('unbounded read');if(mode==='source'&&reads>20)throw new Error('source failed');const object=await env.PAGES.get('input/'+kind,{range:{offset,length}});return new Uint8Array(await object.arrayBuffer());}
      const inputs=new Set();
      const fs=new Proxy(backing.fs,{get(target,key){
        if(key==='lookup')return async(...args)=>{const entry=await target.lookup(...args);if(new TextDecoder().decode(args[1])==='input.mp4')inputs.add(entry.ino);return inputs.has(entry.ino)?{...entry,attr:{...entry.attr,size:BigInt(headSize-16+2**40)}}:entry;};
        if(key==='getattr')return async(...args)=>{const attr=await target.getattr(...args);return inputs.has(args[0])?{...attr,size:BigInt(headSize-16+2**40)}:attr;};
        if(key==='read')return async(ino,fh,position,length,options)=>{if(!inputs.has(ino))return target.read(ino,fh,position,length,options);const offset=Number(position);if(inputClosed||offset+length>headSize)throw new Error('payload or closed read');return read(offset,length);};
        if(key==='release')return async(...args)=>{await target.release(...args);if(inputs.has(args[0])){inputClosed++;if(mode==='close')throw new Error('input close failed');}};
        if(key==='write')return async(...values)=>{if(mode==='write')throw new Error('backing write failed');if(mode==='cancel')controller.abort(new Error('cancelled frames'));return target.write(...values);};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const Native=Uint8Array,stringify=JSON.stringify;JSON.stringify=function(value,...args){if(typeof value==='string'&&value.length>4096)throw new Error('unbounded text serialization');return stringify(value,...args);};globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const bytes=Reflect.construct(target,args);largest=Math.max(largest,bytes.length);if(bytes.length>65536)throw new Error('unbounded allocation');return bytes;}});
      let result;try{result=await api.createFfprobeCommand({limits:{maxInputBytes:2**41,maxOutputBytes:16000000}}).execute({command:'ffprobe',...api.createCommandArguments(['-f','mp4','-count_frames','-count_packets','-show_entries','stream=index,codec_name,duration,nb_frames,nb_read_frames,nb_read_packets:stream_tags=handler_name:format=nb_streams,duration,size,bit_rate:format_tags=title'+(records==='mixed'?':packet=stream_index,pts,size:frame=stream_index,pts,pkt_size':''),'-of',writer||'json:compact=1',route==='stdin'?'-':'/input.mp4']),cwd:'/',env:{TMPDIR:'/spill'},fs,signal:controller.signal,stdin:{async *[Symbol.asyncIterator](){try{for(let at=0;at<physical;at+=16384)yield await read(at,Math.min(16384,physical-at));}finally{inputClosed++;}}},stdout:{async write(bytes){if(inputClosed!==1)throw new Error('publication before input close');if(bytes.length>16384)throw new Error('unbounded output');for(const byte of bytes)hash=Math.imul(hash^byte,16777619)>>>0;total+=bytes.length;}},stderr:{async write(bytes){diagnostic+=new TextDecoder().decode(bytes);}}});}catch(cause){error=cause.message;}finally{globalThis.Uint8Array=Native;JSON.stringify=stringify;}
      return Response.json({exitCode:result?.exitCode,inputClosed,reads,largest,total,hash,diagnostic,error,events:backing.events,remaining:(await env.PAGES.list()).objects.filter(o=>!o.key.startsWith('input/')).length});
    }}
  `)});
  const bucket=await runtime.getR2Bucket('PAGES');for(const [name,{bytes}]of Object.entries(fixtures))await bucket.put('input/'+name,bytes);
});
afterAll(async()=>{await runtime?.dispose();});
for(const kind of ['classic','fragmented'] as const)for(const route of ['retained','stdin'])for(const records of ['metadata','mixed'])it(`native MP4 metadata/counts use bounded R2 storage: ${kind}/${route}/${records}`,async()=>{
  const result=await(await runtime.dispatchFetch('https://example.test/'+kind+'/'+route+'/success/'+records)).json() as Result;
  check(result);expect(result.exitCode,result.diagnostic||result.error).toBe(0);expect([result.total,result.hash]).toEqual(outputHash(expected(kind,route,records==='mixed','json:compact=1')));
});
for(const writer of ['default','compact','csv','flat'])it(`native MP4 metadata fields use bounded R2 storage: ${writer}/retained`,async()=>{
  const result=await(await runtime.dispatchFetch('https://example.test/classic/retained/success/metadata/'+writer)).json() as Result;
  check(result);expect(result.exitCode,result.diagnostic||result.error).toBe(0);expect([result.total,result.hash]).toEqual(outputHash(expected('classic','retained',false,writer)));
});
for(const mode of ['source','write','close','cancel'])it(`native MP4 metadata cleans up without publication: ${mode}`,async()=>{
  const result=await(await runtime.dispatchFetch('https://example.test/classic/retained/'+mode+'/metadata')).json() as Result;
  check(result);expect(result.total).toBe(0);if(mode==='cancel')expect(result.error).toBe('cancelled frames');else expect(result.diagnostic).toContain(mode==='source'?'source failed':mode==='write'?'backing write failed':'input close failed');
});
type Result={exitCode?:number;inputClosed:number;reads:number;largest:number;total:number;hash:number;diagnostic:string;error?:string;events:{opened:number;closed:number;largestTransfer:number};remaining:number};
function check(result:Result){expect(result.inputClosed).toBe(1);expect(result.largest).toBeLessThanOrEqual(65536);expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);expect(result.events.closed).toBe(result.events.opened);expect(result.remaining).toBe(0);}
