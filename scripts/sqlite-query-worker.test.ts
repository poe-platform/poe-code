import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {expect,it} from 'vitest';

// SQLite 3.51 shell output, with unwrapped aligned modes. For aligned modes,
// qualify a 17,000-repeat/104,857-byte case against the shell and construct the
// larger rows independently: SQLite caps its own unwrapped width at 1,000,000.
// Each text repeat occupies six display columns; the BLOB sets width 1,048,577.
const golden: Record<string, readonly [number, number]> = {
"list": [2748581,945851176],
"csv": [2918586,4187520573],
"column": [4874312,427882337],
"line": [2748596,4109106070],
"json": [8161483,4284939339],
"tabs": [2748581,945851176],
"html": [5468638,2489618150],
"markdown": [4874328,3143647133],
"box": [13262990,2548594226],
"table": [6971492,295998113],
"quote": [3967165,1464045126],
"ascii": [2748581,2617875244],
"insert": [3967229,1178045184],
};

it.each([...Object.keys(golden),'limit','cancel','pipe'])('streams SQLite query formatting through external Worker backing (%s)',async mode=>{
 const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../',import.meta.url)),contents:`
 export {createSqlite3Command} from "safe-bash-command-sqlite3";
 export { PagedStorage, defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
 export {createCommandArguments} from "safe-bash-contracts/command";
 export {createMemoryFuseFileSystem, mkdirFusePath} from "@poe-code/safe-fs/core";
 export {createR2PagedFixture} from "./scripts/pandoc-r2-storage.fixture.mjs";
 `},bundle:true,platform:'browser',conditions:['workerd'],format:'cjs',write:false,metafile:true,logLevel:'silent'});
 expect(Object.keys(bundle.metafile!.inputs).filter(path=>path.includes('/src/')||path.startsWith('node:'))).toEqual([]);
 const runtime=new Miniflare({modules:true,compatibilityDate:'2026-07-01',cf:false,r2Buckets:['PAGES'],script:`
 const api=(()=>{const module={exports:{}};${bundle.outputFiles[0]!.text};return module.exports;})();
 export default {async fetch(request,env){
  const allocate=api.PagedStorage.prototype.allocate;
  api.PagedStorage.prototype.allocate=function(length){if(length===0){if(this.maxPages*this.pageBytes!==api.defaultStorageCacheBytes)throw new Error('Input cache must inherit shared default');this.maxPages=2;}return allocate.call(this,length);};
  const mode=new URL(request.url).pathname.slice(1),namespace=api.createMemoryFuseFileSystem();await api.mkdirFusePath(namespace,'/spill');
  const {fs,events}=api.createR2PagedFixture(namespace,env.PAGES),controller=new AbortController(),reason=new Error('stopped');
  const text="é😀'\\"<&".repeat(170000),blob=new Uint8Array(1048577).fill(65);
  const engine={executeStatement(){if(mode==='cancel')setTimeout(()=>controller.abort(reason),0);return {columns:['x'],rows:[[text],[blob]]};}};
  let largestAllocation=0,largestWrite=0,total=0,hash=2166136261,diagnostic='',cancelled=false,result;
  const Native=globalThis.Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=Reflect.construct(target,args);largestAllocation=Math.max(largestAllocation,value.length);if(value.length>65536)throw new Error('Unbounded typed allocation');return value;}});
  try{result=await api.createSqlite3Command({engine,limits:mode==='limit'?{maxOutputBytes:100000}:{}}).execute({command:'sqlite3',...api.createCommandArguments([':memory:','.headers on','.mode '+(mode==='cancel'?'column':mode==='limit'||mode==='pipe'?'json':mode),'SELECT x FROM t;']),cwd:'/spill',env:{},fs,signal:controller.signal,stdin:{async *[Symbol.asyncIterator](){}},
   stdout:{async write(bytes){largestWrite=Math.max(largestWrite,bytes.length);total+=bytes.length;for(const byte of bytes)hash=Math.imul(hash^byte,16777619)>>>0;if(mode==='pipe')throw reason;}},
   stderr:{async write(bytes){diagnostic+=new TextDecoder().decode(bytes);}}});}catch(error){if(error!==reason)throw error;cancelled=true;}
  return Response.json({code:result?.exitCode,cancelled,total,hash,largestWrite,largestAllocation,events,remaining:(await env.PAGES.list()).objects.length,diagnostic,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
 }};`});
 try{
  const response=await runtime.dispatchFetch(`http://worker/${mode}`);expect(response.status).toBe(200);
  const result=await response.json() as {code?:number;cancelled:boolean;total:number;hash:number;largestWrite:number;largestAllocation:number;events:{opened:number;closed:number;largestTransfer:number};remaining:number;diagnostic:string;nodeFree:boolean};
  expect(result.nodeFree).toBe(true);if(mode!=='cancel')expect(result.events.opened).toBeGreaterThan(0);expect(result.events.closed).toBe(result.events.opened);expect(result.remaining).toBe(0);
  expect(result.largestWrite).toBeLessThanOrEqual(16384);expect(result.events.largestTransfer).toBeLessThanOrEqual(16384);expect(result.largestAllocation).toBeLessThanOrEqual(65536);
  if(golden[mode]){
   if(mode==='json'||mode==='insert'){
    // Independent byte construction, never the formatter under test.
    // Qualified against the SQLite 3.50.4 shell: extra identifier quoting
    // and escaping every BLOB byte preserve SQL/JSON semantics. Headers add
    // ("x") to each INSERT; the keyword table name also needs quotes.
    const text="é😀'\"<&".repeat(170000),blob=new Uint8Array(1048577).fill(65);
    const expected=mode==='json'
     ? '[{"x":'+JSON.stringify(text)+'},\n{"x":"'+'\\u0041'.repeat(blob.length)+'"}]\n'
     : 'INSERT INTO "table"("x") VALUES(\''+"é😀''\"<&".repeat(170000)+"');\n"+
       'INSERT INTO "table"("x") VALUES(X\''+'41'.repeat(blob.length)+"');\n";
    if(mode==='json')expect(JSON.parse(expected)).toEqual([{x:text},{x:'A'.repeat(blob.length)}]);
    else{
     const db=new DatabaseSync(':memory:');
     try{
      db.exec('CREATE TABLE "table"(x);'+expected);
      expect(db.prepare('SELECT typeof(x) AS type,x FROM "table" ORDER BY rowid').all())
       .toEqual([{type:'text',x:text},{type:'blob',x:blob}]);
     }finally{db.close();}
    }
    const bytes=new TextEncoder().encode(expected);
    let hash=2166136261;for(const byte of bytes)hash=Math.imul(hash^byte,16777619)>>>0;
    expect([bytes.length,hash]).toEqual(golden[mode]);
   }
   expect(result.code,JSON.stringify(result)).toBe(0);expect(result.total).toBe(golden[mode]![0]);expect(result.hash).toBe(golden[mode]![1]);
  }else if(mode==='cancel'){expect(result.cancelled).toBe(true);expect(result.total).toBe(0);}
  else{expect(result.code).toBe(1);expect(result.diagnostic).toContain(mode==='limit'?'maxOutputBytes':'stopped');if(mode==='limit')expect(result.total).toBe(0);}
 }finally{await runtime.dispose();}
},60000);
