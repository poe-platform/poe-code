import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:"proxy property operations",source:`let n=0;const target={lastIndex:2,exec(){return {index:1}}};const p=new Proxy(target,{get(t,k,r){if(k==='lastIndex'||k==='exec')mark(++n);return Reflect.get(t,k,r)},set(t,k,v,r){mark(++n);return Reflect.set(t,k,v,r)}});return [RegExp.prototype[Symbol.search].call(p,'aba'),target.lastIndex]`,expected:[1,2],steps:5},
 {name:"restore setter throws before index read",source:`let n=0,cursor=2;const r={get lastIndex(){return cursor},set lastIndex(v){if(v===2){mark(1);throw undefined}cursor=v},exec(){return {get index(){throw 'wrong order'}}}};try{RegExp.prototype[Symbol.search].call(r,'a')}catch(e){return [e===undefined,cursor]}`,expected:[true,0],steps:1},
 {name:"SameValue NaN skips restoration",source:`let cursor=NaN,sets=0;const r={get lastIndex(){return cursor},set lastIndex(v){mark(1);sets++;cursor=v},exec(){cursor=NaN;mark(2);return {get index(){mark(3);return 1}}}};return [RegExp.prototype[Symbol.search].call(r,'a'),sets,Number.isNaN(cursor)]`,expected:[1,1,true],steps:3},
 {name:"bound search",source:`const r={lastIndex:0,exec(){mark(1);return {index:2}}};const search=RegExp.prototype[Symbol.search].bind(r);return search('aba')`,expected:2,steps:1},
 {name:"nested search",source:`const r={lastIndex:0,exec(){const result=/a/[Symbol.search]({toString(){mark(1);return 'a'}});mark(2);return {index:result}}};return RegExp.prototype[Symbol.search].call(r,'a')`,expected:0,steps:2},
 {name:"input conversion",source:`return /b/[Symbol.search]({toString(){mark(1);return 'aba'}})`,expected:1,steps:1},
 {name:"cursor and result reads",source:`let n=0,cursor=2;const r={get lastIndex(){mark(++n);return cursor},set lastIndex(v){mark(++n);cursor=v},exec(){mark(++n);return {get index(){mark(++n);return 1}}}};return [RegExp.prototype[Symbol.search].call(r,'aba'),cursor]`,expected:[1,2],steps:6},
 {name:"restore cursor identity",source:`const r=/a/g;const saved={valueOf(){throw 'coercion'}};r.lastIndex=saved;r.exec=function(v){mark(1);return RegExp.prototype.exec.call(this,v)};return [r[Symbol.search]('aba'),r.lastIndex===saved]`,expected:[0,true],steps:1},
 {name:"negative zero",source:`let n=0,cursor=-0;const r={get lastIndex(){return cursor},set lastIndex(v){mark(++n);cursor=v},exec(){return null}};return [RegExp.prototype[Symbol.search].call(r,'a'),Object.is(cursor,-0)]`,expected:[-1,true],steps:2},
 {name:"abrupt exec keeps changed cursor",source:`let cursor=2;const r={get lastIndex(){return cursor},set lastIndex(v){cursor=v},exec(){mark(1);throw undefined}};try{RegExp.prototype[Symbol.search].call(r,'a')}catch(e){return [e===undefined,cursor]}`,expected:[true,0],steps:1},
 {name:"index returned without coercion",source:`const x={};const r={lastIndex:0,exec(){return {get index(){mark(1);return x}}}};return RegExp.prototype[Symbol.search].call(r,'a')===x`,expected:true,steps:1},
 {name:"changing exec getter",source:`const r={lastIndex:0,get exec(){Object.defineProperty(this,'exec',{get(){throw 'reread'}});mark(1);return function(){mark(2);return {get index(){mark(3);return 2}}}}};return RegExp.prototype[Symbol.search].call(r,'aba')`,expected:2,steps:3},
])("retains RegExp search progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp search prefix");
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
      if (index <= step) throw new Error("Repeated RegExp search prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
