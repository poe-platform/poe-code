import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "typed species result conversion", source: `const a=[3];a.constructor={[Symbol.species]:Int32Array};const r=a.map(n=>{mark(1);return {valueOf(){mark(2);return n}}});return Array.from(r)`, expected: [3], steps: 2},
  {name: "nested callbacks", source: `let visits=0;return [1,2].map(n=>{mark(++visits);return [n].map(x=>{mark(++visits);return x*2})})`, expected: [[2],[4]], steps: 4},
  {name: "empty reduce with getter mutation", source: `const a=new Proxy({length:2},{has(t,k){mark(Number(k)+1);return false}});try{return Array.prototype.reduce.call(a,()=>3)}catch(e){return e instanceof TypeError}`, expected: true, steps: 2},
  {name: "class species", source: `const a=[3];a.constructor={[Symbol.species]:class {constructor(n){mark(1);this.length=n}}};const r=a.map(n=>{mark(2);return n*2});return [r.length,r[0]]`, expected: [1,6], steps: 2},
  {name: "primitive constructor return", source: `const a=[3];a.constructor={[Symbol.species]:function(n){mark(1);this.length=n;return 3}};const r=a.map(n=>{mark(2);return n*2});return [r.length,r[0]]`, expected: [1,6], steps: 2},
  {name: "async callback prefix", source: `let visits=0;return await Promise.all([1,2].map(async n=>{mark(++visits);await Promise.resolve();return n*2}))`, expected: [2,4], steps: 2},
  {name: "generator callback", source: `function* gen(){mark(1);yield 3;mark(2);yield 4}const g=gen();return [1,2].map(g.next,g)`, expected: [{value:3,done:false},{value:4,done:false}], steps: 2},
  {name: "first reduce element", source: `const a=[,2,3];Object.defineProperty(a,1,{get(){mark(1);return 2}});return a.reduce((sum,n)=>{mark(2);return sum+n})`, expected: 5, steps: 2},
  {name: "boxed string receiver", source: `let visits=0;return Array.prototype.map.call('ab',(c,i,o)=>{mark(++visits);return [c,typeof o,Object.getPrototypeOf(o)===String.prototype]})`, expected: [["a","object",true],["b","object",true]], steps: 2},
  {name: "find retains original element", source: `const a=[{value:3}];return a.find((v,i)=>{a[i]=null;mark(1);return true}).value`, expected: 3, steps: 1},
  {name: "throwing callback", source: `try{[3].map(()=>{mark(1);throw new TypeError('stop')})}catch(e){return [e instanceof TypeError,e.message]}`, expected: [true,"stop"], steps: 1},
  {name: "awaited callback argument", source: `const cb=await Promise.resolve(n=>{mark(1);return n*2});return [3].map(await Promise.resolve(cb))`, expected: [6], steps: 1},
  ...[
    {method: "map", expression: "n*2", expected: [2,4]},
    {method: "filter", expression: "n===2", expected: [2]},
    {method: "some", expression: "n===2", expected: true},
    {method: "every", expression: "n<2", expected: false},
    {method: "find", expression: "n===2", expected: 2},
    {method: "findIndex", expression: "n===2", expected: 1},
    {method: "findLast", expression: "n===1", expected: 1},
    {method: "findLastIndex", expression: "n===1", expected: 0},
    {method: "flatMap", expression: "[n,n]", expected: [1,1,2,2]}
  ].map(({method,expression,expected})=>({name: method,source: `let visits=0;return [1,2].${method}(n=>{mark(++visits);return ${expression}})`,expected,steps:2})),
  {name: "reduce", source: `let visits=0;return [1,2].reduce((sum,n)=>{mark(++visits);return sum+n},0)`, expected: 3, steps: 2},
  {name: "reduceRight", source: `let visits=0;return [1,2].reduceRight((sum,n)=>{mark(++visits);return sum+n},0)`, expected: 3, steps: 2},
  {name: "forEach", source: `let visits=0;const values=[];[1,2].forEach(n=>{mark(++visits);values.push(n)});return values`, expected: [1,2], steps: 2},
  {name: "changed receiver", source: `let visits=0;const a=[1,2,3];const out=a.map((n,i,receiver)=>{if(i===0){a.push(4);delete a[1]}mark(++visits);return [n,receiver===a]});return [out.length,Object.keys(out),out[0],out[2]]`, expected: [3,["0","2"],[1,true],[3,true]], steps: 2},
  {name: "array-like length and property operations", source: `const receiver=new Proxy({0:3,get length(){mark(1);return 1}},{has(t,k){mark(2);return Reflect.has(t,k)},get(t,k,r){if(k==='0')mark(3);return Reflect.get(t,k,r)}});return Array.prototype.map.call(receiver,n=>{mark(4);return n*2})`, expected: [6], steps: 4},
  {name: "length conversion", source: `const receiver={0:3,get length(){mark(1);return {valueOf(){mark(2);return 1}}}};return Array.prototype.map.call(receiver,n=>{mark(3);return n*2})`, expected: [6], steps: 3},
  {name: "species and result definition", source: `const a=[3];const factory={get [Symbol.species](){mark(2);return function(){mark(3);return new Proxy({},{defineProperty(t,k,d){mark(5);return Reflect.defineProperty(t,k,d)}})}}};Object.defineProperty(a,'constructor',{get(){mark(1);return factory}});const result=a.map(n=>{mark(4);return n*2});return result[0]`, expected: 6, steps: 5},
  {name: "bound map", source: `let visits=0;return Array.prototype.map.bind([1,2])(n=>{mark(++visits);return n*2})`, expected: [2,4], steps: 2},
  {name: "flatMap result reads", source: `const mapped=new Proxy([3],{get(t,k,r){if(k==='length')mark(2);if(k==='0')mark(4);return Reflect.get(t,k,r)},has(t,k){mark(3);return Reflect.has(t,k)}});return [1].flatMap(()=>{mark(1);return mapped})`, expected: [3], steps: 4}
])("retains array callback progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array callback prefix");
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
      if (index <= step) throw new Error("Repeated array callback prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains a partial map result after the source and callback stop owning it", async () => {
  const source = `let value={payload:'a'.repeat(8000)};return [1,2].map(n=>{if(n===1){const result=value;value=null;return result}mark();return 2})`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  const expected = [{payload: 'a'.repeat(8000)},2];
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected}); }
  const bindings = {mark: () => {throw new Error("Repeated array callback");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: expected});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded", budget: "dataSize"});
});
