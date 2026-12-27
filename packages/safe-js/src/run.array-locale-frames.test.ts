import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "length, element, method and result conversion", source: `const element={get toLocaleString(){mark(4);return function(){mark(5);return {toString(){mark(6);return 'x'}}}}};const a={get length(){mark(1);return {valueOf(){mark(2);return 1}}},get 0(){mark(3);return element}};return Array.prototype.toLocaleString.call(a)`, expected: "x", steps: 6},
  {name: "multiple elements with null and holes", source: `return [{toLocaleString(){mark(1);return 'a'}},null,,{toLocaleString(){mark(2);return 'b'}}].toLocaleString()`, expected: "a,,,b", steps: 2},
  {name: "formatter receiver and arguments", source: `const locales=['en'];const options={};const value={toLocaleString(l,o){mark(1);return [this===value,l===locales,o===options].join(':')}};return [value].toLocaleString(locales,options)`, expected: "true:true:true", steps: 1},
  {name: "captured formatter before method replacement", source: `const value={get toLocaleString(){Object.defineProperty(this,'toLocaleString',{value(){throw 'reread'}});mark(1);return function(){mark(2);return 'x'}}};return [value].toLocaleString()`, expected: "x", steps: 2},
  {name: "direct array cycle", source: `const a=[];a.push(a,{toLocaleString(){mark(1);return 'x'}});return a.toLocaleString()`, expected: ",x", steps: 1},
  {name: "mutual array cycle", source: `const a=[];const b=[a,{toLocaleString(){mark(1);return 'x'}}];a.push(b);return a.toLocaleString()`, expected: ",x", steps: 1},
  {name: "Symbol formatter result rejects during conversion", source: `try{return [{toLocaleString(){return {[Symbol.toPrimitive](){mark(1);return Symbol()}}}}].toLocaleString()}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "throwing formatter preserves identity", source: `const thrown={};try{[{toLocaleString(){mark(1);throw thrown}}].toLocaleString()}catch(e){return e===thrown}`, expected: true, steps: 1},
  {name: "captured length survives source growth", source: `const a=[{toLocaleString(){a.push(2);mark(1);return 'x'}}];return a.toLocaleString()`, expected: "x", steps: 1},
  {name: "captured length survives source shrink", source: `const a=[{toLocaleString(){a.length=1;mark(1);return 'x'}},2,3];return a.toLocaleString()`, expected: "x,,", steps: 1},
  {name: "non-callable formatter stops before later elements", source: `const a=[{get toLocaleString(){mark(1);return 1}}];Object.defineProperty(a,1,{get(){throw 'later'}});try{a.toLocaleString()}catch(e){return e instanceof TypeError}`, expected: true, steps: 1},
  {name: "captured result coercion hook", source: `return [{toLocaleString(){return {get toString(){Object.defineProperty(this,'toString',{value(){throw 'reread'}});mark(1);return function(){mark(2);return 'x'}}}}}].toLocaleString()`, expected: "x", steps: 2},
  {name: "two arguments are forwarded when omitted", source: `return [{toLocaleString(){mark(1);return arguments.length}}].toLocaleString()`, expected: "2", steps: 1},
  {name: "nested formatter", source: `return [{toLocaleString(){const text=[{toLocaleString(){mark(1);return 'inner'}}].toLocaleString();mark(2);return text}}].toLocaleString()`, expected: "inner", steps: 2},
  {name: "generator called by formatter", source: `function* g(){mark(1);yield 'a';mark(2);yield 'b'}const it=g();const value={toLocaleString(){return it.next().value}};return [value,value].toLocaleString()`, expected: "a,b", steps: 2},
  ...[{ctor:"Number",value:"7"},{ctor:"String",value:"'x'"},{ctor:"Boolean",value:"true"},{ctor:"BigInt",value:"7n"},{ctor:"Symbol",value:"Symbol('x')"}].map(({ctor,value})=>({name: ctor+" primitive getter and call receiver",source: `const value=${value};Object.defineProperty(${ctor}.prototype,'toLocaleString',{get(){const receiver=this;mark(1);return function(){mark(2);return this===value&&receiver===value?'ok':'bad'}}});return [value].toLocaleString()`,expected:"ok",steps:2})),
])("retains array locale progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step=1; step<=steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated array locale prefix");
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
      if (index <= step) throw new Error("Repeated array locale prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("retains the formatted prefix while a later formatter is suspended", async () => {
  const source = `const result=[{toLocaleString(){return 'a'.repeat(8000)}},{toLocaleString(){mark();return 'x'}}].toLocaleString();return result.length`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await entered.promise;
  let snapshot: RunSnapshot;
  try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: 8002});}
  const bindings = {mark: () => {throw new Error("Repeated locale formatter");}};
  expect(await run(source, {snapshot, bindings})).toMatchObject({ok: true, returnValue: 8002});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})}))
    .rejects.toMatchObject({code: "budgetExceeded"});
});
