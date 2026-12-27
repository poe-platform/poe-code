import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'bound matchAll',source:`const r=/a/g;const f=r[Symbol.matchAll].bind(r);r.lastIndex={valueOf(){mark(1);return 2}};return f('aba').next().value.index`,expected:2,steps:1},
 {name:'nested matchAll construction',source:`const r=/a/g;r.constructor={[Symbol.species]:function(p,f){const x=/b/g[Symbol.matchAll]({toString(){mark(1);return 'b'}});mark(2);return new RegExp(p,f)}};return r[Symbol.matchAll]('aba').next().value.index`,expected:0,steps:2},
 {name:'invalid species before flags lookup',source:`const r={constructor:{get [Symbol.species](){mark(1);return ()=>{}}},get flags(){throw 'wrong order'}};try{RegExp.prototype[Symbol.matchAll].call(r,'a')}catch(e){return e instanceof TypeError}`,expected:true,steps:1},
 {name:'matcher setter throws',source:`const thrown={};const r={constructor:{[Symbol.species]:function(){return {set lastIndex(v){mark(1);throw thrown}}}},flags:'g',lastIndex:0};try{RegExp.prototype[Symbol.matchAll].call(r,'a')}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:'cursor getter replaced during read',source:`const r={flags:'g',get lastIndex(){Object.defineProperty(this,'lastIndex',{get(){throw 'reread'}});mark(1);return {valueOf(){mark(2);return 2}}},constructor:{[Symbol.species]:function(){return /a/g}}};return RegExp.prototype[Symbol.matchAll].call(r,'aba').next().value.index`,expected:2,steps:2},
 {name:'iteration flags captured before cursor mutation',source:`const r={flags:'gv',lastIndex:{valueOf(){r.flags='';mark(1);return 0}},constructor:{[Symbol.species]:function(){return /(?:)/gv}}};return Array.from(RegExp.prototype[Symbol.matchAll].call(r,'😀'),x=>x.index)`,expected:[0,2],steps:1},

 {name:'input conversion',source:`return Array.from(/a/g[Symbol.matchAll]({toString(){mark(1);return 'aba'}}),x=>x.index)`,expected:[0,2],steps:1},
 {name:'constructor and species getters',source:`const r=/a/g;Object.defineProperty(r,'constructor',{get(){mark(1);return {get [Symbol.species](){mark(2);return RegExp}}}});return Array.from(r[Symbol.matchAll]('aba'),x=>x.index)`,expected:[0,2],steps:2},
 {name:'flags getter and conversion',source:`const r=/a/g;Object.defineProperty(r,'flags',{get(){mark(1);return {toString(){mark(2);return 'g'}}}});return Array.from(r[Symbol.matchAll]('aba'),x=>x.index)`,expected:[0,2],steps:2},
 {name:'species constructor',source:`let calls=0;const r=/a/g;r.constructor={[Symbol.species]:function(pattern,flags){calls++;mark(1);return new RegExp(pattern,flags)}};const x=r[Symbol.matchAll]('aba');return [Array.from(x,v=>v.index),calls]`,expected:[[0,2],1],steps:1},
 {name:'cursor conversion',source:`const r=/a/g;r.lastIndex={valueOf(){mark(1);return 2}};return Array.from(r[Symbol.matchAll]('aba'),x=>x.index)`,expected:[2],steps:1},
 {name:'matcher cursor setter',source:`let cursor;const matcher={set lastIndex(v){mark(2);cursor=v},exec(){return null}};const r={constructor:{[Symbol.species]:function(){mark(1);return matcher}},flags:'g',lastIndex:2};const x=RegExp.prototype[Symbol.matchAll].call(r,'aba');return [x.next().done,cursor]`,expected:[true,2],steps:2},
 {name:'captured constructor before flags',source:`const r=/a/g;const species=function(p,f){mark(3);return new RegExp(p,f)};Object.defineProperty(r,'constructor',{configurable:true,get(){Object.defineProperty(r,'constructor',{get(){throw 'reread'}});mark(1);return {[Symbol.species]:species}}});Object.defineProperty(r,'flags',{get(){mark(2);return 'g'}});return Array.from(r[Symbol.matchAll]('aba'),x=>x.index)`,expected:[0,2],steps:3},
 {name:'String.matchAll',source:`const r=/a/g;r.constructor={[Symbol.species]:function(p,f){mark(1);return new RegExp(p,f)}};return Array.from('aba'.matchAll(r),x=>x.index)`,expected:[0,2],steps:1},
 {name:'abrupt species lookup',source:`const thrown={};const r=/a/g;r.constructor={get [Symbol.species](){mark(1);throw thrown}};try{r[Symbol.matchAll]('aba')}catch(e){return e===thrown}`,expected:true,steps:1},
])("retains RegExp matchAll progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp matchAll prefix");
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
      if (index <= step) throw new Error("Repeated RegExp matchAll prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the converted input while species selection is suspended", async () => {
  const source="const r=/z/g;r.constructor={get [Symbol.species](){mark();return RegExp}};return r[Symbol.matchAll]({toString(){return 'x'.repeat(8000)}}).next().done";
  const entered=Promise.withResolvers<void>();
  const active=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await active.pause();snapshot=JSON.parse(await dump(active));}
  finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:true});}
  const bindings={mark:()=>{throw new Error("Repeated species lookup");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:true});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
