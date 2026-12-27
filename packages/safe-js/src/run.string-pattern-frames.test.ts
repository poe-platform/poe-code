import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:'split fallback coercion order',source:`const p={get [Symbol.split](){mark(1);return null},toString(){mark(4);return 'b'}};const v={toString(){mark(2);return 'abc'}};const limit={valueOf(){mark(3);return 2}};return String.prototype.split.call(v,p,limit)`,expected:['a','c'],steps:4},
 {name:'split separator hook getter',source:`const p={get [Symbol.toPrimitive](){mark(1);return function(){mark(2);return 'b'}}};return 'abc'.split(p)`,expected:['a','c'],steps:2},
 {name:'split throwing separator',source:`try{'abc'.split({toString(){mark(1);throw undefined}})}catch(e){return e===undefined}`,expected:true,steps:1},
 {name:'changing null hook getter',source:`const p={get [Symbol.search](){Object.defineProperty(this,Symbol.search,{get(){throw 'reread'}});mark(1);return null},toString(){mark(2);return 'b'}};return 'abc'.search(p)`,expected:1,steps:2},
 {name:'bound pattern method',source:`const search=String.prototype.search.bind('abc');const p={[Symbol.search](v){mark(1);return v.length}};return search(p)`,expected:3,steps:1},
 {name:'async pattern hook',source:`const p={async [Symbol.search](v){mark(1);await Promise.resolve();mark(2);return v}};return await 'abc'.search(p)`,expected:'abc',steps:2},
 {name:'nested pattern methods',source:`const p={[Symbol.search](){const value='x'.match({[Symbol.match](v){mark(1);return v}});mark(2);return value}};return 'abc'.search(p)`,expected:'x',steps:2},
 {name:'invalid flags stop before method lookup',source:`const p={[Symbol.match]:true,get flags(){mark(1);return ''},get [Symbol.matchAll](){throw 'wrong order'}};try{'abc'.matchAll(p)}catch(e){return e instanceof TypeError}`,expected:true,steps:1},
 {name:'fallback matchAll hook identity',source:`Object.defineProperty(RegExp.prototype,Symbol.matchAll,{get(){const saved=this;mark(1);return function(v){mark(2);return [this===saved,this.source,this.flags,v]}}});return 'abc'.matchAll('b')`,expected:[true,'b','g','abc'],steps:2},
 ...['match','search','matchAll','split'].map(method=>({name:method+' hook',source:`const p={get [Symbol.${method}](){mark(1);return function(v,limit){mark(2);return [this===p,v,limit]}}};return 'abc'.${method}(p,3)`,expected:[true,'abc',method==='split'?3:undefined],steps:2})),
 ...['match','search','matchAll','split'].map(method=>({name:method+' raw receiver',source:`const v={};const p={[Symbol.${method}](input){mark(1);return input===v}};return String.prototype.${method}.call(v,p)`,expected:true,steps:1})),
 {name:'search custom exec',source:`const r=/b/;r.exec=function(v){mark(1);return {get index(){mark(2);return 1}}};return 'abc'.search(r)`,expected:1,steps:2},
 {name:'search receiver and pattern conversion',source:`const v={toString(){mark(2);return 'abc'}};const p={get [Symbol.search](){mark(1);return null},toString(){mark(3);return 'b'}};return String.prototype.search.call(v,p)`,expected:1,steps:3},
 {name:'match receiver and pattern conversion',source:`const v={toString(){mark(2);return 'abc'}};const p={get [Symbol.match](){mark(1);return null},toString(){mark(3);return 'b'}};return Array.from(String.prototype.match.call(v,p))`,expected:['b'],steps:3},
 {name:'split receiver conversion',source:`const v={toString(){mark(1);return 'abc'}};return String.prototype.split.call(v,'b')`,expected:['a','c'],steps:1},
 {name:'matchAll flag checks',source:`const p={get [Symbol.match](){mark(1);return true},get flags(){mark(2);return {toString(){mark(3);return 'g'}}},get [Symbol.matchAll](){mark(4);return function(v){mark(5);return v}}};return 'abc'.matchAll(p)`,expected:'abc',steps:5},
 {name:'fallback created-regex hook',source:`Object.defineProperty(RegExp.prototype,Symbol.search,{get(){const saved=this;Object.defineProperty(RegExp.prototype,Symbol.search,{value:()=>{throw 'reread'}});mark(1);return function(v){mark(2);return [this===saved,this.source,v]}}});return 'abc'.search('b')`,expected:[true,'b','abc'],steps:2},
 {name:'throwing hook getter',source:`const p={get [Symbol.search](){mark(1);throw undefined}};try{'abc'.search(p)}catch(e){return e===undefined}`,expected:true,steps:1},
])("retains String pattern dispatch progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated String pattern dispatch prefix");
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
      if (index <= step) throw new Error("Repeated String pattern dispatch prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the converted receiver while the pattern is coerced", async () => {
  const source="const v={toString(){return 'x'.repeat(8000)}};const p={toString(){mark();return 'a'}};return String.prototype.search.call(v,p)";
  const entered=Promise.withResolvers<void>();const active=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;let snapshot:RunSnapshot;
  try{await active.pause();snapshot=JSON.parse(await dump(active));}
  finally{active.resume();expect(await active).toMatchObject({ok:true,returnValue:-1});}
  const bindings={mark:()=>{throw new Error("Repeated pattern conversion");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:-1});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})})).rejects.toMatchObject({code:"budgetExceeded"});
});
