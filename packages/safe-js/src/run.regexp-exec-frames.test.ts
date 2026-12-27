import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
 {name:"cursor hook getter",source:`const r=/a/g;r.lastIndex={get [Symbol.toPrimitive](){mark(1);return function(hint){mark(2);return 2}}};const x=r.exec('aba');return [x.index,r.lastIndex]`,expected:[2,3],steps:2},
 {name:"changing exec getter",source:`const r={get exec(){Object.defineProperty(this,'exec',{get(){throw 'reread'}});mark(1);return function(){mark(2);return null}}};return RegExp.prototype.test.call(r,'a')`,expected:false,steps:2},
 {name:"invalid custom exec result",source:`const r={exec(){mark(1);return 1}};try{RegExp.prototype.test.call(r,'a')}catch(e){return e instanceof TypeError}`,expected:true,steps:1},
 {name:"input changes cursor",source:`const r=/a/g;r.lastIndex=0;const x=r.exec({toString(){r.lastIndex=2;mark(1);return 'aba'}});return [x.index,r.lastIndex]`,expected:[2,3],steps:1},
 {name:"nested regular expressions",source:`const r=/a/g;r.lastIndex={valueOf(){const x=/b/.exec({toString(){mark(1);return 'b'}});mark(2);return x.index}};return r.exec('aba').index`,expected:0,steps:2},
 {name:"bound test",source:`const r=/a/g;const test=r.test.bind(r);r.lastIndex={valueOf(){mark(1);return 2}};return [test('aba'),r.lastIndex]`,expected:[true,3],steps:1},
 {name:"input conversion",source:`const r=/a/g;const x=r.exec({toString(){mark(1);return 'aba'}});return [x[0],x.index,r.lastIndex]`,expected:['a',0,1],steps:1},
 {name:"cursor conversion",source:`const r=/a/g;r.lastIndex={valueOf(){mark(1);return 2}};const x=r.exec('aba');return [x.index,r.lastIndex]`,expected:[2,3],steps:1},
 {name:"mutating cursor",source:`const r=/a/g;const cursor={valueOf(){r.lastIndex=0;mark(1);return 2}};r.lastIndex=cursor;const x=r.exec('aba');return [x.index,r.lastIndex]`,expected:[2,3],steps:1},
 {name:"successive coercions",source:`const r=/a/g;const x=r.exec({toString(){mark(1);r.lastIndex={valueOf(){mark(2);return 2}};return 'aba'}});return [x.index,r.lastIndex]`,expected:[2,3],steps:2},
 {name:"test getter and callback",source:`const r={get exec(){mark(1);return function(s){mark(2);return {value:s}}}};return RegExp.prototype.test.call(r,'a')`,expected:true,steps:2},
 {name:"test native cursor",source:`const r=/a/g;r.lastIndex={valueOf(){mark(1);return 2}};return [r.test('aba'),r.lastIndex]`,expected:[true,3],steps:1},
 {name:"test noncallable exec fallback",source:`const r=/a/g;Object.defineProperty(r,'exec',{get(){mark(1);return 3}});r.lastIndex={valueOf(){mark(2);return 2}};return [r.test('aba'),r.lastIndex]`,expected:[true,3],steps:2},
 {name:"throwing cursor",source:`const r=/a/g;r.lastIndex={valueOf(){mark(1);throw undefined}};try{r.exec('a')}catch(e){return e===undefined}`,expected:true,steps:1},
])("retains RegExp execution progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated RegExp execution prefix");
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
      if (index <= step) throw new Error("Repeated RegExp execution prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
