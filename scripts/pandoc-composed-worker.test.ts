import { workerdBundle } from "./workerd-bundle.fixture.js";
import {builtinModules} from "node:module";
import path from "node:path";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect,it} from "vitest";

it.each(["sdk","command"].flatMap(mode=>["none","sink","cancel"].map(fault=>({mode,fault}))))("shares external VFS across Sips, Shuf and Lua Pandoc in workerd ($mode, $fault)",async ({mode,fault})=>{
  const builtins=new Set(builtinModules.flatMap(name=>[name,`node:${name}`]));
  const bundle=await build({stdin:{resolveDir:path.resolve("packages/safe-bash"),contents:`
    export * as pandoc from "safe-bash-command-pandoc";
    export {createPandocCommand} from "safe-bash-command-pandoc/command";
    export * as sips from "safe-bash-command-sips";
    export * as shuf from "safe-bash-command-shuf";
    export {createCommandArguments} from "safe-bash-contracts/command";
    export {statFusePath,resolveFusePath,readFuseFileStream} from "@poe-code/safe-fs/runtime-core";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, removeFusePath} from "@poe-code/safe-fs/core";
    export {createR2PagedFixture} from "${path.resolve("scripts/pandoc-r2-storage.fixture.mjs")}";
  `},bundle:true,platform:"browser",conditions:["workerd"],format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture",write:false,metafile:true,logLevel:"silent",
    plugins:[{name:"reject-node-builtins",setup(builder){builder.onResolve({filter:/.*/},args=>{
      if(builtins.has(args.path)||args.path.startsWith("node:"))return {errors:[{text:"Forbidden Node import: "+args.path}]};
      return undefined;
    });}}]});
  expect(Object.keys(bundle.metafile!.inputs).filter(path=>path.includes("/src/"))).toEqual([]);
  const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,r2Buckets:["PAGES"],...workerdBundle(bundle, `
    export default {async fetch(request,env){
      const [mode,fault]=new URL(request.url).pathname.slice(1).split('/'),encoder=new TextEncoder(),decoder=new TextDecoder();
      const namespace=api.createMemoryFuseFileSystem();await api.mkdirFusePath(namespace,'/spill');
      const segment=(marker,data)=>[255,marker,(data.length+2)>>>8,(data.length+2)&255,...data];
      const image=new Uint8Array([255,216,...segment(219,[0,...Array(64).fill(1)]),...segment(192,[8,0,1,0,1,1,1,0x11,0]),...segment(196,[0,1,...Array(15).fill(0),0,16,1,...Array(15).fill(0),0]),...segment(218,[1,1,0,0,63,0]),0x3f,255,217]);
      const files={
        '/spill/image.jpg':image,
        '/documents.jsonl':encoder.encode(['alpha','beta','gamma'].map(word=>JSON.stringify({'pandoc-api-version':[1,23,1,2],meta:{},blocks:[{t:'Para',c:[{t:'Quoted',c:[{t:'DoubleQuote'},[{t:'Str',c:word}]]}]}]})).join(String.fromCharCode(10))+String.fromCharCode(10)),
        '/filter.lua':encoder.encode('function Str(el) el.text=string.upper(el.text); return el end; function Pandoc(doc) table.insert(doc.blocks,pandoc.Para({pandoc.Image({},"image.jpg")})); return doc end')
      };
      for(const [path,bytes] of Object.entries(files)){await api.writeFuseFile(namespace,path,new Uint8Array());await env.PAGES.put(path,bytes);}
      const {fs:backing,events}=api.createR2PagedFixture(namespace,env.PAGES);
      const reads=[],opened=[],closed=[];let largestRead=0;
      const inputs=new Map(),handles=new Map();
      for(const path of Object.keys(files)){const entry=await api.resolveFusePath(backing,path);inputs.set(entry.ino,{path,entry,meta:await env.PAGES.head(path)});}
      const fs=new Proxy(backing,{get(target,key){
        if(key==='openReadRange'||key==='openSnapshot')return undefined;
        if(key==='open')return async(ino,options)=>{const fh=await target.open(ino,options),input=inputs.get(ino);if(input){handles.set(fh,input);opened.push(input.path);}return fh;};
        if(key==='getattr')return async(ino,fh,options)=>{const stat=await target.getattr(ino,fh,options),input=inputs.get(ino);return input?{...stat,size:BigInt(input.meta.size)}:stat;};
        if(key==='seekEnd')return (ino,fh,options)=>{const input=handles.get(fh);return input?Promise.resolve(BigInt(input.meta.size)):target.seekEnd(ino,fh,options);};
        if(key==='read')return async(ino,fh,position,length,options)=>{
          const input=handles.get(fh);if(!input)return target.read(ino,fh,position,length,options);
          await target.getattr(ino,fh,options);const count=Math.min(length,16384,Math.max(0,input.meta.size-Number(position)));if(!count)return new Uint8Array();
          const part=await env.PAGES.get(input.path,{range:{offset:Number(position),length:count},onlyIf:{etagMatches:input.meta.etag}});
          if(!part?.body)throw new Error('Source identity changed');const bytes=new Uint8Array(await part.arrayBuffer());reads.push(input.path);largestRead=Math.max(largestRead,bytes.length);return bytes;
        };
        if(key==='release')return async(ino,fh)=>{const input=handles.get(fh);try{await target.release(ino,fh);}finally{if(input){handles.delete(fh);closed.push(input.path);}}};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      const readStream=(path,options)=>api.readFuseFileStream(fs,path,options);
      const controller=new AbortController();
      const commandContext=(name,args,stdout,stdin=(async function*(){})())=>{
        const values=api.createCommandArguments(args);
        return {command:name,args:values.args,argumentValues:values,cwd:'/spill',env:{TMPDIR:'/spill'},fs,signal:controller.signal,stdin,stdout,stderr:{async write(bytes){throw new Error(decoder.decode(bytes));}}};
      };
      let properties='';const propertyOutput={async write(bytes){properties+=decoder.decode(bytes);}};
      if(mode==='sdk'){
        const result=await api.sips.runSipsCli(['-g','pixelWidth','-g','pixelHeight','/spill/image.jpg'],{filesystem:fs,cwd:'/spill'},controller.signal);
        if(result.exitCode!==0||result.stderr)throw new Error('Sips failed');properties=result.stdout;
      }else if((await api.sips.createSipsCommand().execute(commandContext('sips',['-g','pixelWidth','-g','pixelHeight','/spill/image.jpg'],propertyOutput))).exitCode!==0)throw new Error('Sips failed');
      const pipe=new TransformStream(),writer=pipe.writable.getWriter();let pending=0,peakPending=0;
      const shuffle=(async()=>{
        try{const result=await api.shuf.createShufCommand().execute(commandContext('shuf',['-n','1','/documents.jsonl'],{async write(bytes){pending++;peakPending=Math.max(peakPending,pending);try{await writer.write(bytes.slice());}finally{pending--;}}}));
          if(result.exitCode!==0)throw new Error('Shuf failed');await writer.close();
        }catch(error){await writer.abort(error);throw error;}
      })();
      const input=(async function*(){const reader=pipe.readable.getReader();try{for(;;){const part=await reader.read();if(part.done)return;yield part.value;}}finally{await reader.cancel();reader.releaseLock();}})();
      let length=0,largest=0,output='',writes=0,committed=0,aborted=0;
      const sink={async write(bytes){writes++;await scheduler.wait(1);if(fault==='sink')throw new Error('composed sink failure');length+=bytes.length;largest=Math.max(largest,bytes.length);output+=decoder.decode(bytes);if(fault==='cancel')controller.abort(new Error('composed cancellation'));},async close(){committed++;},async abort(){aborted++;}};
      const convert=(async()=>{
        if(mode==='sdk'){
          const filters=api.pandoc.createLuaFilterCapability({readStream:(path,signal)=>readStream(path,{signal})});
          filters.apply=async()=>{throw new Error('Resident filter forbidden');};
          await api.pandoc.convertToOutput([{chunks:input}],{from:'json',to:'rtf',filters:[{kind:'lua',path:'/filter.lua'}]},{filters,signal:controller.signal,workingFiles:{fs,directory:'/spill',cacheBytes:1048576},resourceFiles:{readStream,lstat:(path,options)=>api.statFusePath(fs,path,{...options,followFinal:false})},resourceCwd:'/spill',output:sink});
        }else if((await api.createPandocCommand().execute(commandContext('pandoc',['-fjson','-trtf','-L','/filter.lua'],sink,input))).exitCode!==0)throw new Error('Pandoc failed');
      })();
      const outcomes=await Promise.allSettled([shuffle,convert]);
      if(outcomes[0].status!=='fulfilled')throw outcomes[0].reason;
      const failure=outcomes[1].status==='rejected'?{message:outcomes[1].reason.message,code:outcomes[1].reason.code??null}:null;
      if(fault==='none'&&failure)throw new Error(failure.message);
      for(const input of inputs.values())await input.entry.forget();
      for(const path of Object.keys(files)){await env.PAGES.delete(path);await api.removeFusePath(namespace,path);}
      return Response.json({failure,writes,committed,aborted,hostGlobals:[typeof process,typeof require,typeof Buffer],properties,length,largest,peakPending,hasSelectedDocument:['ALPHA','BETA','GAMMA'].filter(word=>output.includes(word)).length===1,hasImage:output.includes('\\\\jpegblip'),reads,opened,closed,largestRead,events,
        remaining:(await env.PAGES.list({limit:1})).objects.length,namespace:await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
    const response=await runtime.dispatchFetch('https://composed.test/'+mode+'/'+fault);
    expect(response.status,response.status===200?undefined:await response.text()).toBe(200);
    const result=await response.json() as {failure:{message:string;code:string|null}|null;writes:number;committed:number;aborted:number;properties:string;length:number;largest:number;reads:string[];opened:string[];closed:string[];largestRead:number;events:{opened:number;closed:number;writes:number}};
    expect(result).toMatchObject({hostGlobals:["undefined","undefined","undefined"],remaining:0,namespace:[],peakPending:1});
    if(fault==='none')expect(result).toMatchObject({failure:null,hasSelectedDocument:true,hasImage:true});
    else {
      expect(result.writes).toBe(1);
      if(mode==='sdk')expect(result).toMatchObject({failure:{code:fault==='sink'?'E_IO':'E_CANCELLED'},committed:0,aborted:1});
      else expect(result.failure?.message).toBe(fault==='sink'?'composed sink failure':'composed cancellation');
    }
    expect(result.properties).toContain('pixelWidth: 1');expect(result.properties).toContain('pixelHeight: 1');
    expect(new Set(result.reads)).toEqual(new Set(['/spill/image.jpg','/documents.jsonl','/filter.lua']));
    expect(result.opened.slice().sort()).toEqual(result.closed.slice().sort());
    expect(result.opened.filter(path=>path==='/spill/image.jpg').length).toBeGreaterThanOrEqual(2);
    expect(result.largestRead).toBeLessThanOrEqual(16384);expect(result.largest).toBeLessThanOrEqual(16384);if(fault==='none')expect(result.length).toBeGreaterThan(100);else if(fault==='cancel')expect(result.length).toBeGreaterThan(0);else expect(result.length).toBe(0);
    expect(result.events.opened).toBeGreaterThan(0);expect(result.events.closed).toBe(result.events.opened);expect(result.events.writes).toBeGreaterThan(0);
  }finally{await runtime.dispose();}
},60000);
