import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"array numeric key",source:`const value=[7];function key(){mark(1);return 0}return value[key()]`,expected:7,steps:1},
  {name:"array symbol key",source:`const name=Symbol("key"),value=[];value[name]=7;function key(){mark(1);return name}return value[key()]`,expected:7,steps:1},
  {name:"array accessor replaced with data",source:`const value=[];Object.defineProperty(value,"0",{configurable:true,get(){Object.defineProperty(value,"0",{value:9});mark(1);return 7}});return [value[0],value[0]]`,expected:[7,9],steps:1},
  {name:"array Proxy read",source:`const value=new Proxy([7],{get(target,key){mark(1);return target[key]+1}});return value[0]`,expected:8,steps:1},
  {name:"deleted getter",source:`const value={get a(){delete this.a;mark(1);return 7}};return value.a`,expected:7,steps:1},
  {name:"computed key",source:`const key={get [Symbol.toPrimitive](){delete this[Symbol.toPrimitive];mark(1);return function(){mark(2);return "a"}}};return {a:7}[key]`,expected:7,steps:2},
  {name:"Proxy trap",source:`const value=new Proxy({a:7},{get get(){delete this.get;mark(1);return function(t,k,r){mark(2);return Reflect.get(t,k,r)}}});return value.a`,expected:7,steps:2},
  {name:"Proxy invariant",source:`const target=new Proxy({a:7},{get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(2);return function(t,k){mark(3);return Reflect.getOwnPropertyDescriptor(t,k)}}});return new Proxy(target,{get(t,k){mark(1);return 7}}).a`,expected:7,steps:3},
  {name:"private getter",source:`class C{get #a(){mark(1);return 7}read(){return this.#a}}return new C().read()`,expected:7,steps:1},
  {name:"completed reference",source:`let objects=0,keys=0;const value={get a(){mark(2);return [objects,keys]}};function object(){objects++;return value}function key(){keys++;mark(1);return "a"}return object()[key()]`,expected:[1,1],steps:2},
  {name:"removed inherited Proxy",source:`let value;const parent=new Proxy({a:7},{get get(){Object.setPrototypeOf(value,null);delete this.get;mark(1);return function(){mark(2);return 7}}});value=Object.create(parent);return value.a`,expected:7,steps:2},
  {name:"revoked Proxy",source:`const pair=Proxy.revocable({a:7},{get(){pair.revoke();mark(1);return 7}});return pair.proxy.a`,expected:7,steps:1},
  {name:"thrown undefined",source:`const value={get a(){mark(1);throw undefined}};try{return value.a}catch(e){return e===undefined}`,expected:true,steps:1},
  {name:"primitive receiver",source:`Object.defineProperty(Number.prototype,"a",{get(){"use strict";mark(1);return [typeof this,this]}});return (7).a`,expected:["number",7],steps:1},
  {name:"computed super",source:`const parent={get a(){mark(2);return this.value}};const value={__proto__:parent,value:7,read(){const key={toString(){mark(1);return "a"}};return super[key]}};return value.read()`,expected:7,steps:2},
  {name:"super getter",source:`const parent={get a(){delete parent.a;mark(1);return this.value}};const value={__proto__:parent,value:7,read(){return super.a}};return value.read()`,expected:7,steps:1}
])("retains ordinary member reads: $name",async({source,expected,steps})=>{
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=steps;step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<step)throw new Error("Repeated property read");
      if(index===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
    expect(await run(source,{snapshot,bindings:{mark:(index:number)=>{if(index<=step)throw new Error("Repeated property read")}}}))
      .toMatchObject({ok:true,returnValue:expected});
  }
});
