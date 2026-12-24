import {expect,it,vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {ExecutionContext} from "./execution.js";
import {LuaStorage} from "./lua-storage.js";
import {LuaProgram} from "./lua-program.js";
import {LuaFrames} from "./lua-frames.js";
import {LuaMachine,type LuaNative,type LuaArguments,type LuaNativeContext} from "./lua-machine.js";
import {LuaStringLibrary} from "./lua-string-library.js";
import {LuaTable} from "./lua-table.js";
import {LuaUtf8} from "./lua-utf8.js";
import {LuaMath} from "./lua-math.js";
import {LuaBase} from "./lua-base.js";
import {LuaLexer} from "./lua-lexer.js";
import {LuaSyntax} from "./lua-syntax.js";
import {LuaParser} from "./lua-parser.js";
import {LuaCompiler} from "./lua-compiler.js";
import {PandocError} from "./errors.js";

async function execute(source: string,options: {string?:boolean;pages?:number;table?:boolean;signal?: AbortSignal;work?:number; beforeRun?():void;
  native?(heap: LuaStorage,prototype: number,args: LuaArguments,context: LuaNativeContext):ReturnType<LuaNative>}={}):Promise<unknown[]> {
  const fs=createMemoryFuseFileSystem(), execution=new ExecutionContext("convert",{...(options.signal?{signal:options.signal}:{}),...(options.work===undefined?{}:{limits:{work:options.work}})});
  const storage=new PagedStorage({fs,cwd:"/",env:{},signal:options.signal ?? new AbortController().signal},options.pages ?? (options.table?64:1));
  const cooperate=(units?:number)=>execution.cooperate(units), heap=new LuaStorage(storage,cooperate), program=new LuaProgram(storage,heap,cooperate);
  const syntax=new LuaSyntax(heap), lexer=new LuaLexer((async function*(){yield new TextEncoder().encode(source);})(),heap,cooperate);
  try {
    const root=await new LuaParser(lexer,syntax).parse(), prototype=await new LuaCompiler(heap,program,syntax).compile(root);
    const base=new LuaBase(heap), environment=await heap.table(); await base.install(environment);
    const math=new LuaMath(heap); await math.install(environment);
    const utf8=new LuaUtf8(heap); await utf8.install(environment);
    if(options.native) await heap.set(environment,await heap.string([new TextEncoder().encode("host")]),await heap.closure(-1000,[]));
    const table=new LuaTable(heap);
    const strings=new LuaStringLibrary(heap,cooperate);
    const machine=new LuaMachine(program,new LuaFrames(storage,heap,cooperate),heap,cooperate,(prototype,args,context)=>
      prototype===-1000 && options.native?options.native(heap,prototype,args,context):prototype<=-200 && prototype>-300?math.invoke(prototype,args,context):prototype<=-300 && prototype>-400?utf8.invoke(prototype,args):prototype<=-400 && prototype>-500?table.invoke(prototype,args):prototype<=-500 && prototype>-600?strings.invoke(prototype,args):base.invoke(prototype,args,context));
    if(options.string) await strings.install(environment,program,machine);
    if(options.table) await table.install(environment,program,machine);
    const closure=await heap.closure(prototype,[await heap.cell(environment)]);
    options.beforeRun?.();
    const result=await machine.run(closure,[]), values:unknown[]=[];
    for(let i=0;i<result.count;i++) {
      const value=await heap.get(result.values,i);
      if(typeof value==="object" && value.kind==="string") {
        const decoder=new TextDecoder(); let text="";
        for await(const bytes of heap.bytes(value)) text+=decoder.decode(bytes,{stream:true});
        values.push(text+decoder.decode());
      } else values.push(value);
    }
    return values;
  } finally {await lexer.close(); await storage.close(); await execution.close(); expect(await readFuseDirectory(fs, "/")).toEqual([]);}
}


it("resumes native callbacks with backed local state, original arguments and nil result slots",async()=>{
  const result=await execute("local function f(x) return x,nil,3,nil end; return host(f,7)",{native:async(heap,_prototype,args,context)=>{
    if(context.continuation===0) {
      await heap.set(context.state,0,await args.get(1));
      return {call:{callee:await args.get(0),args:[await args.get(1)]},continuation:1};
    }
    expect(context.results.count).toBe(4);
    expect(await args.get(1)).toEqual(await heap.get(context.state,0));
    return (async function*(){for(let i=0;i<context.results.count;i++) yield await context.results.get(i);})();
  }});
  expect(result).toEqual([{kind:"integer",value:7n},undefined,{kind:"integer",value:3n},undefined]);
});
it("does not retain native JavaScript activations across recursive Lua callbacks",async()=>{
  let active=0,maximum=0;
  const result=await execute("local function f(n) if n==0 then return 0 end; return host(f,n-1) end; return f(64)",{
    native:async(heap,_prototype,args,context)=>{
      active++; maximum=Math.max(maximum,active);
      try {
        if(context.continuation===0) {
          await heap.set(context.state,0,await args.get(1));
          return {call:{callee:await args.get(0),args:[await args.get(1)]},continuation:1};
        }
        const result=await context.results.get(0), saved=await heap.get(context.state,0);
        expect(result).toEqual(saved);
        return [{kind:"integer",value:(result as {value:bigint}).value+1n}];
      } finally {active--;}
    }
  });
  expect(result).toEqual([{kind:"integer",value:64n}]); expect(maximum).toBe(1);
});

// Recorded Lua values preserve integer tags, nil slots and numeric edge values.
it.each([
  ["return tostring(nil),tostring(false),tostring(7),tostring(7.0),_VERSION,rawequal(_G,_G)", [ 'nil', 'false', '7', '7.0', 'Lua 5.3', true ]],
  ["local t=setmetatable({}, {__tostring=function() return 'custom' end}); return tostring(t)", [ 'custom' ]],
  ["local t=setmetatable({}, {__tostring=function() return 17 end}); return tostring(t)", [ '17' ]],
  ["local t=setmetatable({}, {__tostring=function() return tostring(setmetatable({}, {__tostring=function() return 'nested' end})) end}); return tostring(t)", [ 'nested' ]],
  ["local sum=0; for k,v in pairs({a=2,b=3}) do sum=sum+v end; return sum", [ { kind: 'integer', value: 5n } ]],
  ["local f,s,k=pairs(nil); return rawequal(f,next),s,k", [ true, undefined, undefined ]],
  ["local t=setmetatable({}, {__pairs=function(self) return function(_,k) if not k then return 'a',7 end end,self,nil,99 end}); local sum=0; for k,v in pairs(t) do sum=sum+v end; return sum", [ { kind: 'integer', value: 7n } ]],
  ["local n=0; local t=setmetatable({}, {__index=function(_,k) if k<4 then return k*2 end end}); for i,v in ipairs(t) do n=n+i+v end; return n", [ { kind: 'integer', value: 18n } ]],
  ["local n=0; for i,v in ipairs({1,2,nil,4}) do n=n+v end; return n", [ { kind: 'integer', value: 3n } ]],
  ["return select('#',1,nil,3,nil),select('#suffix',7,8),select(2,1,nil,3,nil)", [ { kind: 'integer', value: 4n }, { kind: 'integer', value: 2n }, undefined, { kind: 'integer', value: 3n }, undefined ]],
  ["return select(-2,1,nil,3,nil)", [ { kind: 'integer', value: 3n }, undefined ]],
  ["return assert(1,nil,3,nil)", [ { kind: 'integer', value: 1n }, undefined, { kind: 'integer', value: 3n }, undefined ]],
  ["return tonumber('17'),tonumber('1.5'),tonumber('0xff'),tonumber('bad'),tonumber(false),tonumber(nil),tonumber(3.0)", [ { kind: 'integer', value: 17n }, 1.5, { kind: 'integer', value: 255n }, undefined, undefined, undefined, 3 ]],
  ["return tonumber('  -ff ',16),tonumber('11z',2),tonumber('0x10',16),tonumber('000',2),tonumber('000a',10)", [ { kind: 'integer', value: -255n }, { kind: 'integer', value: 3n }, undefined, { kind: 'integer', value: 0n }, undefined ]],
  ["return tonumber('4294967297',10),tonumber('9007199254740993',10),tonumber('zzz',36),tonumber('11x!',2)", [ { kind: 'integer', value: 4294967297n }, { kind: 'integer', value: 9007199254740993n }, { kind: 'integer', value: 46655n }, undefined ]]
] as const)("matches enabled base-library semantics: %s",async (source,expected)=>{expect(await execute(source)).toEqual(expected);});

it.each(["select(0,1)","tonumber('10',1)","tonumber(10,2)","tostring(setmetatable({}, {__tostring=function() return {} end}))"])
("rejects invalid base-library arguments: %s",async source=>{await expect(execute(source)).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return pcall(function() error('audit',0) end)", [false,"audit"]],
  ["return pcall(error,'audit',0)", [false,"audit"]],
  ["return pcall(assert,false,false)", [false,false]],
  ["return pcall(function(...) return ... end,7,nil,3,nil)", [true,{kind:"integer",value:7n},undefined,{kind:"integer",value:3n},undefined]],
  ["return pcall(function() end)", [true]],
  ["local t={}; local ok,value=pcall(function() error(t,0) end); return ok,value==t", [false,true]],
  ["return pcall(function() error(nil,0) end)", [false,undefined]],
  ["return pcall(function() return pcall(function() error('nested',0) end) end)", [true,false,"nested"]],
  ["local ok=pcall(function() error('first',0) end); return ok,pcall(function() return 'next' end)", [false,true,"next"]],
  ["local saved;local ok=pcall(function() local x='kept'; saved=function() return x end; error('stop',0) end); return ok,saved()", [false,"kept"]],
] as const)("protects explicit Lua errors and preserves call results: %s",async(source,expected)=>{
  expect(await execute(source)).toEqual(expected);
});

it.each(["E_CANCELLED","E_LIMIT","E_CAPABILITY","E_IO","E_AST"] as const)("does not catch host %s failures",async code=>{
  const failure=new PandocError(code,"convert","host failure");
  await expect(execute("return pcall(function() return host() end)",{native(){throw failure;}})).rejects.toBe(failure);
});

it("cancels a protected Lua loop",async()=>{
  const controller=new AbortController(); let timer:ReturnType<typeof setTimeout>|undefined;
  try {await expect(execute("return pcall(function() while true do end end)",{
    signal:controller.signal,beforeRun(){timer=setTimeout(()=>controller.abort(),0);}
  })).rejects.toMatchObject({code:"E_CANCELLED"});} finally {clearTimeout(timer);}
});
it("exhausts the work budget inside a protected Lua loop",async()=>{
  await expect(execute("return pcall(function() while true do end end)",{work:10000})).rejects.toMatchObject({code:"E_LIMIT"});
});

it("keeps the public filter's disabled base operations unavailable",async()=>{
  expect(await execute("return type(pcall),type(xpcall),type(load),type(loadfile),type(dofile),type(print),type(collectgarbage)"))
    .toEqual(["function","nil","nil","nil","nil","nil","nil"]);
});
it("cancels inside a Lua callback requested by a native operation and cleans backing storage",async()=>{
  const controller=new AbortController(); let timer:ReturnType<typeof setTimeout>|undefined;
  try {await expect(execute("return tostring(setmetatable({}, {__tostring=function() while true do end end}))",{
    signal:controller.signal,beforeRun(){timer=setTimeout(()=>controller.abort(),0);}
  })).rejects.toMatchObject({code:"E_CANCELLED"});} finally {clearTimeout(timer);}
});

it("keeps callback results stable while a native operation streams a longer output",async()=>{
  const result=await execute("return host(function() return 1,nil,3 end)",{native:async(heap,_prototype,args,context)=>{
    if(context.continuation===0) return {call:{callee:await args.get(0),args:[]},continuation:1};
    return (async function*(){
      yield await heap.string([new TextEncoder().encode("prefix")]);
      for(let i=0;i<context.results.count;i++) yield await context.results.get(i);
    })();
  }});
  expect(result).toEqual(["prefix",{kind:"integer",value:1n},undefined,{kind:"integer",value:3n}]);
});

it.each(["call","values"])("normalizes cancellation when a native handler returns %s",async form=>{
  const controller=new AbortController();
  await expect(execute("return host(function() return 1 end)",{signal:controller.signal,native:async(_heap,_prototype,args)=>{
    const callee=await args.get(0); controller.abort();
    return form==="call"?{call:{callee,args:[]},continuation:1}:[];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});
it.each(["rawset({},nil,1)","rawset({},0/0,1)","next({},'missing')"])
("reports invalid table keys as Lua errors: %s",async source=>{
  await expect(execute(source)).rejects.toMatchObject({code:"E_AST"});
});


it.each([
  ["return math.pi,math.huge,math.mininteger,math.maxinteger", [ 3.141592653589793, Infinity, { kind: 'integer', value: -9223372036854775808n }, { kind: 'integer', value: 9223372036854775807n } ]],
  ["return math.abs(-7),math.abs(-7.0),math.abs(-2147483648),math.floor(2.7),math.ceil(-2.7),math.floor(1e30)", [ { kind: 'integer', value: 7n }, 7, {kind:'integer',value:2147483648n}, { kind: 'integer', value: 2n }, { kind: 'integer', value: -2n }, 1e+30 ]],
  ["return math.sin(1),math.cos(1),math.tan(1),math.asin(.5),math.acos(.5),math.atan(1),math.atan(1,2)", [ 0.8414709848078965, 0.5403023058681398, 1.5574077246549023, 0.5235987755982989, 1.0471975511965979, 0.7853981633974483, 0.4636476090008061 ]],
  ["return math.sqrt(2),math.exp(2),math.log(8,2),math.log(100,10),math.log(7,3),math.log(2),math.deg(1),math.rad(90)", [ 1.4142135623730951, 7.38905609893065, 3, 2, 1.7712437491614224, 0.6931471805599453, 57.29577951308232, 1.5707963267948966 ]],
  ["return math.fmod(-7,3),math.fmod(-7.0,3),math.modf(-3.25)", [ { kind: 'integer', value: -1n }, -1, { kind: 'integer', value: -3n }, -0.25 ]],
  ["return math.modf(math.huge)", [ Infinity, 0 ]],
  ["return math.modf(7)", [ { kind: 'integer', value: 7n }, 0 ]],
  ["return math.tointeger('7'),math.tointeger(7.5),math.tointeger(false),math.tointeger(nil),math.type(7),math.type(7.0),math.type('7'),math.ult(-1,0),math.ult(0,-1)", [ { kind: 'integer', value: 7n }, undefined, undefined, undefined, 'integer', 'float', undefined, false, true ]],
  ["return math.min(3,2.0,2),math.max(2.0,2,1),math.min('b','a'),math.max('a','b')", [ 2, 2, 'a', 'b' ]],
  ["local mt={__lt=function(a,b) return a.x<b.x end}; local a=setmetatable({x=3},mt); local b=setmetatable({x=1},mt); local c=setmetatable({x=5},mt); return math.min(a,b,c).x,math.max(a,b,c).x", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 5n } ]],
  ["local mt={__lt=function(a,b) return math.min(a.x,b.x)==a.x end}; return math.min(setmetatable({x=3},mt),setmetatable({x=1},mt)).x", [ { kind: 'integer', value: 1n } ]],
  ["math.randomseed(17); return math.random(),math.random(10),math.random(-10,10)", [ 0.5051373243331909, { kind: 'integer', value: 3n }, { kind: 'integer', value: -10n } ]],
  ["math.randomseed(0); return math.random(),math.random(1)", [ 0.1757413148880005, { kind: 'integer', value: 1n } ]],
  ["return math.abs('7'),math.ceil('7.5'),math.tointeger('2147483648')", [ 7, { kind: 'integer', value: 8n }, {kind:'integer',value:2147483648n} ]]
] as const)("preserves retained math library behavior: %s",async (source,expected)=>{expect(await execute(source)).toEqual(expected);});
it.each(["math.min()","math.max()","math.type()","math.tointeger()","math.fmod(1,0)","math.ult(1.5,2)","math.random(0)","math.random(math.mininteger,math.maxinteger)","math.random(1,2,3)"])("reports math argument errors: %s",async source=>{await expect(execute(source)).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return math.abs(-0.0),math.ceil(-0.25),math.floor(0/0),math.ceil(-math.huge),math.modf(0/0)", [ 0, { kind: 'integer', value: -0n }, NaN, -Infinity, NaN, NaN ]],
  ["local z=math.ceil(-0.25); local t={[z]=17}; return 1/z,1/math.tointeger(z),1/math.abs(z),t[0],math.type(z)", [ Infinity, Infinity, Infinity, { kind: 'integer', value: 17n }, 'integer' ]],
  ["return math.fmod(1.0,0),math.fmod(-2147483648,-1),math.tointeger(math.huge),math.tointeger('bad')", [ NaN, {kind:'integer',value:0n}, undefined, undefined ]],
  ["return math.min(0/0,2),math.max(2,0/0),math.max(2,2.0),math.min(2,2.0)", [ NaN, { kind: 'integer', value: 2n }, { kind: 'integer', value: 2n }, { kind: 'integer', value: 2n } ]],
  ["local mt={__lt=function() return 0 end}; local a=setmetatable({x=1},mt); local b=setmetatable({x=2},mt); return math.min(a,b).x", [ { kind: 'integer', value: 2n } ]],
  ["math.randomseed(17.75); return math.random(),math.random(-2147483648,-2147483648)", [ 0.5051373243331909, { kind: 'integer', value: -2147483648n } ]]
] as const)("preserves math numeric and comparator edge behavior: %s",async (source,expected)=>{expect(await execute(source)).toEqual(expected);});
it("cancels a suspended math comparator and cleans up caller storage",async()=>{
  const controller=new AbortController();
  await expect(execute("local mt={__lt=function() while true do end end}; return math.min(setmetatable({},mt),setmetatable({},mt))",{
    signal:controller.signal,beforeRun(){setTimeout(()=>controller.abort(),0);}
  })).rejects.toMatchObject({code:"E_CANCELLED"});
});
it("scans variadic math arguments through backed frames with a single cache page",async()=>{
  const source=`return math.min(${Array.from({length:180},(_,i)=>180-i).join(",")})`;
  expect(await execute(source)).toEqual([ { kind: 'integer', value: 1n } ]);
});


it.each([
  ["return utf8.char(),utf8.char(65,8364,128512),utf8.len('a€😀'),utf8.codepoint('a€😀',1,-1)", [ '', 'A€😀', { kind: 'integer', value: 3n }, { kind: 'integer', value: 97n }, { kind: 'integer', value: 8364n }, { kind: 'integer', value: 128512n } ]],
  ["return utf8.len('a€😀',2,2),utf8.len('abc',4),utf8.len('abc',2,0),utf8.codepoint('abc',4,3)", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 0n } ]],
  ["return utf8.codepoint(123,1,-1),utf8.len(123),utf8.codepoint('€',1,1)", [ { kind: 'integer', value: 49n }, { kind: 'integer', value: 3n }, { kind: 'integer', value: 8364n } ]],
  ["return utf8.codepoint(utf8.char(55296)),utf8.codepoint(utf8.char(1114111))", [ { kind: 'integer', value: 55296n }, { kind: 'integer', value: 1114111n } ]],
  ["return utf8.offset('a€😀',1),utf8.offset('a€😀',2),utf8.offset('a€😀',3),utf8.offset('a€😀',4),utf8.offset('a€😀',5)", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 2n }, { kind: 'integer', value: 5n }, { kind: 'integer', value: 9n }, undefined ]],
  ["return utf8.offset('a€😀',-1),utf8.offset('a€😀',-2),utf8.offset('a€😀',-3),utf8.offset('a€😀',-4),utf8.offset('a€😀',0,3)", [ { kind: 'integer', value: 5n }, { kind: 'integer', value: 2n }, { kind: 'integer', value: 1n }, undefined, { kind: 'integer', value: 2n } ]],
  ["return utf8.offset('',0),utf8.offset('',1),utf8.offset('',-1),utf8.offset('abc',1,-1)", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 1n }, undefined, { kind: 'integer', value: 3n } ]],
  ["local text=''; for i,c in utf8.codes('a€😀') do text=text..i..':'..c..';' end; return text", [ '1:97;2:8364;5:128512;' ]],
  ["local f,s,i=utf8.codes('abc'); return f(s,'bad')", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 97n } ]],
  ["return utf8.len('a\\255b')", [ undefined, { kind: 'integer', value: 2n } ]],
  ["return utf8.len('\\192\\128'),utf8.len('\\244\\144\\128\\128')", [ undefined, undefined, { kind: 'integer', value: 1n } ]],
  ["return utf8.len('a\\128'),utf8.charpattern", [ undefined, '[\x00-\x7F�-�][�-�]*' ]]
] as const)("preserves retained UTF-8 semantics: %s",async (source,expected)=>{expect(await execute(source)).toEqual(expected);});
it.each([
  "utf8.char(-1)","utf8.char(1114112)","utf8.char(1.5)","utf8.len('a',0)","utf8.len('a',1,2)",
  "utf8.codepoint('a',0)","utf8.codepoint('a',1,2)","utf8.codepoint('\\255')",
  "utf8.offset('€',1,2)","utf8.offset('a',1,0)","for i,c in utf8.codes('a\\128') do end"
])("reports UTF-8 errors: %s",async source=>{await expect(execute(source)).rejects.toMatchObject({code:"E_AST"});});


it("reads UTF-8 across backing pages without copying its input string",async()=>{
  const text="a".repeat(8191)+"€😀";
  const result=await execute("local s=host(); local f,state=utf8.codes(s); local p,c=f(state,8191); return utf8.len(s),utf8.offset(s,-1),utf8.codepoint(s,8192,8192),p,c",{native:async heap=>{
    const value=await heap.string([new TextEncoder().encode(text)]);
    vi.spyOn(heap,"string").mockRejectedValue(new Error("Unexpected string copy"));
    return [value];
  }});
  expect(result).toEqual([8193,8195,8364,8192,8364].map(value=>({kind:"integer",value:BigInt(value)})));
});

it("cancels while scanning UTF-8 bytes and cleans up indexed storage",async()=>{
  const controller=new AbortController();
  await expect(execute("return utf8.len(host())",{signal:controller.signal,native:async heap=>{
    const value=await heap.string([new Uint8Array(32768).fill(65)]),read=heap.readBytes.bind(heap);
    let scheduled=false;
    vi.spyOn(heap,"readBytes").mockImplementation(async(...args)=>{
      const result=await read(...args);
      if(!scheduled) {scheduled=true;setTimeout(()=>controller.abort(),0);}
      return result;
    });
    return [value];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});


it.each([
  ["local t=table.pack(1,nil,3,nil); return t.n,table.unpack(t,1,t.n)", [ { kind: 'integer', value: 4n }, { kind: 'integer', value: 1n }, undefined, { kind: 'integer', value: 3n }, undefined ]],
  ["local t={1,2,3}; table.insert(t,2,7); table.insert(t,9); local x=table.remove(t,3); return x,table.concat(t,':')", [ { kind: 'integer', value: 2n }, '1:7:3:9' ]],
  ["local t={}; return table.remove(t),table.concat(t),select('#',table.unpack(t))", [ undefined, '', { kind: 'integer', value: 0n } ]],
  ["local t={1,2}; return table.remove(t,3),t[1],t[2]", [ undefined, { kind: 'integer', value: 1n }, { kind: 'integer', value: 2n } ]],
  ["local t={1,2,3,4}; table.move(t,1,3,2); return table.concat(t,':')", [ '1:1:2:3' ]],
  ["local t={1,2,3,4}; table.move(t,2,4,1); return table.concat(t,':')", [ '2:3:4:4' ]],
  ["local t={1,2,3}; local u={}; return rawequal(table.move(t,2,3,1,u),u),table.concat(u,':')", [ true, '2:3' ]],
  ["return table.concat({1,2.0,3},7,2,3),table.concat({},nil,2,1)", [ '2.073', '' ]],
  ["local t={5,3,1,4,2,2}; table.sort(t); return table.concat(t,':')", [ '1:2:2:3:4:5' ]],
  ["local t={5,3,1,4,2}; table.sort(t,function(a,b) return a>b end); return table.concat(t,':')", [ '5:4:3:2:1' ]],
  ["local t={{x=3},{x=1},{x=2}}; local mt={__lt=function(a,b) return a.x<b.x end}; for _,v in ipairs(t) do setmetatable(v,mt) end; table.sort(t); return t[1].x,t[2].x,t[3].x", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 2n }, { kind: 'integer', value: 3n } ]],
  ["local values={3,1,2}; local events=''; local t=setmetatable({}, {__len=function() events=events..'L'; return 3 end,__index=function(_,i) events=events..'R'..i; return values[i] end,__newindex=function(_,i,v) events=events..'W'..i; values[i]=v end}); table.insert(t,2,7); return events,table.concat(values,':')", [ 'LR3W4R2W3W2', '3:7:1:2' ]],
  ["local values={3,1,2}; local events=''; local t=setmetatable({}, {__len=function() events=events..'L'; return 3 end,__index=function(_,i) events=events..'R'..i; return values[i] end,__newindex=function(_,i,v) events=events..'W'..i; values[i]=v end}); table.remove(t,2); return events,table.concat(values,':')", [ 'LR2R3W2W3', '3:2' ]],
  ["local t=setmetatable({}, {__len=function() return 3 end,__index=function(_,i) return i*2 end}); return table.unpack(t)", [ { kind: 'integer', value: 2n }, { kind: 'integer', value: 4n }, { kind: 'integer', value: 6n } ]],
  ["local t=setmetatable({}, {__len=function() return 3 end,__index=function(_,i) return i*2 end}); return table.concat(t,':')", [ '2:4:6' ]],
  ["local t={}; table.sort(t,false); return select('#',table.sort(t))", [ { kind: 'integer', value: 0n } ]],
  ["local insert=table.insert; type=nil; math=nil; select=nil; table=nil; local t={1}; insert(t,2); return t[2]", [ { kind: 'integer', value: 2n } ]]
] as const)("preserves retained table library behavior: %s",async (source,expected)=>{expect(await execute(source,{table:true})).toEqual(expected);});
it.each(["table.insert({},1,2,3)","table.insert({},0,1)","table.remove({1},0)","table.concat({true})","table.sort({1,2},false)","table.move({},-2147483648,0,1)","table.move({},1,2,2147483647)"])("reports table errors: %s",async source=>{await expect(execute(source,{table:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["local key,value; local t=setmetatable({}, {__len=function() return 2147483646 end,__index=function() error('unexpected read') end,__newindex=function(_,k,v) key=k; value=v end}); table.insert(t,2147483647,9); return key,value", [ { kind: 'integer', value: 2147483647n }, { kind: 'integer', value: 9n } ]],
  ["local values={4,1,5,2,3}; local events=''; local t=setmetatable({}, {__len=function() events=events..'L'; return 5 end,__index=function(_,i) events=events..'R'..i..';'; return values[i] end,__newindex=function(_,i,v) events=events..'W'..i..';'; values[i]=v end}); table.sort(t,function(a,b) events=events..'C'..a..','..b..';'; return a<b end); return events,table.concat(values,':')", [ 'LR1;R5;C3,4;W1;W5;R3;R1;C5,3;R5;C4,5;W3;W5;R3;R4;W3;W4;R2;C1,4;R3;C2,4;R4;C4,4;R3;C4,2;W4;W4;R1;R3;C2,3;W1;W3;R2;R1;C1,2;W2;W1;', '1:2:3:4:5' ]],
  ["local values={1,2,3,4}; local events=''; local mt={__eq=function() events=events..'E'; return true end,__index=function(_,i) events=events..'R'..i; return values[i] end,__newindex=function(_,i,v) events=events..'W'..i; values[i]=v end}; local a=setmetatable({},mt); local b=setmetatable({},mt); table.move(a,1,3,2,b); return events,table.concat(values,':')", [ 'ER3W4R2W3R1W2', '1:1:2:3' ]],
  ["local events=''; local t=setmetatable({}, {__len=function() events=events..'L'; return 7 end,__index=function(_,i) events=events..'R'..i; return i end}); local a,b=table.unpack(t,2,3); return events,a,b", [ 'LR2R3', { kind: 'integer', value: 2n }, { kind: 'integer', value: 3n } ]],
  ["local t={1,1,1,1,1,1,1}; table.sort(t); return table.concat(t,':')", [ '1:1:1:1:1:1:1' ]]
] as const)("preserves table bounds and callback order: %s",async (source,expected)=>{expect(await execute(source,{table:true})).toEqual(expected);});
it("runs table callbacks and streamed results with a single backing cache page",async()=>{
  const source="local t={5,2,4,1,3}; table.sort(t,function(a,b) return a<b end); local p=table.pack(table.unpack(t)); return p.n,table.concat(p,':')";
  expect(await execute(source,{table:true,pages:1})).toEqual([ { kind: 'integer', value: 5n }, '1:2:3:4:5' ]);
});
it("cancels inside a table comparator and cleans up caller storage",async()=>{
  const controller=new AbortController();
  await expect(execute("table.sort({2,1},function() while true do end end)",{table:true,signal:controller.signal,
    beforeRun(){setTimeout(()=>controller.abort(),0);}})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it.each([
  ["local t={}; for i=1,31 do t[i]=(i*17)%31 end; table.sort(t); return table.concat(t,':')", [ '0:1:2:3:4:5:6:7:8:9:10:11:12:13:14:15:16:17:18:19:20:21:22:23:24:25:26:27:28:29:30' ]],
  ["local t={4,1,3,2}; table.sort(t,function(a,b) local u={b,a}; table.sort(u); return a<b end); return table.concat(t,':')", [ '1:2:3:4' ]],
  ["return select('#',table.unpack('abc',2,1))", [ { kind: 'integer', value: 0n } ]],
  ["local t={[0]=7}; return table.remove(t),t[0]", [ { kind: 'integer', value: 7n }, undefined ]],
  ["local t={}; table.move(t,2,1,2147483647); table.insert(t,nil); return select('#',table.unpack(t))", [ { kind: 'integer', value: 0n } ]]
] as const)("preserves table recursion and empty ranges: %s",async (source,expected)=>{expect(await execute(source,{table:true})).toEqual(expected);});
it("rejects an inconsistent table comparator",async()=>{
  await expect(execute("table.sort({1,2,3,4,5},function() return true end)",{table:true})).rejects.toMatchObject({code:"E_AST"});
});

it("streams table unpack results beyond fixed registers while retaining nil slots",async()=>{
  const source="local t={}; for i=1,260 do if i~=19 then t[i]=i end end; local p=table.pack(table.unpack(t,1,260)); return p.n,p[19],p[260]";
  expect(await execute(source,{table:true})).toEqual([ { kind: 'integer', value: 260n }, undefined, { kind: 'integer', value: 260n } ]);
});


it.each([
  ["return string.len('a€'),string.len(123),string.char(),string.byte('abc',1,-1)", [ { kind: 'integer', value: 4n }, { kind: 'integer', value: 3n }, '', { kind: 'integer', value: 97n }, { kind: 'integer', value: 98n }, { kind: 'integer', value: 99n } ]],
  ["return string.byte(string.char(0,127,128,255),1,-1)", [ { kind: 'integer', value: 0n }, { kind: 'integer', value: 127n }, { kind: 'integer', value: 128n }, { kind: 'integer', value: 255n } ]],
  ["return string.sub('abcdef',2,4),string.sub('abcdef',-3),string.sub('abc',-99,99),string.sub('abc',3,1)", [ 'bcd', 'def', 'abc', '' ]],
  ["return string.sub('abc',0,0),string.sub('abc',99),string.sub('abc',1,-99)", [ '', '', '' ]],
  ["return string.byte('abc'),string.byte('abc',-1),string.byte('abc',0),string.byte('abc',-99),select('#',string.byte('abc',2,1))", [ { kind: 'integer', value: 97n }, { kind: 'integer', value: 99n }, undefined, undefined, { kind: 'integer', value: 0n } ]],
  ["return string.upper('aZä'),string.lower('AZÄ'),string.reverse('abcdef')", [ 'AZä', 'azÄ', 'fedcba' ]],
  ["return string.byte(string.reverse(string.char(0,128,255)),1,-1)", [ { kind: 'integer', value: 255n }, { kind: 'integer', value: 128n }, { kind: 'integer', value: 0n } ]],
  ["return string.rep('ab',3,':'),string.rep('x',0),string.rep('x',-1),string.rep('',3,':'),string.rep('',3)", [ 'ab:ab:ab', '', '', '::', '' ]],
  ["return string.sub(12345,2,4),string.rep(12,3,7),string.reverse(123),string.upper(123)", [ '234', '12712712', '321', '123' ]],
  ["return ('abc'):sub(2):upper(),('abc'):byte(2),rawequal(getmetatable('').__index,string),rawequal(getmetatable('a'),getmetatable('b'))", [ 'BC', { kind: 'integer', value: 98n }, true, true ]],
  ["getmetatable('').__index=function(s,k) return s..k end; return ('x').hello", [ 'xhello' ]],
  ["getmetatable('').__call=function(s,x) return s..x end; local s='a'; return s('b')", [ 'ab' ]],
  ["local saved; getmetatable('').__newindex=function(s,k,v) saved=s..k..v end; local s='a'; s.b='c'; return saved", [ 'abc' ]],
  ["getmetatable('').__tostring=function(s) return s..'!' end; return tostring('hi')", [ 'hi!' ]],
  ["getmetatable('').__metatable='locked'; return getmetatable('x')", [ 'locked' ]]
] as const)("preserves retained byte-string operations: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.char(-1)","string.char(256)","string.char(1.5)","string.sub('x')","string.len(false)","string.rep('x',1.5)","string.rep('x',0,true)","string.rep('x',2147483647,':')"])("reports byte-string argument errors: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["local mt=getmetatable(''); mt.__len=function() return 99 end; mt.__index=function(_,i) return i*2 end; return table.concat('abc',':'),table.unpack('abc')", [ '2:4:6', { kind: 'integer', value: 2n }, { kind: 'integer', value: 4n }, { kind: 'integer', value: 6n } ]],
  ["local values={3,1,2}; local mt=getmetatable(''); mt.__len=true; mt.__index=function(_,i) return values[i] end; mt.__newindex=function(_,i,v) values[i]=v end; table.sort('abc'); return table.concat(values,':')", [ '1:2:3' ]],
  ["local values={1,2}; local mt=getmetatable(''); mt.__index=function(_,i) return values[i] end; mt.__newindex=function(_,i,v) values[i]=v end; table.move('ab',1,2,2); return table.concat(values,':')", [ '1:1:2' ]]
] as const)("uses string metatable capabilities in table operations: %s",async (source,expected)=>{expect(await execute(source,{string:true,table:true})).toEqual(expected);});

it("reads byte-string results across chunk boundaries without changing input bytes",async()=>{
  const source="local s=host(); local r=string.reverse(s); return #r,string.byte(r,1),string.byte(r,8192),string.byte(r,8193),string.byte(r,-1),string.byte(s,1)";
  const length=17003;
  const result=await execute(source,{string:true,native:async heap=>{
    const value=await heap.string((async function*(){const chunk=new Uint8Array(137);for(let start=0;start<length;start+=chunk.length){const count=Math.min(chunk.length,length-start);for(let i=0;i<count;i++)chunk[i]=(start+i)%251;yield chunk.subarray(0,count);}})());
    const read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementation(async(value,start,count)=>{expect(count).toBeLessThanOrEqual(8192);return read(value,start,count);});
    return [value];
  }});
  expect(result).toEqual([length,(length-1)%251,(length-8192)%251,(length-8193)%251,0,0].map(value=>({kind:"integer",value:BigInt(value)})));
});
it("queries byte-string length and bytes without copying the retained input",async()=>{
  const result=await execute("local s=host(); return string.len(s),string.byte(s,2)",{string:true,native:async heap=>{
    const value=await heap.string([Uint8Array.of(65,66,67)]);
    vi.spyOn(heap,"string").mockRejectedValue(new Error("Unexpected input copy"));
    return [value];
  }});
  expect(result).toEqual([3,66].map(value=>({kind:"integer",value:BigInt(value)})));
});
it.each([
  ["local s=string.rep('ab',5000,':'); return #s,string.sub(s,8188,8200),string.sub(s,-7)", [ { kind: 'integer', value: 14999n }, 'ab:ab:ab:ab:a', 'b:ab:ab' ]],
  ["local s=string.rep('a',8192)..'Bz'; return #s,string.sub(string.upper(s),8189),string.sub(string.lower(s),8189),string.sub(s,8189)", [ { kind: 'integer', value: 8194n }, 'AAAABZ', 'aaaabz', 'aaaaBz' ]],
  ["local s=string.rep('ab',5000); local r=string.rep(s,3,':'); return #r,string.sub(r,9998,10005),string.sub(r,-4)", [ { kind: 'integer', value: 30002n }, 'bab:abab', 'abab' ]]
] as const)("streams string transformations across retained chunks: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it("returns an empty repetition without iterating over an empty pattern",async()=>{
  expect(await execute("return string.rep('',2147483647)",{string:true})).toEqual([""]);
});
it("cancels while producing repeated string bytes and cleans up storage",async()=>{
  const controller=new AbortController();
  await expect(execute("return string.rep(host(),40000)",{string:true,signal:controller.signal,native:async heap=>{
    const value=await heap.string([Uint8Array.of(65)]),read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementationOnce(async(...args)=>{const result=await read(...args);controller.abort();return result;});
    return [value];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it.each([
  ["return string.find('abcabc','bc'),string.match('abc123','%a+'),string.find('abc','x')", [ { kind: 'integer', value: 2n }, 'abc', undefined ]],
  ["return string.find('a.b','.',1,true)", [ { kind: 'integer', value: 2n }, { kind: 'integer', value: 2n } ]],
  ["return string.find('abc','',4),string.find('abc','',5),string.find('abc','b',-2)", [ { kind: 'integer', value: 4n }, undefined, { kind: 'integer', value: 2n }, { kind: 'integer', value: 2n } ]],
  ["return string.find('abc123','(%a+)(%d+)')", [ { kind: 'integer', value: 1n }, { kind: 'integer', value: 6n }, 'abc', '123' ]],
  ["return string.match('abc123','()(%a+)()(%d+)()')", [ { kind: 'integer', value: 1n }, 'abc', { kind: 'integer', value: 4n }, '123', { kind: 'integer', value: 7n } ]],
  ["return string.match('one two','%f[%a]%a+'),string.match('word','%f[%z]')", [ 'one', '' ]],
  ["return string.match('x(a(b)c)y','%b()'),string.match('q[abc]r','%b[]')", [ '(a(b)c)', '[abc]' ]],
  ["return string.match('abc-abc','(%a+)%-%1'),string.match('abc-def','(%a+)%-%1')", [ 'abc', undefined ]],
  ["return string.match('aaaab','a-b'),string.match('ab','a?b'),string.match('b','a?b')", [ 'aaaab', 'ab', 'b' ]],
  ["return string.match('abcd','^a.*d$'),string.match('xabc','^abc',2),string.match('abc','a$')", [ 'abcd', 'abc', undefined ]],
  ["return string.match('abc123','[^%d]+'),string.match('ABC','[a-zA-Z]+'),string.match(']-','[]-]+')", [ 'abc', 'ABC', ']-' ]],
  ["return string.match(string.char(0,255,65),'%z%Z%u')", [ '\x00�A' ]],
  ["return string.find('a','a*%f[a]')", [ undefined ]],
  ["return string.match('abc','()%1')", [ { kind: 'integer', value: 1n } ]],
  ["return string.find('a]b',']'),string.match('x$y','$')", [ { kind: 'integer', value: 2n }, '' ]],
  ["return ('a1b2'):match('%d+'),('a1b2'):find('b')", [ '1', { kind: 'integer', value: 3n }, { kind: 'integer', value: 3n } ]]
] as const)("preserves retained Lua pattern matching: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.match('x','%')","string.match('x','[')","string.match('x','%f')","string.match('x','%b(')","string.match('x','%1')","string.match('x','(')","string.match('x',')')"])("reports malformed Lua patterns: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return string.find('abc','()%1%1')", [ undefined ]],
  ["return string.match('aa','^(a?)(a*)$'),string.match('aaab','(a*)ab')", [ 'a', 'aa' ]],
  ["return string.match(' 09_f!','%s%d%d%p%l%p'),string.match('AZ','%u+'),string.match('xyz','%X+')", [ ' 09_f!', 'AZ', 'xyz' ]],
  ["return string.match('aabb','(a+)(b+)%1?'),string.match('abab','((ab)%2)')", [ undefined, 'abab', 'ab' ]],
  ["return select('#',string.match('',string.rep('()',32)))", [ { kind: 'integer', value: 32n } ]],
  ["return string.find('xx.a','.',3,0),string.find('abc',')'),string.match('abc','abc',-99)", [ { kind: 'integer', value: 3n }, undefined, 'abc' ]]
] as const)("preserves pattern backtracking and capture edges: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each([
  "return string.match('',string.rep('()',33))",
  "return string.match(string.rep('a',200),string.rep('a?',200))"
])("retains existing pattern complexity limits: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it("matches retained input across cache boundaries with bounded reads",async()=>{
  const result=await execute("local s=host(); local a,b=string.find(s,'xyz',1,true); local c=string.match(s,'(x+y+)z'); return a,b,#c,string.sub(c,-3)",{string:true,native:async heap=>{
    const value=await heap.string([new TextEncoder().encode('x'.repeat(8191)+'xyz')]);
    const read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementation(async(value,start,count)=>{expect(count).toBeLessThanOrEqual(8192);return read(value,start,count);});
    return [value];
  }});
  expect(result).toEqual([{kind:"integer",value:8192n},{kind:"integer",value:8194n},{kind:"integer",value:8193n},"xxy"]);
});
it("cancels backtracking within resident pattern caches and cleans storage",async()=>{
  const controller=new AbortController();
  await expect(execute("return string.match(host(),'a*a*a*a*a*a*a*a*b')",{string:true,signal:controller.signal,native:async heap=>{
    const value=await heap.string([new TextEncoder().encode('a'.repeat(40))]),read=heap.readBytes.bind(heap);
    let scheduled=false;
    vi.spyOn(heap,"readBytes").mockImplementation(async(...args)=>{const result=await read(...args);if(!scheduled){scheduled=true;setTimeout(()=>controller.abort(),0);}return result;});
    return [value];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it.each([
  ["local out=''; for w in string.gmatch('one two 3','%w+') do out=out..w..':' end; return out", [ 'one:two:3:' ]],
  ["local out=''; for p,w in string.gmatch('ab cd','()(%a+)') do out=out..p..w end; return out", [ '1ab4cd' ]],
  ["local out=''; for p in string.gmatch('abc','()') do out=out..p end; return out", [ '1234' ]],
  ["local out=''; for w in string.gmatch('aab','a*') do out=out..'['..w..']' end; return out", [ '[aa][]' ]],
  ["local f=string.gmatch('^a^','^'); return f(),f(),f(),f()", [ '^', '^', undefined ]],
  ["local a=string.gmatch('12','.' ); local b=string.gmatch('xy','.'); return a(),b(),a(),b(),a()", [ '1', 'x', '2', 'y' ]],
  ["local f=string.gmatch(123,2); return f(),f()", [ '2' ]],
  ["local f=string.gmatch('a','('); return type(f)", [ 'function' ]]
] as const)("retains independent Lua pattern iterator state: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.gmatch(false,'.')","string.gmatch('x',false)"])("validates pattern iterator arguments eagerly: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return string.gsub('hello world','%w+','[%0]')", [ '[hello] [world]', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('abc123 def456','(%a+)(%d+)','%2:%1:%%')", [ '123:abc:% 456:def:%', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('abc','()','%1')", [ '1a2b3c4', { kind: 'integer', value: 4n } ]],
  ["return string.gsub('aab','a*','X')", [ 'XbX', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('abc','^','X'),string.gsub('abc','$','X')", [ 'Xabc', 'abcX', { kind: 'integer', value: 1n } ]],
  ["return string.gsub('aaa','a','b',2),string.gsub('aaa','a','b',0),string.gsub('aaa','a','b',-1)", [ 'bba', 'aaa', 'aaa', { kind: 'integer', value: 0n } ]],
  ["return string.gsub('a b c','%a',{a='A',b=false,c=7})", [ 'A b 7', { kind: 'integer', value: 3n } ]],
  ["return string.gsub('a1 b2','(%a)(%d)',function(a,b) return b..a end)", [ '1a 2b', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('abc','.',function(a) if a=='b' then return false end end)", [ 'abc', { kind: 'integer', value: 3n } ]],
  ["return string.gsub('aa','a',17)", [ '1717', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('ab','.',setmetatable({}, {__index=function(_,k) return k..k end}))", [ 'aabb', { kind: 'integer', value: 2n } ]],
  ["return string.gsub('abc','b','%1')", [ 'abc', { kind: 'integer', value: 1n } ]]
] as const)("retains Lua pattern replacement semantics: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.gsub('x','.',true)","string.gsub('x','.','%q')","string.gsub('x','.','%2')","string.gsub('x','.',function() return {} end)"])("reports pattern replacement errors: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return string.gsub('ab','.',function(c) return string.gsub(c..c,c,'X') end)", [ 'XXXX', { kind: 'integer', value: 2n } ]],
  ["getmetatable('').__tostring=function(s) return '['..s..']' end; return string.gsub('ab','(.)','%1/%0')", [ '[a]/a[b]/b', { kind: 'integer', value: 2n } ]],
  ["local r,n=string.gsub('abc','',':'); return r,n", [ ':a:b:c:', { kind: 'integer', value: 4n } ]],
  ["return string.gsub('abc','x','%q')", [ 'abc', { kind: 'integer', value: 0n } ]],
  ["return string.gsub('abc','^b','X')", [ 'abc', { kind: 'integer', value: 0n } ]],
  ["return string.gsub('abc','a',{},-1)", [ 'abc', { kind: 'integer', value: 0n } ]]
] as const)("preserves replacement callback and empty-match edges: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it("streams replacement literals and captures across storage chunks",async()=>{
  const source="local s,r=host(); local out,n=string.gsub(s,'(a+)z',r); return #out,string.sub(out,8190,8196),string.sub(out,-4),n";
  const result=await execute(source,{string:true,native:async heap=>{
    const input=await heap.string([new TextEncoder().encode('a'.repeat(8193)+'z')]),replacement=await heap.string([new TextEncoder().encode('b'.repeat(8191)+'%1!')]);
    const read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementation(async(value,start,count)=>{expect(count).toBeLessThanOrEqual(8192);return read(value,start,count);});
    return [input,replacement];
  }});
  expect(result).toEqual([{kind:"integer",value:16385n},"bbaaaaa","aaa!",{kind:"integer",value:1n}]);
});
it("cancels inside a replacement callback and cleans retained iterator state",async()=>{
  const controller=new AbortController();
  await expect(execute("return string.gsub('x','.',function() host(); while true do end end)",{string:true,signal:controller.signal,native:()=>{setTimeout(()=>controller.abort(),0);return [];}})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it.each([
  ["return string.packsize('bBhHlLjJTfdn'),string.packsize('!8 bXd c3')", [ { kind: 'integer', value: 54n }, { kind: 'integer', value: 11n } ]],
  ["return string.byte(string.pack('<bBhHi4I4',-7,250,-1024,65000,-2147483648,4294967295),1,-1)", [ { kind: 'integer', value: 249n }, { kind: 'integer', value: 250n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 252n }, { kind: 'integer', value: 232n }, { kind: 'integer', value: 253n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 128n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n } ]],
  ["return string.byte(string.pack('>i8I8',-1,-1),1,-1)", [ { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n }, { kind: 'integer', value: 255n } ]],
  ["return string.unpack('>i2I2fd',string.pack('>i2I2fd',-123,50000,1.25,-2.5))", [ { kind: 'integer', value: -123n }, { kind: 'integer', value: 50000n }, 1.25, -2.5, { kind: 'integer', value: 17n } ]],
  ["return string.unpack('!8 bXd d',string.pack('!8 bXd d',7,2.5))", [ { kind: 'integer', value: 7n }, 2.5, { kind: 'integer', value: 17n } ]],
  ["return string.byte(string.pack('c5s1z','ab','xyz','ok'),1,-1)", [ { kind: 'integer', value: 97n }, { kind: 'integer', value: 98n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 0n }, { kind: 'integer', value: 3n }, { kind: 'integer', value: 120n }, { kind: 'integer', value: 121n }, { kind: 'integer', value: 122n }, { kind: 'integer', value: 111n }, { kind: 'integer', value: 107n }, { kind: 'integer', value: 0n } ]],
  ["return string.unpack('c5s1z',string.pack('c5s1z','ab','xyz','ok'))", [ 'ab\x00\x00\x00', 'xyz', 'ok', { kind: 'integer', value: 13n } ]],
  ["return string.unpack('c0z','abc')", [ '', 'abc', { kind: 'integer', value: 5n } ]],
  ["return string.unpack('z','abc',2)", [ 'b', { kind: 'integer', value: 4n } ]],
  ["return string.unpack('b','abc',-1),string.unpack('','abc',4)", [ { kind: 'integer', value: 99n }, { kind: 'integer', value: 4n } ]],
  ["return string.packsize('!16 i16Xi16'),string.packsize('=iI! b'),string.packsize('c0')", [ { kind: 'integer', value: 16n }, { kind: 'integer', value: 9n }, { kind: 'integer', value: 0n } ]]
] as const)("preserves retained binary string formats: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each([
  "string.unpack('s4',string.pack('i4',-1))","string.packsize('z')","string.packsize('s')","string.packsize('i0')","string.packsize('i17')","string.packsize('!3i3')","string.packsize('Xc2')","string.packsize('X')","string.packsize('c')","string.packsize('q')","string.packsize('c2147483647')",
  "string.pack('b',128)","string.pack('B',-1)","string.pack('c2','abc')","string.pack('z','a'..string.char(0))",
  "string.unpack('i4','a')","string.unpack('','a',0)","string.unpack('I16',string.pack('I16',-1))"
])("rejects invalid binary string formats: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it("streams binary fields and formats across retained chunk boundaries",async()=>{
  const result=await execute("local s,f=host(); local packed=string.pack(f,s,s); local a,b,p=string.unpack(f,packed); return #packed,#a,#b,p,string.byte(a,-1),string.byte(b,-1)",{string:true,native:async heap=>{
    const input=await heap.string([new Uint8Array(17003).fill(65)]),format=await heap.string([new TextEncoder().encode(' '.repeat(8191)+'s4z')]);
    const read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementation(async(value,start,count)=>{expect(count).toBeLessThanOrEqual(8192);return read(value,start,count);});
    return [input,format];
  }});
  expect(result).toEqual([34011,17003,17003,34012,65,65].map(value=>({kind:"integer",value:BigInt(value)})));
});
it("computes binary field sizes without materializing field bytes",async()=>{
  expect(await execute("return string.packsize(host())",{string:true,native:async heap=>{
    const value=await heap.string([new TextEncoder().encode('c2147483639')]);
    vi.spyOn(heap,"string").mockRejectedValue(new Error("Unexpected string materialization"));
    return [value];
  }})).toEqual([{kind:"integer",value:2147483639n}]);
});
it("streams unpack results beyond fixed Lua registers",async()=>{
  expect(await execute("return select('#',string.unpack(string.rep('B',300),string.rep('a',300)))",{string:true})).toEqual([{kind:"integer",value:301n}]);
});
it("cancels streamed binary padding and cleans backing files",async()=>{
  const controller=new AbortController();
  await expect(execute("return string.pack(host(),'')",{string:true,signal:controller.signal,native:async heap=>{
    const value=await heap.string([new TextEncoder().encode('c2147483639')]);
    setTimeout(()=>controller.abort(),0);return [value];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});
it.each([
  ["return string.unpack('i8',string.pack('i8',-2147483648))", [ { kind: 'integer', value: -2147483648n }, { kind: 'integer', value: 9n } ]],
  ["return string.unpack('>I16',string.pack('>I16',2147483647))", [ { kind: 'integer', value: 2147483647n }, { kind: 'integer', value: 17n } ]],
  ["return string.unpack('z','abc',4)", [ '', { kind: 'integer', value: 2n } ]],
  ["return string.packsize('c2147483639')", [ { kind: 'integer', value: 2147483639n } ]]
] as const)("preserves binary format boundary behavior: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});

it.each([
  ["return string.format('%s:%d:%i:%u:%x:%X:%o','ok',-7,8,-1,255,255,8)", [ 'ok:-7:8:18446744073709551615:ff:FF:10' ]],
  ["return string.format('%+05d|%-5d|%.3f|%.2e|%.3g',7,-7,1.25,12.5,1.2345)", [ '+0007|-7   |1.250|1.25e+1|1.23' ]],
  ["return string.format('%a|%A|%q',1.25,-0.0,1.25)", [ '0x1.4p+0|-0X0P+0|0x1.4p+0' ]],
  ["return string.format('%q %q %q %q',nil,true,-2147483648,'a'..string.char(0)..'7'..string.char(10,34,92,127))", [ 'nil true -2147483648 "a\\0007\\\n\\"\\\\\\127"' ]],
  ["return string.format('%q %q %q %q',math.huge,-math.huge,0/0,0.0)", [ 'inf -inf nan 0x0p+0' ]],
  ["return string.format('%s:%s:%s:%s',nil,false,7,7.0)", [ 'nil:false:7:7.0' ]],
  ["return string.format('%5s|%.2s|%.0s','é😀','é😀','abc')", [ '  é😀|é���|' ]],
  ["return string.format('hello %% %3c %q',321,true)", [ 'hello % A true' ]],
  ["return string.format('%s',setmetatable({}, {__tostring=function() return 'custom' end}))", [ 'custom' ]],
  ["return string.format('%#q|%#s',17,string.rep('x',100))", [ '17|xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' ]],
  ["return string.format('%f|%g|%e',-0.0,0/0,math.huge)", [ '0|-NaN|Infinity' ]]
] as const)("preserves retained string formatting: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.format('%d')","string.format('%100d',1)","string.format('%00000d',1)","string.format('%q',{})","string.format('%q',function() end)","string.format('%5a',1)","string.format('%E',1)","string.format('%#s','a')","string.format('%2s','a'..string.char(0))"])("reports retained format errors: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it.each([
  ["return string.format('%a %A %q %q',5e-324,1.7976931348623157e308,-0.0,5e-324)", [ '0x1p-1074 0X1.FFFFFFFFFFFFFP+1023 -0x0p+0 0x1p-1074' ]],
  ["return string.format('%000d|%-05d|%.0f|%.0e|%.1g',12,12,1.5,1.5,1.5)", [ '12|12   |2|2e+0|2' ]],
  ["return string.byte(string.format('%.2s','é😀'),1,-1)", [ { kind: 'integer', value: 195n }, { kind: 'integer', value: 169n }, { kind: 'integer', value: 237n }, { kind: 'integer', value: 160n }, { kind: 'integer', value: 189n } ]],
  ["return string.byte(string.format('%.3s',string.char(237,160,128)),1,-1)", [ { kind: 'integer', value: 237n }, { kind: 'integer', value: 160n }, { kind: 'integer', value: 128n } ]],
  ["return string.byte(string.format('%2s',string.char(224,128,128)),1,-1)", [ { kind: 'integer', value: 32n }, { kind: 'integer', value: 0n } ]],
  ["return string.format('%s',setmetatable({}, {__tostring=function() return string.format('%04d',7) end}))", [ '0007' ]],
  ["getmetatable('').__tostring=function(s) return '['..s..']' end; return string.format('%s|%q','a','a')", [ '[a]|"a"' ]]
] as const)("preserves formatting numeric and byte edges: %s",async (source,expected)=>{expect(await execute(source,{string:true})).toEqual(expected);});
it.each(["string.format('%.0g',1)","string.format('%.1s',string.char(255))","string.format('%--d',1)"])("rejects invalid bounded formatting fields: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});
it("streams format literals and quoted payloads across chunks",async()=>{
  const result=await execute("local s,f=host(); local r=string.format(f,s); return #r,string.byte(r,8192),string.byte(r,8193),string.sub(r,-5)",{string:true,native:async heap=>{
    const input=await heap.string([new TextEncoder().encode('a'.repeat(8191)+'\n7')]),format=await heap.string([new TextEncoder().encode('b'.repeat(8191)+'%q')]);
    const read=heap.readBytes.bind(heap);
    vi.spyOn(heap,"readBytes").mockImplementation(async(value,start,count)=>{expect(count).toBeLessThanOrEqual(8192);return read(value,start,count);});
    return [input,format];
  }});
  expect(result).toEqual([{kind:"integer",value:16387n},{kind:"integer",value:34n},{kind:"integer",value:97n},'a\\\n7"']);
});
it("validates the full source while formatting bounded string precision",async()=>{
  await expect(execute("return string.format('%.1s',host())",{string:true,native:async heap=>[await heap.string([new Uint8Array(17000).fill(65),Uint8Array.of(255)])]})).rejects.toMatchObject({code:"E_AST"});
});
it("cancels inside format coercion and cleans retained frames",async()=>{
  const controller=new AbortController();
  await expect(execute("return string.format('%s',setmetatable({}, {__tostring=function() host(); while true do end end}))",{string:true,signal:controller.signal,native:()=>{setTimeout(()=>controller.abort(),0);return [];}})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it("dumps Lua 5.3 bytecode with 64-bit integer constants",async()=>{
  await execute("local f=function() return 9007199254740993 end; return host(string.dump(f,true))",{string:true,native:async(heap,_prototype,args)=>{
    const value=await args.get(0) as import("./lua-storage.js").LuaReference;
    const bytes=await heap.readBytes(value,0,await heap.byteLength(value));
    expect([...bytes.subarray(0,17)]).toEqual([27,76,117,97,0x53,0,25,147,13,10,26,10,4,4,4,8,8]);
    expect(new DataView(bytes.buffer,bytes.byteOffset).getBigInt64(17,true)).toBe(0x5678n);
    // The integer constant follows its tag at byte 67 in this stripped prototype.
    expect(bytes[66]).toBe(19);
    expect(new DataView(bytes.buffer,bytes.byteOffset).getBigInt64(67,true)).toBe(9007199254740993n);
    return [];
  }});
});
it.each(["string.dump(false)","string.dump(string.len)"])("rejects undumpable Lua values: %s",async source=>{await expect(execute(source,{string:true})).rejects.toMatchObject({code:"E_AST"});});

it("streams dumped constants through bounded chunks",async()=>{
  const source=`local f=function() return '${'a'.repeat(8193)}' end; host(); local bytes=string.dump(f,true); return #bytes>8193,string.byte(bytes,1,4)`;
  const result=await execute(source,{string:true,native:async heap=>{
    const write=heap.string.bind(heap);
    vi.spyOn(heap,"string").mockImplementation(input=>write((async function*(){for await(const bytes of input){expect(bytes.length).toBeLessThanOrEqual(8192);yield bytes;}})()));
    return [];
  }});
  expect(result).toEqual([true,...[27,76,117,97].map(value=>({kind:"integer",value:BigInt(value)}))]);
});
it("omits instruction debug lines when stripping dumped functions",async()=>{
  expect(await execute("local f=function(a) return a+1 end; return #string.dump(f,true)<#string.dump(f,false),#string.dump(f,0)==#string.dump(f,true)",{string:true})).toEqual([true,true]);
});
it("cancels during dumped constant streaming and cleans caller storage",async()=>{
  const controller=new AbortController();
  await expect(execute(`local f=function() return '${'a'.repeat(17003)}' end; host(); return string.dump(f)`,{string:true,signal:controller.signal,native:async heap=>{
    const read=heap.bytes.bind(heap);
    vi.spyOn(heap,"bytes").mockImplementation(value=>(async function*(){
      const large=await heap.byteLength(value)>8192;
      for await(const chunk of read(value)){yield chunk;if(large)controller.abort();}
    })());
    return [];
  }})).rejects.toMatchObject({code:"E_CANCELLED"});
});

it("preserves native failures when execution has not been cancelled",async()=>{
  const error=new Error("fixture native failure");
  await expect(execute("host()",{native:()=>{throw error;}})).rejects.toBe(error);
});

it.each([
  [
    "local a,b=9223372036854775807,2; return table.concat({a+1,a*b,a//b,a%b,-a,~a},',')",
    "-9223372036854775808,-2,4611686018427387903,1,-9223372036854775807,-9223372036854775808"
  ],
  [
    "local n=9007199254740993; local t={[n]='wide',[n-1]='neighbor'}; return t[n]..':'..t[n-1]..':'..tostring(t[9007199254740992.0])",
    "wide:neighbor:neighbor"
  ],
  [
    "local r={}; for i=9007199254740992,9007199254740994 do r[#r+1]=i end; for i=math.maxinteger,math.maxinteger do r[#r+1]=i end; for i=math.mininteger,math.mininteger,-1 do r[#r+1]=i end; return table.concat(r,',')",
    "9007199254740992,9007199254740993,9007199254740994,9223372036854775807,-9223372036854775808"
  ],
  [
    "local n=9007199254740993; return table.concat({math.tointeger(n),math.floor(n),math.ceil(n),math.abs(-n),math.fmod(n,2),math.min(n,n-1),math.max(n,n-1)},',')",
    "9007199254740993,9007199254740993,9007199254740993,9007199254740993,1,9007199254740992,9007199254740993"
  ],
  [
    "local n=9007199254740993; return string.format('%d:%x:%u',n,n,-1)..':'..string.unpack('j',string.pack('j',n))",
    "9007199254740993:20000000000001:18446744073709551615:9007199254740993"
  ],
  [
    "local n='9007199254740993'; return tostring(n & 3)..':'..tostring(~tonumber(n))",
    "1:-9007199254740994"
  ],
  [
    "return tostring(1 << math.mininteger)..':'..tostring(1 >> math.mininteger)..':'..tostring(math.tointeger(9223372036854775808.0))",
    "0:0:nil"
  ]
])("preserves 64-bit integer values through libraries and backed frames: %s",async(source,expected)=>{
  expect(await execute(source,{string:true,table:true})).toEqual([expected]);
});
