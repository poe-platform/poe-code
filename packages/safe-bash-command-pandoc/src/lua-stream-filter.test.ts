import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect,it,vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile, mkdirFusePath, statFusePath } from "@poe-code/safe-fs/core";
import {createLuaFilterCapability} from "./lua-filters.js";
import {ExecutionContext} from "./execution.js";

afterEach(() => vi.restoreAllMocks());

const encoder=new TextEncoder(),document={"pandoc-api-version":[1,23,1,2],meta:{},blocks:[{t:"Para",c:[{t:"Str",c:"hello"}]}]};
it("exposes a caller-backed Lua protocol path without invoking buffered apply",async()=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  const readFile=vi.fn(()=>{throw new Error("buffered reader");});
  const capability=createLuaFilterCapability({readFile,readStream:async function*(){yield encoder.encode("function Str(el) return pandoc.Str(string.upper(el.text)) end");}});
  let output="";
  try {
    expect(capability.applyJsonStream).toBeTypeOf("function");
    await capability.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{async write(bytes){output+=new TextDecoder().decode(bytes);}},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}));
    expect(JSON.parse(output)).toEqual({...document,blocks:[{t:"Para",c:[{t:"Str",c:"HELLO"}]}]});
    expect(readFile).not.toHaveBeenCalled();
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it("streams a large Lua error before releasing scratch and preserves error identity",async()=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  let delivered:unknown,total=0,largest=0;
  const capability=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("error(string.rep('x',17003),0)");},async onError(error,chunks){
    delivered=error;
    for await(const bytes of chunks){largest=Math.max(largest,bytes.length);total+=bytes.length;expect(bytes.every(byte=>byte===120)).toBe(true);}
  }});
  try {
    await expect(capability.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toSatisfy(error=>error===delivered);
    expect(total).toBe(17003);expect(largest).toBeLessThanOrEqual(8192);
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it("selects retained Lua from the public output conversion path",async()=>{
  const {convertToOutput}=await import("./index.js");
  const fs=createMemoryFuseFileSystem(),filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("function Str(el) return pandoc.Str('stream') end");}});
  vi.spyOn(filters,"apply").mockRejectedValue(new Error("buffered filter invoked"));
  let result="";
  await convertToOutput([{bytes:encoder.encode(JSON.stringify(document))}],{from:"json",to:"plain",filters:[{kind:"lua",path:"/filter.lua"}]},{workingFiles:{fs,directory:"/",cacheBytes:16384},filters,output:{async write(bytes){result+=new TextDecoder().decode(bytes);},async close(){},async abort(){}}});
  expect(result).toBe("stream\n");expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves a delivered diagnostic identity through public conversion",async()=>{
  const {convertToOutput}=await import("./index.js");
  const fs=createMemoryFuseFileSystem();let delivered:unknown;
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("error('broken',0)");},async onError(error,chunks){for await(const bytes of chunks)expect(new TextDecoder().decode(bytes)).toBe("broken");delivered=error;}});
  await expect(convertToOutput([{bytes:encoder.encode(JSON.stringify(document))}],{from:"json",to:"json",filters:[{kind:"lua",path:"/filter.lua"}]},{workingFiles:{fs,directory:"/",cacheBytes:16384},filters,output:{write:vi.fn(),close:vi.fn(),abort:vi.fn()}})).rejects.toSatisfy(error=>error===delivered);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("runs the command's VFS Lua stream and writes a large diagnostic exactly once",async()=>{
  const {createPandocCommand}=await import("./command.js");
  const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, "/filter.lua",encoder.encode("error(string.rep('x',17003),0)"));
  const readFile=vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file read"));
  let stderr="",largest=0;const stdout=vi.fn(async()=>{});
  expect(await createPandocCommand().execute({command:"pandoc",args:["-fjson","-tjson","-L","/filter.lua"],cwd:"/",env:{},fs,signal:new AbortController().signal,stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:stdout},stderr:{async write(bytes){largest=Math.max(largest,bytes.length);stderr+=new TextDecoder().decode(bytes);}}})).toEqual({exitCode:4});
  expect(stderr).toBe("E_AST: "+"x".repeat(17003)+"\n");expect(largest).toBeLessThanOrEqual(8192);
  expect(stdout).not.toHaveBeenCalled();expect(readFile).not.toHaveBeenCalled();expect((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{name:"filter.lua",type:"file"}]);
});

it("preserves Lua source locations in streamed and buffered error messages",async()=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("local x=1\nerror('broken')");}});
  try {
    await expect(filters.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toMatchObject({message:'[string "/filter.lua"]:2: broken'});
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it("cancels a public retained callback and retires all backing storage",async()=>{
  const fs=createMemoryFuseFileSystem(),controller=new AbortController(),context=new ExecutionContext("convert",{signal:controller.signal,workingFiles:{fs,directory:"/",cacheBytes:16384}});
  let scheduled=false;const bound=context.bound.bind(context);
  vi.spyOn(context,"bound").mockImplementation((key,value)=>{bound(key,value);if(key==="depth" && !scheduled){scheduled=true;setTimeout(()=>controller.abort(),0);}});
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("function Str(el) while true do end end");}});
  try {
    await expect(filters.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:controller.signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toMatchObject({code:"E_CANCELLED"});
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it("cleans backing storage when an error consumer rejects",async()=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}}),failure=new Error("diagnostic destination failed");
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("error('broken',0)");},async onError(){throw failure;}});
  try {
    await expect(filters.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toBe(failure);
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it.each([
  ["function Str(","E_IO"],
  ["error('broken',0)","E_IO"],
  ["function Str(el) return io.open('host') end","E_IO"],
  ["function Str(el) return 123 end","E_AST"],
  ["return {Str=7}","E_AST"]
])("preserves legacy loader diagnostics in retained execution: %s",async(source,code)=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  const filters=createLuaFilterCapability(async()=>encoder.encode(source));
  try {
    await expect(filters.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toMatchObject({code});
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

it("preserves relative image targets in retained Lua HTML output",async()=>{
  const {convertToOutput}=await import("./index.js");
  const fs=createMemoryFuseFileSystem(),filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("function Image(el) return el end");}});
  const image={...document,blocks:[{t:"Para",c:[{t:"Image",c:[["",[],[]],[{t:"Str",c:"alt"}],["relative.png",""]]}]}]};
  let text="";
  await convertToOutput([{bytes:encoder.encode(JSON.stringify(image))}],{from:"json",to:"html",filters:[{kind:"lua",path:"/filter.lua"}]},{workingFiles:{fs,directory:"/",cacheBytes:16384},filters,output:{async write(bytes){text+=new TextDecoder().decode(bytes);},async close(){},async abort(){}}});
  expect(text).toContain('src="relative.png"');expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves original image directories for Lua resource writers",async()=>{
  const {convertToOutput}=await import("./index.js");
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/origin");await writeFuseFile(fs, "/origin/relative.png",new Uint8Array());
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode("function Image(el) return el end");}});
  const image={...document,blocks:[{t:"Para",c:[{t:"Image",c:[["",[],[]],[],["relative.png",""]]}]}]};
  const readFile=vi.fn(async()=>{throw new Error("stop before decode");});
  await expect(convertToOutput([{base:"/origin",bytes:encoder.encode(JSON.stringify(image))}],{from:"json",to:"rtf",filters:[{kind:"lua",path:"/filter.lua"}]},{workingFiles:{fs,directory:"/",cacheBytes:16384},filters,resourceFiles:{lstat:path=>statFusePath(fs, path, { followFinal: false }),readFile,mkdir:async path=>{await mkdirFusePath(fs, path);},writeFile:(path,bytes)=>writeFuseFile(fs, path,bytes)},output:{write:vi.fn(),close:vi.fn(),abort:vi.fn()}})).rejects.toBeDefined();
  expect(readFile).toHaveBeenCalledWith("/origin/relative.png",expect.anything());
  expect((await readFuseDirectory(fs, "/")).map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }))).toEqual([{name:"origin",type:"directory"}]);
});

it.each([["1.0","1.0"],["1/3","0.33333333333333"]])("preserves numeric Lua error formatting: %s",async(value,message)=>{
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  const filters=createLuaFilterCapability({readStream:async function*(){yield encoder.encode(`error(${value})`);}});
  try {
    await expect(filters.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path:"/filter.lua"},Object.assign(context,{to:"json"}))).rejects.toMatchObject({message});
  } finally {await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});


it.each([false,true].flatMap(asynchronous=>[false,true].map(cleanupFails=>({asynchronous,cleanupFails}))))("closes a retained reader cancelled by its factory without pulling ($asynchronous, cleanup failure $cleanupFails)",async({asynchronous,cleanupFails})=>{
  const {convertToOutput}=await import("./index.js");
  const fs=createMemoryFuseFileSystem(),controller=new AbortController();
  const next=vi.fn(()=>({done:false as const,value:encoder.encode("return {}")}));
  const close=vi.fn(()=>{if(cleanupFails)throw new Error("cleanup failed");return {done:true as const,value:undefined};});
  const filters=createLuaFilterCapability({readStream(){
    controller.abort();
    return asynchronous
      ? {[Symbol.asyncIterator](){return {async next(){return next();},async return(){return close();}};}}
      : {[Symbol.iterator](){return {next,return:close};}};
  }});
  const write=vi.fn();
  await expect(convertToOutput([{bytes:encoder.encode(JSON.stringify(document))}],{from:"json",to:"plain",filters:[{kind:"lua",path:"/filter.lua"}]},{signal:controller.signal,workingFiles:{fs,directory:"/",cacheBytes:16384},filters,output:{write,async close(){},async abort(){}}})).rejects.toMatchObject({code:"E_CANCELLED"});
  expect(next).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("encodes long Lua source names with bounded scratch and intact Unicode",async()=>{
  const path="@"+"x".repeat(4094)+"😀"+"y".repeat(4096)+"tail.lua";
  const expected="..."+new TextDecoder().decode(encoder.encode(path).slice(-57))+":1: boom";
  const fs=createMemoryFuseFileSystem(),context=new ExecutionContext("convert",{workingFiles:{fs,directory:"/",cacheBytes:16384}});
  const readStream=vi.fn(async function*(){yield encoder.encode("error('boom')");});
  const capability=createLuaFilterCapability({readStream});
  const encode=TextEncoder.prototype.encode,sourceChunks:Uint8Array[]=[];
  let sourceStarted=false,sourceEnded=false;
  const bounded=vi.spyOn(TextEncoder.prototype,"encode").mockImplementation(function(this:TextEncoder,text=""){
    if(text.length>4096)throw new Error("Unbounded UTF-8 source name allocation");
    const bytes=encode.call(this,text);
    if(text.startsWith("@xxx"))sourceStarted=true;
    if(sourceStarted && !sourceEnded)sourceChunks.push(bytes);
    if(text.endsWith("tail.lua"))sourceEnded=true;
    return bytes;
  });
  try {
    await expect(capability.applyJsonStream!({stdin:(async function*(){yield encoder.encode(JSON.stringify(document));})(),stdout:{write:vi.fn()},signal:new AbortController().signal},{kind:"lua",path},Object.assign(context,{to:"json"}))).rejects.toMatchObject({code:"E_AST",message:expected});
    expect(readStream).toHaveBeenCalledWith(path,expect.anything());
    const decoder=new TextDecoder("utf-8",{fatal:true});
    expect(sourceChunks.map(bytes=>decoder.decode(bytes,{stream:true})).join("")+decoder.decode()).toBe(path);
  } finally {bounded.mockRestore();await context.close();expect(await readFuseDirectory(fs, "/")).toEqual([]);}
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));

it("runs the recorded Pandoc coroutine filter through the command stream",async()=>{
  const {createPandocCommand}=await import("./command.js");
  const fs=createMemoryFuseFileSystem();
  await writeFuseFile(fs,"/filter.lua",encoder.encode("local function audit() local c=coroutine.create(function()coroutine.yield('one');return 'two'end); local a,b=coroutine.resume(c);local x,y=coroutine.resume(c);return tostring(a)..':'..b..':'..tostring(x)..':'..y end\nfunction Str(el) return pandoc.Str(tostring(audit())) end"));
  let stdout="",stderr="";
  const result=await createPandocCommand().execute({command:"pandoc",args:["-f","markdown","-t","plain","--lua-filter","/filter.lua"],cwd:"/",env:{},fs,signal:new AbortController().signal,stdin:(async function*(){yield encoder.encode("input\n");})(),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  expect({code:result.exitCode,stdout,stderr}).toEqual({code:0,stdout:"true:one:true:two\n",stderr:""});
});
