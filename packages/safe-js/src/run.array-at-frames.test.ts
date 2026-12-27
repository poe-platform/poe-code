import {expect, it} from "vitest";
import {declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length, index conversion and getter", source: `return Array.prototype.at.call({get length(){mark(1);return {valueOf(){mark(2);return 1}}},get 0(){mark(4);return 3}},{valueOf(){mark(3);return 0}})`, expected: 3, steps: 4},
  {name: "empty array still converts index", source: `const thrown={};try{[].at({valueOf(){mark(1);throw thrown}})}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "inherited getter", source: `const a=Object.create({get 0(){mark(1);return 3}});a.length=1;return Array.prototype.at.call(a,0)`, expected: 3, steps: 1},
  {name: "bound at", source: `return Array.prototype.at.bind({length:1,get 0(){mark(1);return 3}})(-1)`, expected: 3, steps: 1},
  {name: "length captured before index grows source", source: `const a=[1,2];return a.at({valueOf(){a.push(3);mark(1);return -1}})`, expected: 2, steps: 1},
  {name: "changed conversion hook", source: `const index={get valueOf(){Object.defineProperty(this,'valueOf',{value:()=>{throw 'reread'}});mark(1);return function(){mark(2);return 0}}};return [3].at(index)`, expected: 3, steps: 2},
  {name: "nested at", source: `return Array.prototype.at.call({length:1,get 0(){const r=Array.prototype.at.call({length:1,get 0(){mark(1);return 3}},0);mark(2);return r}},0)`, expected: 3, steps: 2},
  {name: "out of range skips getter", source: `return Array.prototype.at.call({length:1,get 0(){throw 'unused'}},{valueOf(){mark(1);return Infinity}})`, expected: undefined, steps: 1},
  {name: "negative index outside array is not clamped", source: `return Array.prototype.at.call({length:1,get 0(){throw 'unused'}},{valueOf(){mark(1);return -2}})`, expected: undefined, steps: 1},
  {name: "proxy getters without has trap", source: `const a=new Proxy([3],{has(){throw 'unexpected has'},get(t,k,r){if(k==='length')mark(1);if(k==='0')mark(2);return Reflect.get(t,k,r)}});return a.at(-1)`, expected: 3, steps: 2},
  {name: "boxed string receiver", source: `return Array.prototype.at.call('abc',{valueOf(){mark(1);return -1}})`, expected: "c", steps: 1},
  {name: "generator called by getter", source: `function* gen(){mark(1);yield 3}const g=gen();return Array.prototype.at.call({length:1,get 0(){return g.next().value}},0)`, expected: 3, steps: 1},
  {name: "BigInt conversion rejected before element read", source: `try{Array.prototype.at.call({length:1,get 0(){throw 'unused'}},{valueOf(){mark(1);return 0n}})}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
])("retains array at progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated at prefix");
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
      if (index <= step) throw new Error("Repeated at prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
