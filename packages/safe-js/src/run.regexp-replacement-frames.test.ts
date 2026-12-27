import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"global flag captured before cursor coercion",source:`const r=/a/;r.lastIndex={valueOf(){r.compile('a','g');mark(1);return 0}};let n=0;const s='aba'.replace(r,()=>{mark(2);return String(++n)});return [s,r.lastIndex]`,expected:['1ba',1],steps:2},
  {name:"collect before replacing",source:`const r=/a/g;let n=0;r.exec=function(v){mark(++n);return RegExp.prototype.exec.call(this,v)};return 'aba'.replace(r,(v,i)=>{mark(i===0?4:5);return 'X'})`,expected:'XbX',steps:5},
  {name:"preserved fast matches after recompile",source:`const r=/a/g;return 'aba'.replace(r,(s,i)=>{r.compile('z','g');mark(i===0?1:2);return 'X'})`,expected:'XbX',steps:2},
  {name:"generic callback coercion",source:`return 'aba'.replace(/(?<x>a)/g,(s,c,i)=>{mark(i===0?1:3);return {toString(){mark(i===0?2:4);return 'X'}}})`,expected:'XbX',steps:4},
  {name:"flags coercion and reset",source:`let n=0;const r={flags:{toString(){mark(1);return 'g'}},set lastIndex(v){mark(2)},exec(){return n++?null:{0:'a',length:1,index:0}}};return RegExp.prototype[Symbol.replace].call(r,'aba','X')`,expected:'Xba',steps:2},
  {name:"match metadata coercion",source:`const r={flags:'',exec(){return {length:{valueOf(){mark(1);return 1}},0:{toString(){mark(2);return 'a'}},index:{valueOf(){mark(3);return 0}}}}};return RegExp.prototype[Symbol.replace].call(r,'aba','X')`,expected:'Xba',steps:3},
  {name:"changing named capture getter",source:`const groups={get x(){Object.defineProperty(this,'x',{get(){throw 'reread'}});mark(1);return {toString(){mark(2);return 'X'}}}};const r={flags:'',exec(){return {0:'a',length:1,index:0,groups}}};return RegExp.prototype[Symbol.replace].call(r,'aba','a$<x>b')`,expected:'aXbba',steps:2},
  {name:"overlapping results still call replacer",source:`let n=0;const r={flags:'g',exec(){return n++<2?{0:'ab',length:1,index:0}:null}};let m=0;return RegExp.prototype[Symbol.replace].call(r,'aba',()=>{mark(++m);return 'X'})`,expected:'Xa',steps:2},
  {name:"undefined named capture",source:`const r={flags:'',exec(){return {0:'a',length:1,index:0,groups:{get x(){mark(1);return undefined}}}}};return RegExp.prototype[Symbol.replace].call(r,'aba','[$<x>]')`,expected:'[]ba',steps:1},
  {name:"nested replacement",source:`return 'a'.replace(/a/,()=>{const x='b'.replace(/b/,()=>{mark(1);return 'X'});mark(2);return x})`,expected:'X',steps:2},
  {name:"native global matches",source:`return 'aba'.replace(/a/g,(s,i)=>{mark(i===0?1:2);return String(i)})`,expected:'0b2',steps:2},
  {name:"non-global cursor conversion",source:`const r=/a/;r.lastIndex={valueOf(){mark(1);return 0}};return 'aba'.replace(r,()=>{mark(2);return 'X'})`,expected:'Xba',steps:2},
  {name:"callback conversion",source:`return 'aba'.replace(/a/g,(s,i)=>({toString(){mark(i===0?1:2);return 'X'}}))`,expected:'XbX',steps:2},
  {name:"named captures",source:`return 'aba'.replace(/(?<x>a)/g,(s,c,i,v,g)=>{mark(i===0?1:2);return g.x.toUpperCase()})`,expected:'AbA',steps:2},
  {name:"exec getter",source:`const r=/a/g;Object.defineProperty(r,'exec',{get(){mark(1);return function(s){return null}}});return 'aba'.replace(r,'X')`,expected:'aba',steps:1},
  {name:"exec calls",source:`const r=/a/g;let n=0;r.exec=function(s){mark(++n);return RegExp.prototype.exec.call(this,s)};return 'aba'.replace(r,'X')`,expected:'XbX',steps:3},
  {name:"flags getter",source:`const r=/a/g;Object.defineProperty(r,'flags',{get(){mark(1);return 'g'}});return r[Symbol.replace]('aba','X')`,expected:'XbX',steps:1},
  {name:"result fields",source:`let n=0;const r={flags:'g',exec(){if(n++)return null;return {get length(){mark(1);return 2},get 0(){return 'a'},get index(){mark(2);return 0},get 1(){mark(3);return {toString(){mark(4);return 'A'}}},get groups(){mark(5);return undefined}}}};return RegExp.prototype[Symbol.replace].call(r,'aba','$1')`,expected:'Aba',steps:5},
  {name:"named substitutions",source:`let n=0;const r={flags:'',exec(){return {0:'a',index:0,length:1,groups:{get x(){mark(++n);return {toString(){mark(++n);return 'X'}}}}}}};return RegExp.prototype[Symbol.replace].call(r,'aba','$<x>-$<x>')`,expected:'X-Xba',steps:4},
  {name:"empty match cursor",source:`let n=0,cursor=0;const r={flags:'gu',get lastIndex(){mark(1);return {valueOf(){mark(2);return cursor}}},set lastIndex(v){cursor=v;if(v!==0)mark(3)},exec(){return n++?null:{0:'',index:0,length:1}}};return RegExp.prototype[Symbol.replace].call(r,'😀','X')`,expected:'X😀',steps:3},
  {name:"input and replacement conversion",source:`return /a/[Symbol.replace]({toString(){mark(1);return 'aba'}},{toString(){mark(2);return 'X'}})`,expected:'Xba',steps:2},
  {name:"abrupt callback",source:`try{'aba'.replace(/a/g,()=>{mark(1);throw undefined})}catch(e){return e===undefined}`,expected:true,steps:1},
])("retains RegExp replacement progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp replacement prefix");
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
      if (index <= step) throw new Error("Repeated RegExp replacement prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("accounts for retained RegExp replacement output", async () => {
  const source="return 'aba'.replace(/a/g,(s,i)=>{if(i===2)mark();return i===0?'x'.repeat(8000):'Y'}).length";
  const entered=Promise.withResolvers<void>();const active=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await active.pause();snapshot=JSON.parse(await dump(active));}
  finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:8002});}
  const bindings={mark:()=>{throw new Error("Repeated callback");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:8002});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
