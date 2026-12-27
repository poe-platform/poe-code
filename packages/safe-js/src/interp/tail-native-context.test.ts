import {expect,it} from "vitest";
import {createRealm,dump,run} from "../index.js";
import {isSandboxClosure} from "./values.js";

it.each([
  {name:"array species",expression:"[1].concat(2)",expected:[1,2]},
  {name:"array callback",expression:"[1].map(x=>x+1)",expected:[2]},
  {name:"object accessor",expression:'Object.assign({},{get x(){return 7}})',expected:{x:7}},
  {name:"reflection accessor",expression:'Reflect.get({get x(){return 7}},"x")',expected:7},
  {name:"numeric coercion",expression:'Number({valueOf(){return 7}})',expected:7},
  {name:"foreign native method",expression:'foreign.call([1],2)',expected:[1,2]}
])("preserves native invocation services through exported and restored tail calls: $name",async({expression,expected})=>{
  const foreignEval=(await run('return eval')).returnValue;
  const source=`const foreign=foreignEval("Array.prototype.concat");return ()=>${expression}`;
  let result=await run(source,{bindings:{foreignEval}});
  for(let cycle=0;cycle<3;cycle++){
    expect(result.ok).toBe(true);
    const fn=result.returnValue;
    if(!isSandboxClosure(fn))throw new Error("Expected exported function");
    expect(await fn.call([])).toEqual(expected);
    if(cycle<2)result=await run(source,{snapshot:JSON.parse(await dump(result)),bindings:{foreignEval}});
  }
});

it.each(["apply","construct"].flatMap(method=>["({sentinel:true})","undefined","null","7"].map(reason=>({method,reason}))))("exports the original $reason through Reflect.$method",async({method,reason})=>{
  const source=`const reason=${reason};return [Reflect.${method},function(){throw reason},reason]`;
  let result=await run(source);
  for(let cycle=0;cycle<3;cycle++){
    const values=result.returnValue;
    if(!Array.isArray(values)||!isSandboxClosure(values[0]))throw new Error("Expected exported Reflect.apply");
    await expect(values[0].call(method==="apply"?[values[1],undefined,[]]:[values[1],[]])).rejects.toBe(values[2]);
    if(cycle<2)result=await run(source,{snapshot:JSON.parse(await dump(result))});
  }
});


it.each(["run","realm"].flatMap(api=>["TypeError","RangeError"].map(name=>({api,name}))))("exports $name from a native $api callback",async({api,name})=>{
  const source=`return await host(Reflect.construct,function(){throw new ${name}("guest failure")})`;
  const options={bindings:{host:async(construct:(target:unknown,args:unknown[])=>Promise<unknown>,target:unknown)=>{
    try{await construct(target,[]);return "did not throw";}
    catch(error){return error instanceof Error?[error.name,error.message,error instanceof TypeError,error instanceof RangeError]:"not an Error";}
  }}};
  const expected={ok:true,returnValue:[name,"guest failure",name==="TypeError",name==="RangeError"]};
  if(api==="run")expect(await run(source,options)).toMatchObject(expected);
  else{
    const realm=createRealm(options);
    try{expect(await realm.evaluate(source)).toMatchObject(expected);}
    finally{await realm.close();}
  }
});

it.each([
  {method:"Object.fromEntries",args:()=>[[["a",7]]],expected:{a:7}},
  {method:"Object.assign",args:()=>[{}, {a:7}],expected:{a:7}},
  {method:"Object.values",args:()=>[{a:7}],expected:[7]},
  {method:"Object.entries",args:()=>[{a:7}],expected:[["a",7]]}
])("preserves synchronous direct $method adapter results",async({method,args,expected})=>{
  const source=`return ${method}`;
  let result=await run(source);
  for(let cycle=0;cycle<3;cycle++){
    const fn=result.returnValue;
    if(!isSandboxClosure(fn))throw new Error("Expected native method");
    const value=fn.call(args());
    expect(value).not.toBeInstanceOf(Promise);
    expect(value).toEqual(expected);
    if(cycle<2)result=await run(source,{snapshot:JSON.parse(await dump(result))});
  }
});
