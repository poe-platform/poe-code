import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 ...["includes","indexOf","lastIndexOf"].map(method=>({name:method+" own getter becomes data while suspended",source:`const a=[0];Object.defineProperty(a,0,{configurable:true,get(){Object.defineProperty(a,0,{value:9});mark(1);return 3}});return a.${method}(3)`,expected:method==="includes"?true:0,steps:1})),
 ...["includes","indexOf","lastIndexOf"].map(method=>({name:method+" inherited getter adds own data while suspended",source:`const proto=Object.create(Array.prototype);Object.defineProperty(proto,0,{get(){Object.defineProperty(this,0,{value:9});mark(1);return 3}});const a=[,];Object.setPrototypeOf(a,proto);return a.${method}(3)`,expected:method==="includes"?true:0,steps:1})),
 ...["indexOf","lastIndexOf","includes"].map(method=>({name:method+" length, conversion and proxy operations",source:`const a=new Proxy({0:3,get length(){mark(1);return {valueOf(){mark(2);return 1}}}},{has(t,k){mark(4);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(${method === "includes" ? 4 : 5});return Reflect.get(t,k,r)}});return Array.prototype.${method}.call(a,3,{valueOf(){mark(3);return 0}})`,expected:method==="includes"?true:0,steps:method==="includes"?4:5})),
 ...["indexOf","lastIndexOf","includes"].map(method=>({name:method+" inherited element",source:`const a=Object.create({get 0(){mark(1);return 3}});a.length=1;return Array.prototype.${method}.call(a,3)`,expected:method==="includes"?true:0,steps:1})),
 {name:"length captured before fromIndex mutation",source:`const a=[1,2];Object.defineProperty(a,0,{get(){mark(2);return 1}});Object.defineProperty(a,1,{get(){mark(3);return 2}});return a.indexOf(3,{valueOf(){a.push(3);mark(1);return 0}})`,expected:-1,steps:3},
 {name:"getter shortens array",source:`const a=[1,2];Object.defineProperty(a,0,{get(){a.length=0;mark(1);return 1},configurable:true});return a.indexOf(2)`,expected:-1,steps:1},
 {name:"changed start conversion hook",source:`const start={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 0}}};return [3].indexOf(3,start)`,expected:0,steps:2},
 {name:"zero length skips fromIndex",source:`return Array.prototype.indexOf.call({get length(){mark(1);return 0}},3,{valueOf(){throw 'unused'}})`,expected:-1,steps:1},
 {name:"throwing getter",source:`const thrown={};try{Array.prototype.includes.call({length:1,get 0(){mark(1);throw thrown}},3)}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:"nested search",source:`return Array.prototype.includes.call({length:1,get 0(){const r=Array.prototype.includes.call({length:1,get 0(){mark(1);return 3}},3);mark(2);return r}},true)`,expected:true,steps:2},
 {name:"bound search",source:`return Array.prototype.includes.bind({get length(){mark(1);return 1},0:3})(3)`,expected:true,steps:1},
 {name:"indexOf successive getters",source:`const a={length:2,get 0(){mark(1);return 1},get 1(){mark(2);return 2}};return Array.prototype.indexOf.call(a,2)`,expected:1,steps:2},
 {name:"lastIndexOf successive getters",source:`const a={length:2,get 1(){mark(1);return 2},get 0(){mark(2);return 1}};return Array.prototype.lastIndexOf.call(a,1)`,expected:0,steps:2},
 {name:"includes successive getters",source:`const a={length:2,get 0(){mark(1);return 1},get 1(){mark(2);return NaN}};return Array.prototype.includes.call(a,NaN)`,expected:true,steps:2},
 ...["indexOf","lastIndexOf","includes"].map(method=>({name:method+" start conversion",source:`const a=[3];return a.${method}(3,{valueOf(){mark(1);return 0}})`,expected:method==="includes"?true:0,steps:1})),
])("retains array search progress: $name", async ({name,source,expected,steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array search prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated array search prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
