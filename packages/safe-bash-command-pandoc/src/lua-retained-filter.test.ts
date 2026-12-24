import {expect,it,vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {BackedJson} from "./backed-json.js";
import {ExecutionContext} from "./execution.js";
import {LuaStorage} from "./lua-storage.js";
import {applyRetainedLuaFilter} from "./lua-retained-filter.js";

const document={"pandoc-api-version":[1,23,1],meta:{},blocks:[{t:"Para",c:[{t:"Str",c:"hello"}]}]};
async function apply(source:string | AsyncIterable<Uint8Array>,signal?:AbortSignal,setup?:(context:ExecutionContext)=>void):Promise<unknown> {
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{...(signal?{signal}:{}),limits:{work:100_000_000}});
  const owner={fs,cwd:"/",env:{},signal:signal??new AbortController().signal};
  const stores=Array.from({length:3},()=>new PagedStorage(owner,64));
  const cooperate=(units?:number)=>context.cooperate(units),input=new BackedJson(stores[0]!,cooperate),output=new BackedJson(stores[1]!,cooperate);
  try {
    await input.value(document);setup?.(context);
    await applyRetainedLuaFilter(input,output,(typeof source==="string"?(async function*(){yield new TextEncoder().encode(source);})():source),stores[2]!,new LuaStorage(stores[2]!,cooperate),context,"html","/filter.lua");
    let text="";for await(const chunk of output.chunks())text+=new TextDecoder().decode(chunk);
    return JSON.parse(text);
  } finally {for(const store of stores)await store.close();await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
}
it("runs Pandoc constructors and string callbacks through retained Lua",async()=>{
  expect(await apply("function Str(el) return pandoc.Str(string.upper(el.text)..'!') end")).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"HELLO!"}]}]});
});
it("freezes returned filter callbacks before callbacks mutate their tables",async()=>{
  expect(await apply("local f; f={Str=function(el) f.Str=function() return pandoc.Str('bad') end; return pandoc.Str(el.text..'!') end}; return {f,f}")).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"hello!!"}]}]});
});
it("keeps the Pandoc runner rooted when a script replaces internal globals",async()=>{
  expect(await apply("__pandoc_run=function() error('bad runner') end; function Str(el) el.text=FORMAT; return el end")).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"html"}]}]});
});
it("preserves newly constructed empty metadata maps",async()=>{
  expect(await apply("function Meta(meta) meta.test=pandoc.MetaMap({}); return meta end")).toEqual({...document,meta:{test:{t:"MetaMap",c:{}}}});
});
it.each(["return {Unsupported=function() end}","return 7"])("rejects unsupported returned filter declarations: %s",async source=>{
  await expect(apply(source)).rejects.toMatchObject({code:"E_UNSUPPORTED_FEATURE"});
});
it("protects callback admission from mutations of the bootstrap callback table",async()=>{
  expect(await apply("__pandoc_callbacks.Str=nil; function Str(el) return pandoc.Str('protected') end")).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"protected"}]}]});
});
it("captures the script's current global table alias",async()=>{
  expect(await apply("_G={Str=function() return pandoc.Str('alias') end}")).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"alias"}]}]});
});

it("closes an early-invalid source without consuming its tail",async()=>{
  const tail=vi.fn(),closed=vi.fn();
  const source=(async function*(){try {yield new TextEncoder().encode("function ) invalid");tail();throw new Error("unreachable tail");}finally{closed();}})();
  await expect(apply(source)).rejects.toMatchObject({code:"E_AST"});
  expect(tail).not.toHaveBeenCalled();expect(closed).toHaveBeenCalledOnce();
});
it("cancels an actual Pandoc callback and cleans retained state",async()=>{
  const controller=new AbortController();
  await expect(apply("function Str(el) while true do end end",controller.signal,context=>{
    const bound=context.bound.bind(context);let scheduled=false;
    vi.spyOn(context,"bound").mockImplementation((key,value)=>{bound(key,value);if(key==="depth" && !scheduled){scheduled=true;setTimeout(()=>controller.abort(),0);}});
  })).rejects.toMatchObject({code:"E_CANCELLED"});
});
it("retains script error values for the boundary adapter",async()=>{
  await expect(apply("function Str(el) error(string.rep('x',17003)) end")).rejects.toMatchObject({code:"E_AST",message:"Lua error",value:{kind:"string"},level:1});
});
it("keeps unsupported host operations fatal inside pcall",async()=>{
  await expect(apply("function Str(el) pcall(function() __pandoc_unsupported('denied') end); return el end")).rejects.toMatchObject({code:"E_UNSUPPORTED_FEATURE"});
});
it("rejects bytecode filter sources at the retained compiler boundary",async()=>{
  await expect(apply((async function*(){yield Uint8Array.of(27,76,117,97);})())).rejects.toMatchObject({code:"E_UNSUPPORTED_FEATURE"});
});

it.each([
  ["local n=0;local function f(x) n=n+1;coroutine.yield(x);return n end;local a,b=coroutine.create(f),coroutine.create(f);local _,x=coroutine.resume(a,'a');local _,y=coroutine.resume(b,'b');local _,z=coroutine.resume(a);return x..y..z", "ab2"],
  ["local t={};local c=coroutine.create(function() error(t,0) end);local ok,v=coroutine.resume(c);return tostring(ok)..':'..tostring(v==t)", "false:true"],
  ["local c=coroutine.create(function() coroutine.yield();error('broken') end);coroutine.resume(c);local ok,msg=coroutine.resume(c);return tostring(ok)..':'..msg", 'false:[string "/filter.lua"]:1: broken'],
  ["local c=coroutine.create(function() return coroutine.yield('one',nil) end);local a,b,d=coroutine.resume(c);local x,y,z=coroutine.resume(c,'two',nil);return tostring(a)..':'..b..':'..tostring(d)..':'..tostring(x)..':'..y..':'..tostring(z)", "true:one:nil:true:two:nil"],
  ["local a=coroutine.create(function() local b=coroutine.create(function() coroutine.yield('inner');return 'done' end);local _,v=coroutine.resume(b);coroutine.yield(v);return coroutine.resume(b) end);local x,y=coroutine.resume(a);local z,w,v=coroutine.resume(a);return tostring(x)..':'..y..':'..tostring(z)..':'..tostring(w)..':'..v", "true:inner:true:true:done"],
  ["local c=coroutine.create(function() coroutine.yield('one'); return 'two' end); local a,b=coroutine.resume(c); local x,y=coroutine.resume(c); return tostring(a)..':'..b..':'..tostring(x)..':'..y", "true:one:true:two"],
  ["local n=0; local function nested(x) n=n+1; local a,b=coroutine.yield(x,nil); return a,b,n end; local c=coroutine.create(function(x) return nested(x) end); local a,b,d=coroutine.resume(c,'one'); local x,y,z,n=coroutine.resume(c,'two',nil); return tostring(a)..':'..b..':'..tostring(d)..':'..tostring(x)..':'..y..':'..tostring(z)..':'..n", "true:one:nil:true:two:nil:1"],
  ["local c=coroutine.create(function() return 'done' end); coroutine.resume(c); local ok,msg=coroutine.resume(c); return tostring(ok)..':'..msg..':'..type(c)", "false:cannot resume dead coroutine:thread"],
  ["local c=coroutine.create(function() coroutine.yield(); error('broken',0) end); coroutine.resume(c); local ok,msg=coroutine.resume(c); local again=coroutine.resume(c); return tostring(ok)..':'..msg..':'..tostring(again)", "false:broken:false"],
  ["local c; c=coroutine.create(function() local ok=coroutine.resume(c); return tostring(ok) end); local ok,v=coroutine.resume(c); return tostring(ok)..':'..v", "true:false"],
  ["local c=coroutine.create(function() local n=0; for i=1,3 do n=n+1; coroutine.yield(n) end; return n end); local _,a=coroutine.resume(c); local _,b=coroutine.resume(c); local _,d=coroutine.resume(c); local _,e=coroutine.resume(c); return a..':'..b..':'..d..':'..e", "1:2:3:3"]
])("resumes computation-only Lua coroutines: %s",async(body,text)=>{
  expect(await apply(`local function audit() ${body} end; function Str(el) return pandoc.Str(audit()) end`)).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:text}]}]});
});
it("cancels repeated coroutine suspensions and closes their backing storage",async()=>{
  const controller=new AbortController();let resumptions=0;
  await expect(apply("function Str(el) local c=coroutine.create(function() while true do __pandoc_depth(123); coroutine.yield('one') end end); while true do coroutine.resume(c) end end",controller.signal,context=>{
    const bound=context.bound.bind(context);
    vi.spyOn(context,"bound").mockImplementation((key,value)=>{bound(key,value);if(key==="depth" && value===123 && ++resumptions===3)controller.abort();});
  })).rejects.toMatchObject({code:"E_CANCELLED"});
  expect(resumptions).toBe(3);
});

it("does not hide the invocation work limit inside coroutine.resume",async()=>{
  let resumptions=0;
  await expect(apply("function Str(el) local c=coroutine.create(function() while true do __pandoc_depth(123); coroutine.yield() end end); while true do coroutine.resume(c) end end",undefined,context=>{
    const bound=context.bound.bind(context);
    vi.spyOn(context,"bound").mockImplementation((key,value)=>{bound(key,value);if(key==="depth" && value===123){resumptions++;context.charge("work",40_000_000);}});
  })).rejects.toMatchObject({code:"E_LIMIT"});
  expect(resumptions).toBe(3);
});
