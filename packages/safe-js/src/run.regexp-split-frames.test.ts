import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'zero limit follows construction',source:`const r=/b/;r.constructor={[Symbol.species]:function(){mark(1);return {exec(){throw 'unexpected'}}}};return r[Symbol.split]('aba',{valueOf(){mark(2);return 0}})`,expected:[],steps:2},
 {name:'limit stops before later capture',source:`const m={lastIndex:0,exec(){this.lastIndex=1;return {length:3,get 1(){mark(1);return 'x'},get 2(){throw 'unexpected'}}}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'a',2)`,expected:['','x'],steps:1},
 {name:'bound split',source:`const r=/b/;const f=r[Symbol.split].bind(r);return f({toString(){mark(1);return 'aba'}})`,expected:['a','a'],steps:1},
 {name:'nested split',source:`const r=/b/;r.constructor={[Symbol.species]:function(p,f){const inner=/x/[Symbol.split]({toString(){mark(1);return 'x'}});mark(2);return new RegExp(p,f)}};return r[Symbol.split]('aba')`,expected:['a','a'],steps:2},
 {name:'sticky flags passed once',source:`let flags;const r={flags:{toString(){mark(1);return 'u'}},constructor:{[Symbol.species]:function(p,f){flags=f;mark(2);return {exec(){return null}}}}};const x=RegExp.prototype[Symbol.split].call(r,'a');return [x,flags]`,expected:[['a'],'uy'],steps:2},
 {name:'abrupt capture preserves exception identity',source:`const thrown={};const m={lastIndex:0,exec(){this.lastIndex=1;return {length:2,get 1(){mark(1);throw thrown}}}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};try{RegExp.prototype[Symbol.split].call(r,'a')}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:'result prototype survives suspension',source:`const r=/b/;const x=r[Symbol.split]({toString(){mark(1);return 'aba'}});return Object.getPrototypeOf(x)===Array.prototype`,expected:true,steps:1},

 {name:'input conversion',source:`return /b/[Symbol.split]({toString(){mark(1);return 'aba'}})`,expected:['a','a'],steps:1},
 {name:'constructor and species lookup',source:`const r=/b/;Object.defineProperty(r,'constructor',{get(){mark(1);return {get [Symbol.species](){mark(2);return RegExp}}}});return r[Symbol.split]('aba')`,expected:['a','a'],steps:2},
 {name:'flags lookup and conversion',source:`const r=/b/;Object.defineProperty(r,'flags',{get(){mark(1);return {toString(){mark(2);return ''}}}});return r[Symbol.split]('aba')`,expected:['a','a'],steps:2},
 {name:'species constructor',source:`const r=/b/;r.constructor={[Symbol.species]:function(p,f){mark(1);return new RegExp(p,f)}};return r[Symbol.split]('aba')`,expected:['a','a'],steps:1},
 {name:'limit conversion',source:`return /b/[Symbol.split]('aba',{valueOf(){mark(1);return 1}})`,expected:['a'],steps:1},
 {name:'successive exec calls',source:`let n=0;const r=/,/;r.constructor={[Symbol.species]:function(p,f){const m=new RegExp(p,f);m.exec=function(s){mark(++n);return RegExp.prototype.exec.call(this,s)};return m}};return r[Symbol.split]('a,b')`,expected:['a','b'],steps:3},
 {name:'String.split uses saved regex operation',source:`let n=0;const r=/,/;r.constructor={[Symbol.species]:function(p,f){const m=new RegExp(p,f);m.exec=function(s){mark(++n);return RegExp.prototype.exec.call(this,s)};return m}};return 'a,b'.split(r)`,expected:['a','b'],steps:3},
 {name:'result length and capture getters',source:`const token={};const m={lastIndex:0,exec(){this.lastIndex=1;return {get length(){mark(1);return {valueOf(){mark(2);return 2}}},get 1(){mark(3);return token}}}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};const x=RegExp.prototype[Symbol.split].call(r,'a');return [x[0],x[1]===token,x[2]]`,expected:['',true,''],steps:3},
 {name:'cursor getter and conversion',source:`const m={set lastIndex(v){},get lastIndex(){mark(1);return {valueOf(){mark(2);return 1}}},exec(){return {length:1}}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'a')`,expected:['',''],steps:2},
 {name:'empty input',source:`const m={exec(){mark(1);return null}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'')`,expected:[''],steps:1},
 {name:'Unicode empty-match advancement',source:`let n=0;const m={lastIndex:0,exec(){mark(++n);return {length:1}}};const r={flags:'u',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'😀')`,expected:['😀'],steps:1},
 {name:'matcher cursor setters',source:`let n=0;const m={set lastIndex(v){mark(++n)},exec(){return null}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'abc')`,expected:['abc'],steps:3},
])("retains RegExp split progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp split prefix");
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
      if (index <= step) throw new Error("Repeated RegExp split prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains captures already appended before a suspended capture getter", async () => {
  const source="const m={lastIndex:0,exec(){this.lastIndex=1;return {length:3,1:'x'.repeat(8000),get 2(){mark();return undefined}}}};const r={flags:'',constructor:{[Symbol.species]:function(){return m}}};return RegExp.prototype[Symbol.split].call(r,'a').length";
  const entered=Promise.withResolvers<void>();const active=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await active.pause();snapshot=JSON.parse(await dump(active));}
  finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:4});}
  const bindings={mark:()=>{throw new Error("Repeated capture getter");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:4});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
