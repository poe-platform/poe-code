import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "Promise result identity", source: "const promise=Promise.resolve(7);function tag(strings){mark();return promise}return tag`x`===promise;", expected: true},
  {name: "tag lookup and argument order", source: "const events=[];const object={get tag(){events.push('get');return function(strings,x){events.push('body');mark();return [events,this===object,x]}}};return object.tag`a${events.push('arg')}b`;", expected: [["get","arg","body"],true,2]},
  {name: "abrupt completion", source: "const log=[];function tag(strings){try{mark();throw new TypeError('tag')}finally{log.push('tag')}}try{return tag`x`}catch(e){return [e.name,log]}", expected: ["TypeError",["tag"]]},
  {name: "tag body", source: "function tag(strings){let total=0;for(let i=0;i<1000;i++)total+=i;mark();return total+strings[0].length}return tag`abc`;", expected: 499503},
  {name: "substitutions and receiver", source: "let n=0;const object={base:10,tag(strings,value){mark();return [this.base+value,n,strings.raw[0]]}};return object.tag`a${++n}b`;", expected: [11,1,"a"]},
  {name: "nested ordinary caller", source: "function tag(strings){mark();return strings[0]}function outer(){return tag`yes`}return outer();", expected: "yes"},
  {name: "nested tagged caller", source: "function inner(){mark();return 7}function outer(strings,x){return x+inner`ok`}return outer`a${3}b`;", expected: 10},
  {name: "partial argument", source: "let n=0;function tag(strings){mark();return ++n}function outer(x,y){return [x,y,n]}return outer(++n,tag`ok`);", expected: [1,2,2]},
])("resumes $name without repeating a tagged call", async ({source, expected}) => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {
    snapshot = JSON.parse(await dump(original));
    expect(snapshot.execution).toBeDefined();
    expect(Object.values(snapshot.heap ?? {}).some((node: any) => Object.values(node.expressionStates ?? {}).some(
      (state: any) => (state.kind === "tagged" || state.kind === "call" && state.tail === true) && state.frame !== undefined))).toBe(true);
  }
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, budget: new Budget({maxSteps: 100}), bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed tag repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("preserves template object identity through successive tagged checkpoints", async () => {
  const source = "function tag(strings){mark();return strings}function read(){return tag`a${2}b`}const first=read();return read()===first;";
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  let calls = 0;
  const original = run(source, {bindings: {mark: declareHostOperation(() => {if (++calls === 1) entered();}, "re-issue")}});
  await ready;
  await original.pause();
  let first;
  try {first = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: true});
  ready = new Promise<void>(resolve => {entered = resolve;});
  const resumed = run(source, {snapshot: first, bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await ready;
  await resumed.pause();
  let second;
  try {second = JSON.parse(await dump(resumed));}
  finally {resumed.resume();}
  expect(await resumed).toMatchObject({ok: true, returnValue: true});
  expect(await run(source, {snapshot: second, budget: new Budget({maxSteps: 100}), bindings: {
    mark: declareHostOperation(() => {throw new Error("Completed tag repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: true});
});
