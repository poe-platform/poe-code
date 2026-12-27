import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

const scenarios: Array<{name:string;source:string;expected:unknown;steps?:number}> = [
  {name:"object tag", source:`const value=new Proxy({[Symbol.toStringTag]:"Custom"},handler);return Object.prototype.toString.call(value)`,expected:"[object Custom]"},
  {name:"iterator limit", source:`const value=new Proxy({[Symbol.toPrimitive]:()=>1},handler);return Array.from(Iterator.prototype.take.call([7,8].values(),value))`,expected:[7]},
  {name:"regexp string", source:`const value=new Proxy({source:"x",flags:"g"},handler);return RegExp.prototype.toString.call(value)`,expected:"/x/g"},
  {name:"array length", source:`return Array.prototype.join.call(new Proxy([7,8],handler),"-")`,expected:"7-8"},
  {name:"date conversion", source:`return Date.prototype[Symbol.toPrimitive].call(new Proxy({toString(){return "date"}},handler),"string")`,expected:"date"},
  {name:"consumer method", source:`let i=0;const value=new Proxy({next(){return {value:7,done:i++>0}}},handler);return Iterator.prototype.toArray.call(value)`,expected:[7]},
  {name:"consumer result", source:`let i=0;const value={next(){return i++===0?new Proxy({value:7,done:false},handler):{done:true}}};return Iterator.prototype.toArray.call(value)`,expected:[7]},
  {name:"promise species", source:`const value=Promise.resolve(7);value.constructor=new Proxy({[Symbol.species]:Promise},handler);return await value.then(x=>x+1)`,expected:8},
  {name:"revoked proxy",source:`const pair=Proxy.revocable({[Symbol.toStringTag]:"Custom"},handler);Object.defineProperty(handler,"get",{get(){pair.revoke();mark(1);return function(t,k,r){mark(2);return Reflect.get(t,k,r)}}});return Object.prototype.toString.call(pair.proxy)`,expected:"[object Custom]"},
  {name:"throwing trap",source:`Object.defineProperty(handler,"get",{get(){delete this.get;mark(1);return function(){mark(2);throw undefined}}});try{Object.prototype.toString.call(new Proxy({},handler));return false}catch(e){return e===undefined}`,expected:true},
  {name:"nested invariant",source:`const target=new Proxy({[Symbol.toStringTag]:"Custom"},{get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(3);return function(t,k){mark(4);return Reflect.getOwnPropertyDescriptor(t,k)}}});return Object.prototype.toString.call(new Proxy(target,handler))`,expected:"[object Custom]",steps:4}
];
it.each(scenarios)("retains nested Proxy reads for $name",async({source,expected,steps=2})=>{
  source=`const handler={get get(){delete this.get;mark(1);return function(t,k,r){mark(2);return Reflect.get(t,k,r)}}};${source}`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=steps;step++){
    const entered=Promise.withResolvers<void>();
    const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<step)throw new Error("Repeated property operation");
      if(index===step)entered.resolve();
    },"re-issue")}});
    await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
    try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
    finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
    expect(await run(source,{snapshot,bindings:{mark:(index:number)=>{if(index<=step)throw new Error("Repeated property operation")}}}))
      .toMatchObject({ok:true,returnValue:expected});
  }
});

it("preserves primitive property reads in native operations",async()=>{
  expect(await run(`return [Array.prototype.join.call("ab","-"), Object.prototype.toString.call(1)]`))
    .toMatchObject({ok:true,returnValue:["a-b","[object Number]"]});
});
