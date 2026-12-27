import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'nested advancement exhausts shared iterator',source:`let it,n=0;const matcher={exec(){if(++n===1){it.next();mark(2);return {0:'outer'}}mark(1);return null}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};it=RegExp.prototype[Symbol.matchAll].call(r,'a');const x=it.next();return [x.value[0],x.done,it.next().done,n]`,expected:['outer',false,true,2],steps:2},
 {name:'retry after exec throws',source:`let n=0;const matcher={exec(){mark(++n);if(n===1)throw undefined;return {0:'a'}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'a');let caught=false;try{it.next()}catch(e){caught=e===undefined}return [caught,it.next().value[0],n]`,expected:[true,'a',2],steps:2},
 {name:'native cursor conversion',source:`const matcher=/a/g;const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'aba');matcher.lastIndex={valueOf(){mark(1);return 2}};return it.next().value.index`,expected:2,steps:1},
 {name:'result identity after coercion',source:`const result={0:{toString(){mark(1);return 'a'}}};const matcher={exec(){return result}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};return RegExp.prototype[Symbol.matchAll].call(r,'a').next().value===result`,expected:true,steps:1},
 {name:'abrupt result getter preserves exception identity',source:`const thrown={};const matcher={exec(){return {get 0(){mark(1);throw thrown}}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};try{RegExp.prototype[Symbol.matchAll].call(r,'a').next()}catch(e){return e===thrown}`,expected:true,steps:1},
 {name:'setter failure after empty match',source:`const matcher={exec(){return {0:''}},get lastIndex(){return 0},set lastIndex(v){if(v){mark(1);throw undefined}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};try{RegExp.prototype[Symbol.matchAll].call(r,'a').next()}catch(e){return e===undefined}`,expected:true,steps:1},
 {name:'separate iterators nested in exec',source:`const inner={exec(){mark(1);return {0:'b'}}};const species=m=>({constructor:{[Symbol.species]:function(){return m}},flags:'',lastIndex:0});const a=RegExp.prototype[Symbol.matchAll].call(species(inner),'b');const outer={exec(){const x=a.next();mark(2);return x.value}};return RegExp.prototype[Symbol.matchAll].call(species(outer),'a').next().value[0]`,expected:'b',steps:2},

 {name:'custom exec',source:`const matcher={exec(){mark(1);return {0:'a'}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'a');return it.next().value[0]`,expected:'a',steps:1},
 {name:'exec lookup',source:`const matcher={get exec(){mark(1);return function(){mark(2);return {0:'a'}}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};return RegExp.prototype[Symbol.matchAll].call(r,'a').next().value[0]`,expected:'a',steps:2},
 {name:'result getter and conversion',source:`const matcher={exec(){return {get 0(){mark(1);return {toString(){mark(2);return 'a'}}}}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};return RegExp.prototype[Symbol.matchAll].call(r,'a').next().done`,expected:false,steps:2},
 {name:'empty match cursor',source:`let cursor=0;const matcher={exec(){return {0:''}},get lastIndex(){mark(1);return {valueOf(){mark(2);return cursor}}},set lastIndex(v){cursor=v;if(v)mark(3)}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'gu',lastIndex:0};const x=RegExp.prototype[Symbol.matchAll].call(r,'😀').next();return [x.value[0],x.done,cursor]`,expected:['',false,2],steps:3},
 {name:'non-global result identity',source:`const result={};const matcher={exec(){mark(1);return result}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'a');return [it.next().value===result,it.next().done]`,expected:[true,true],steps:1},
 {name:'null exhausts iterator',source:`const matcher={exec(){mark(1);return null}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'a');return [it.next().done,it.next().done]`,expected:[true,true],steps:1},
 {name:'for-of consumer',source:`let n=0;const matcher={exec(){mark(++n);return n===1?{0:'a'}:null}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const out=[];for(const x of RegExp.prototype[Symbol.matchAll].call(r,'a'))out.push(x[0]);return out`,expected:['a'],steps:2},
 {name:'bound next',source:`const matcher={exec(){mark(1);return {0:'a'}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};const it=RegExp.prototype[Symbol.matchAll].call(r,'a');return it.next.bind(it)().value[0]`,expected:'a',steps:1},
])("retains RegExp iterator progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp iterator prefix");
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
      if (index <= step) throw new Error("Repeated RegExp iterator prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains an in-progress match result across restoration", async () => {
  const source="const matcher={exec(){return {held:'x'.repeat(8000),get 0(){mark();return 'a'}}}};const r={constructor:{[Symbol.species]:function(){return matcher}},flags:'g',lastIndex:0};return RegExp.prototype[Symbol.matchAll].call(r,'a').next().done";
  const entered=Promise.withResolvers<void>();const active=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await active.pause();snapshot=JSON.parse(await dump(active));}
  finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:false});}
  const bindings={mark:()=>{throw new Error("Repeated result getter");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:false});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
