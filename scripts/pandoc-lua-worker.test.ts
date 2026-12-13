import { workerdBundle } from "./workerd-bundle.fixture.js";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {beforeAll, expect, it} from "vitest";

let bundle: Awaited<ReturnType<typeof build>>;
beforeAll(async () => {
  const root=fileURLToPath(new URL("../",import.meta.url));
  bundle=await build({stdin:{resolveDir:root,contents:`
    export {convertToOutput,createLuaFilterCapability} from "./packages/safe-bash-command-pandoc/dist/index.js";
    export {createPandocCommand} from "./packages/safe-bash-command-pandoc/dist/command.js";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
    export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
  `},bundle:true,platform:"browser",conditions:["workerd"],format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture",write:false,logLevel:"silent"});
});

it.each(["json", "rtf"])("runs shipped %s Lua SDK with caller R2 pages and no Node compatibility",async from=>{
  const input = from === "rtf" ? String.raw`{\rtf1 hello}` : JSON.stringify({"pandoc-api-version":[1,23,1,2],meta:{},blocks:[{t:"Para",c:[{t:"Str",c:"hello"}]}]});
  const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,r2Buckets:["PAGES"],...workerdBundle(bundle, `
    export default {async fetch(request,env){
      const namespace=api.createMemoryFuseFileSystem();await api.mkdirFusePath(namespace,'/spill');
      const {fs,events}=api.createR2PagedFixture(namespace,env.PAGES),encoder=new TextEncoder();
      const command=new URL(request.url).pathname==='/command';
      const failure=new URL(request.url).pathname==='/error',borrowed=new URL(request.url).pathname==='/borrowed';
      const sourceError=new URL(request.url).pathname==='/source-error';
      const sourcePath=sourceError?'@'+'x'.repeat(20000)+'tail.lua':'/filter.lua';
      const cancelled=new URL(request.url).pathname==='/cancelled',controller=new AbortController();
      let text="",length=0,largest=0,errorBytes=0,errorText="",delivered,code,closed=0,reused=false,pulls=0,readerClosed=0;
      const cancelledReader={readStream(){
        controller.abort();
        return {[Symbol.asyncIterator](){return {
          async next(){pulls++;return {done:false,value:encoder.encode('return {}')};},
          async return(){readerClosed++;throw new Error('Reader cleanup failed');}
        };}};
      }};
      const filters=api.createLuaFilterCapability({...cancelled?cancelledReader:borrowed?{readFile(){const source=encoder.encode("function Str(el) return pandoc.Str(string.upper(el.text)) end");queueMicrotask(()=>queueMicrotask(()=>{source.fill(0);reused=true;}));return Promise.resolve(source);}}:{readStream:async function*(path){if(path!==sourcePath)throw new Error('Reader path changed');yield encoder.encode(sourceError?"error('boom')":failure?"error(string.rep('x',17003),0)":"function Str(el) return pandoc.Str(string.upper(el.text)) end");}},async onError(error,message){delivered=error;for await(const bytes of message){errorBytes+=bytes.length;if(sourceError)errorText+=new TextDecoder().decode(bytes);largest=Math.max(largest,bytes.length);}}});
      filters.apply=async()=>{throw new Error('Resident Lua forbidden');};
      if(command) {
        await api.writeFuseFile(namespace,'/filter.lua',new Uint8Array());
        await env.PAGES.put('source',encoder.encode("function Str(el) return pandoc.Str(string.upper(el.text)) end"));
        const input=await fs.lookup(fs.root,encoder.encode('filter.lua')),meta=await env.PAGES.head('source');
        const supplied=new Proxy(fs,{get(target,key){
          if(key==='fileInfo')return (ino,fh,options)=>ino===input.ino?Promise.resolve({seekable:false}):target.fileInfo(ino,fh,options);
          if(key==='read')return async(ino,fh,position,length,options)=>{
            if(ino!==input.ino)return target.read(ino,fh,position,length,options);await target.getattr(ino,fh,options);
            const count=Math.min(length,16384,Math.max(0,meta.size-Number(position)));if(!count)return new Uint8Array();
            const source=await env.PAGES.get('source',{range:{offset:Number(position),length:count},onlyIf:{etagMatches:meta.etag}});if(!source?.body)throw new Error('Source identity changed');return new Uint8Array(await source.arrayBuffer());
          };
          const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
        }});
        const result=await api.createPandocCommand().execute({command:'pandoc',args:['-f${from}','-tplain','-L','/filter.lua'],cwd:'/',env:{TMPDIR:'/spill'},fs:supplied,signal:new AbortController().signal,stdin:(async function*(){yield encoder.encode(${JSON.stringify(input)});})(),stdout:{async write(bytes){text+=new TextDecoder().decode(bytes);length+=bytes.length;largest=Math.max(largest,bytes.length);}},stderr:{async write(bytes){throw new Error(new TextDecoder().decode(bytes));}}});
        if(result.exitCode!==0)throw new Error('Command failed');closed++;
        await fs.forget(input.ino,1);
        await env.PAGES.delete('source');
      } else try {await api.convertToOutput([{bytes:encoder.encode(${JSON.stringify(input)})}],{from:'${from}',to:'plain',filters:[{kind:'lua',path:sourcePath}]},{signal:controller.signal,workingFiles:{fs,directory:'/spill',cacheBytes:1048576},filters,output:{async write(bytes){length+=bytes.length;largest=Math.max(largest,bytes.length);text+=new TextDecoder().decode(bytes);},async close(){closed++;},async abort(){}}});}
      catch(error){code=error.code;if(!(cancelled && code==='E_CANCELLED') && error!==delivered)throw error;}
      return Response.json({text,length,largest,errorBytes,errorText,code,closed,reused,pulls,readerClosed,events,remaining:(await env.PAGES.list({limit:1})).objects.length,namespace:await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
    for(const mode of ['success','error','command','borrowed','cancelled','source-error']) {
      const response=await runtime.dispatchFetch('https://lua.test/'+mode);
      expect(response.status, response.status===200 ? undefined : await response.text()).toBe(200);
      const result=await response.json() as {events:{opened:number;closed:number};largest:number};
      expect(result).toMatchObject({remaining:0,namespace:[],reused:mode==='borrowed',pulls:0,readerClosed:mode==='cancelled'?1:0,...(mode==='source-error'?{length:0,closed:0,errorBytes:68,errorText:'...'+'x'.repeat(49)+'tail.lua:1: boom',code:'E_AST'}:mode==='cancelled'?{length:0,closed:0,errorBytes:0,code:'E_CANCELLED'}:mode!=='error'?{text:"HELLO\n",length:6,closed:1,errorBytes:0}:{length:0,closed:0,errorBytes:17003,code:'E_AST'})});
      // Small conversions can fit entirely in the working-storage cache.
      expect(result.events.closed).toBe(result.events.opened);
      expect(result.largest).toBeLessThanOrEqual(8192);
    }
  }finally{await runtime.dispose();}
},60_000);
