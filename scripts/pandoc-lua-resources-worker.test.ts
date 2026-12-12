import { workerdBundle } from "./workerd-bundle.fixture.js";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {beforeAll,expect,it} from "vitest";

let bundle: Awaited<ReturnType<typeof build>>;
beforeAll(async () => {
  bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../",import.meta.url)),contents:`
    export {convertToOutput,createLuaFilterCapability} from "./packages/safe-bash-command-pandoc/dist/index.js";
    export {createPandocCommand} from "./packages/safe-bash-command-pandoc/dist/command.js";
    export {statFusePath,resolveFusePath} from "@poe-code/safe-fs/runtime-core";
    export {createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
    export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
  `},bundle:true,platform:"browser",conditions:["workerd"],format: "esm", loader: { ".wasm": "copy" }, outdir: "out/workerd-fixture",write:false,logLevel:"silent"});
});

// CSV and TSV read the same fixture; keep both readers through RTF in both APIs.
it.each(["sdk-rtf","sdk-odt","command-rtf","command-odt","sdk-html","command-html"].flatMap(mode => ["json", "rtf", "csv", "tsv"].filter(from => from === "json" || from === "rtf" || mode.endsWith("-rtf")).map(from => [mode, from] as const)))("preserves Lua image resources with R2 storage (%s from %s)",async (mode,from)=>{
  const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,r2Buckets:["PAGES"],...workerdBundle(bundle, `
    export default {async fetch(request,env){
      const [mode,to]=new URL(request.url).pathname.slice(1).split('-'),encoder=new TextEncoder();
      const namespace=api.createMemoryFuseFileSystem();for(const path of ['/spill','/doc','/cwd'])await api.mkdirFusePath(namespace,path);
      for(const path of ['/doc/a.jpg','/cwd/a.jpg','/filter.lua','/doc/input.json'])await api.writeFuseFile(namespace,path,new Uint8Array());
      const {fs:backing,events}=api.createR2PagedFixture(namespace,env.PAGES);
      const segment=(marker,data)=>[255,marker,(data.length+2)>>>8,(data.length+2)&255,...data];
      const picture=new Uint8Array([255,216,...segment(219,[0,...Array(64).fill(1)]),...segment(192,[8,0,1,0,1,1,1,0x11,0]),...segment(196,[0,1,...Array(15).fill(0),0,16,1,...Array(15).fill(0),0]),...segment(218,[1,1,0,0,63,0]),0x3f,255,217]);
      const image=url=>({t:'Image',c:[['',[],[]],[],[url,'']]});
      const from=${JSON.stringify(from)}, slash=String.fromCharCode(92);
      const input=encoder.encode(from==='rtf'?'{'+slash+'rtf1{'+slash+'pict'+slash+'jpegblip '+Array.from(picture,byte=>byte.toString(16).padStart(2,'0')).join('')+'}}':from==='json'?JSON.stringify({'pandoc-api-version':[1,23,1,2],meta:{},blocks:[{t:'Para',c:[image('a.jpg'),image('b.jpg')]}]}):'head\\nvalue');
      const script=encoder.encode(from==='rtf'?"function Image(el) return {el,el} end":from==='json'?"function Image(el) if el.src=='b.jpg' then el.src='a.jpg' end; return el end":"function Pandoc(doc) doc.blocks={pandoc.Para({pandoc.Image({}, 'a.jpg')})}; return doc end");
      const files={'/doc/a.jpg':picture,'/cwd/a.jpg':picture,'/filter.lua':script,'/doc/input.json':input};
      for(const [path,bytes] of Object.entries(files))await env.PAGES.put(path,bytes);
      const reads=[];
      const inputs=new Map(),handles=new Map();
      for(const path of Object.keys(files)){const entry=await api.resolveFusePath(backing,path);inputs.set(entry.ino,{path,entry});}
      const readStream=async function*(path){reads.push(path);const object=await env.PAGES.get(path);if(!object)throw new Error('Unexpected source '+path);yield* object.body;};
      const fs=new Proxy(backing,{get(target,key){
        if(key==='open')return async(ino,options)=>{const fh=await target.open(ino,options),input=inputs.get(ino);if(input){const path=input.path;reads.push(path);handles.set(fh,{...input,meta:await env.PAGES.head(path)});}return fh;};
        if(key==='fileInfo')return (ino,fh,options)=>inputs.has(ino)?Promise.resolve({seekable:false}):target.fileInfo(ino,fh,options);
        if(key==='read')return async(ino,fh,position,length,options)=>{
          const input=handles.get(fh);if(!input)return target.read(ino,fh,position,length,options);
          await target.getattr(ino,fh,options);const count=Math.min(length,16384,Math.max(0,input.meta.size-Number(position)));if(!count)return new Uint8Array();
          const object=await env.PAGES.get(input.path,{range:{offset:Number(position),length:count},onlyIf:{etagMatches:input.meta.etag}});
          if(!object?.body)throw new Error('Source identity changed');return new Uint8Array(await object.arrayBuffer());
        };
        if(key==='release')return async(ino,fh)=>{try{await target.release(ino,fh);}finally{handles.delete(fh);}};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      let length=0,largest=0,closed=0;
      const output={async write(bytes){length+=bytes.length;largest=Math.max(largest,bytes.length);},async close(){closed++;},async abort(){}};
      const limits={retainedBytes:32000000,references:10000,text:100000,nodes:4096,depth:64,attributes:100,tableCells:20,resources:20,resourceBytes:1000000,glyphs:0,pages:0,objects:0,xmlDepth:0,xmlNodes:0,macros:0,directives:0,entities:0,entityBytes:0,yamlAliases:0,tableRows:2,tableColumns:1,tableFieldText:5,images:10,binaryBytes:100000,layoutWork:10000,parts:1000,compressedBytes:100000,expandedBytes:1000000};
      if(mode==='command') {
        const result=await api.createPandocCommand({limits}).execute({command:'pandoc',args:['-f'+from,'-t'+to,...(to==='html'?['--embed-resources']:[]),'-L','/filter.lua','/doc/input.json'],cwd:'/cwd',env:{TMPDIR:'/spill'},fs,signal:new AbortController().signal,stdin:(async function*(){})(),stdout:output,stderr:{async write(bytes){throw new Error(new TextDecoder().decode(bytes));}}});
        if(result.exitCode!==0)throw new Error('Command failed');closed++;
      } else {
        const filters=api.createLuaFilterCapability({readStream:(path,signal)=>readStream(path,{signal})});
        filters.apply=async()=>{throw new Error('Resident Lua forbidden');};
        await api.convertToOutput([{base:'/doc',bytes:input}],{from,to,...(to==='html'?{embedResources:true}:{}),...(from==='json'?{metadata:{nested:{t:'MetaMap',c:{typed:{t:'MetaInlines',c:[image('a.jpg')]}}}}}:{}),filters:[{kind:'lua',path:'/filter.lua'}]},{limits,workingFiles:{fs,directory:'/spill',cacheBytes:1048576},resourceFiles:{readStream,lstat:(path,options)=>api.statFusePath(fs,path,{...options,followFinal:false})},resourceCwd:'/cwd',filters,output});
      }
      for(const input of inputs.values())await input.entry.forget();
      for(const path of Object.keys(files))await env.PAGES.delete(path);
      return Response.json({reads,length,largest,closed,events,remaining:(await env.PAGES.list({limit:1})).objects.length,namespace:await api.readFuseDirectory(namespace,'/spill')});
    }};
  `) });
  try {
      const response=await runtime.dispatchFetch('https://lua.test/'+mode);
      expect(response.status,response.status===200?undefined:await response.text()).toBe(200);
      const result=await response.json() as {reads:string[];length:number;largest:number;events:{opened:number;closed:number;reads:number;writes:number;largestTransfer:number}};
      expect(result).toMatchObject({closed:1,remaining:0,namespace:[]});
      expect(result.reads.filter(path=>path.endsWith('.jpg'))).toEqual(from === 'json' ? ['/doc/a.jpg','/cwd/a.jpg'] : from === 'rtf' ? [] : ['/cwd/a.jpg']);
      expect(result.length).toBeGreaterThan(100);expect(result.largest).toBeLessThanOrEqual(16384);
      expect(result.events.closed).toBe(result.events.opened);
      expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);
      if (mode.startsWith("command-")) {
        // Small command conversions use the shared default cache without backing IO.
        expect(result.events).toMatchObject({opened:0,closed:0,reads:0,writes:0});
      } else {
        // The SDK's explicit 1 MiB cache deliberately exercises R2 spill.
        expect(result.events.opened).toBeGreaterThan(0);
        expect(result.events.writes).toBeGreaterThan(0);
      }
  }finally{await runtime.dispose();}
},60_000);
