import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([
  {name:"proxy", setup:"Object.defineProperty(args,'0',{enumerable:false});const target=new Proxy(args,{})", result:"target[0]", expected:1},
  {name:"weak map", setup:"Object.defineProperty(args,'0',{enumerable:false});const target=new WeakMap([[args,7]])", result:"target.get(args)", expected:7},
  {name:"null prototype", setup:"Object.setPrototypeOf(args,null)", result:"Object.getPrototypeOf(args)===null", expected:true},
  {name:"private fields", setup:"class Base{constructor(value){return value}}class Stamp extends Base{#value=7;static read(value){return value.#value}}new Stamp(args)", result:"Stamp.read(args)", expected:7}
])("retains arguments with $name across checkpoints", async ({setup,result,expected}) => {
  const source=`const args=(function(){return arguments})(1);${setup};await wait();return ${result}`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    let finish!:()=>void;
    const pending=new Promise<void>(resolve=>{finish=resolve;});
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
    let saved: string;
    try {saved=await dump(execution);}
    finally {finish();await execution;}
    await expect(execution).resolves.toMatchObject({ok:true,returnValue:expected});
    snapshot=JSON.parse(saved);
  }
});

it.each(["symbol", "iterator"])("retains arguments %s assignments without other descriptor changes", async kind => {
  const source=`const args=(function(){return arguments})();const key=Symbol();
    ${kind === "symbol" ? "args[key]=7" : "args[Symbol.iterator]=function*(){yield 7}"};
    await wait();return ${kind === "symbol" ? "args[key]" : "[...args][0]"};`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    let finish!:()=>void;
    const pending=new Promise<void>(resolve=>{finish=resolve;});
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
    let saved: string;
    try {saved=await dump(execution);}
    finally {finish();await execution;}
    await expect(execution).resolves.toMatchObject({ok:true,returnValue:7});
    snapshot=JSON.parse(saved);
  }
});

it.each([
  {name: "arguments for-of", body: "for(const x of arguments){result.push(x);await wait()}", args: "1,2"},
  {name: "arguments for-await", body: "for await(const x of arguments)result.push(x)", args: "wait(),2"},
  {name: "typed-array for-of", body: "for(const x of new Uint8Array([1,2])){result.push(x);await wait()}", args: ""},
  {name: "typed-array for-await", body: "for await(const x of new Uint8Array([1,2])){result.push(x);await wait()}", args: ""},
  {name: "arguments getter", body: `Object.defineProperty(arguments,'0',{get(){reads++;return 1}});
    for(const x of arguments){result.push(x);await wait()}`, args: "1,2"}
])("preserves $name across repeated checkpoints", async ({body,args,name}) => {
  const source=`let reads=0;async function collect(){const result=[];${body};return [result,reads]}return await collect(${args})`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    let release!: (value:number)=>void;
    const pending=new Promise<number>(resolve=>{release=resolve;});
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
    let saved: string;
    try {saved=await dump(execution);}
    finally {release(1);await execution;}
    await expect(execution).resolves.toMatchObject({ok:true,returnValue:[[1,2],name === "arguments getter" ? 1 : 0]});
    snapshot=JSON.parse(saved);
  }
});

it("retains strict arguments descriptors, symbols, prototype and intrinsic identities", async () => {
  const source=`const args=(function(){return arguments})(1,2);
    const key=Symbol('key');args[key]=args;
    Object.defineProperty(args,'0',{get(){return 3},enumerable:false});
    Object.setPrototypeOf(args,{label:'args'});
    const keys=Reflect.ownKeys(args);
    const poison=Object.getOwnPropertyDescriptor(args,'callee').get;
    Object.preventExtensions(args);
    await wait();
    const descriptor=Object.getOwnPropertyDescriptor(args,'0');
    const callee=Object.getOwnPropertyDescriptor(args,'callee');
    let error;try{callee.get()}catch(e){error=e.name}
    return [args[0],descriptor.enumerable,args[key]===args,args.label,
      Object.isExtensible(args),Reflect.ownKeys(args).every((key,i)=>key===keys[i]),
      callee.get===poison,callee.get===callee.set,error];`;
  let snapshot: ReturnType<typeof JSON.parse> | undefined;
  for(let cycle=0;cycle<3;cycle++) {
    let finish!:()=>void;
    const pending=new Promise<void>(resolve=>{finish=resolve;});
    const execution=run(source,{snapshot,bindings:{wait:declareHostOperation(()=>pending,"re-issue")}});
    let saved: string;
    try {saved=await dump(execution);}
    finally {finish();await execution;}
    await expect(execution).resolves.toMatchObject({ok:true,returnValue:[3,false,true,"args",false,true,true,true,"TypeError"]});
    snapshot=JSON.parse(saved);
  }
});
