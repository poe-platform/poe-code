import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../index.js";

// KeyedBindingInitialization and IteratorBindingInitialization resolve a var
// binding before reading its source value, even through a with environment.
it.each([
  ["object", "var {x: value = fallback()} = source", '{get x(){events.push("read");delete holder.value;return undefined}}', 7, ["resolve", "read", "default"]],
  ["array", "var [value = fallback()] = source", '{[Symbol.iterator](){return {next(){events.push("read");delete holder.value;return {done:true}}}}}', 7, ["resolve", "read", "default"]],
  ["object rest", "var {...value} = source", '{get x(){events.push("read");delete holder.value;return 7}}', {x: 7}, ["resolve", "read"]],
  ["array rest", "var [...value] = source", '{[Symbol.iterator](){return {next(){events.push("read");delete holder.value;return {done:true}}}}}', [], ["resolve", "read"]]
])("resolves a var %s target before source access", async (_name, declaration, initializer, value, events) => {
  const body = `var value="outer";const events=[];const holder={value:"inner"};
    const env=new Proxy(holder,{has(o,k){if(k==="value")events.push("resolve");return Reflect.has(o,k)}});
    const source=${initializer};function fallback(){events.push("default");return 7}
    with(env){${declaration}}return [events,value,holder.value];`;
  expect(await run(`return Function(${JSON.stringify(body)})();`))
    .toMatchObject({ok: true, returnValue: [events, "outer", value]});
});

it.each([
  ["array object", "var [value=(delete holder.value,yield 1)]=[]", '{value:"inner"}', ["outer",7]],
  ["object object", "var {x:value=(delete holder.value,yield 1)}={}", '{value:"inner"}', ["outer",7]],
  ["array lexical", 'var [value=(holder.value="inner",yield 1)]=[]', '{}', [7,"inner"]],
  ["object lexical", 'var {x:value=(holder.value="inner",yield 1)}={}', '{}', [7,"inner"]]
])("retains a var %s reference through repeated checkpoints", async (_name, declaration, holder, expected) => {
  const body = `var value="outer";const holder=${holder};with(holder){${declaration}}return [value,holder.value];`;
  const source = `const make=(function*(){}).constructor;const iterator=make(${JSON.stringify(body)})();
    iterator.next();await wait();return iterator.next(7).value;`;
  let snapshot;
  for (let cycle=0; cycle<3; cycle++) {
    let finish!: () => void;
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {entered=resolve;});
    const running = run(source, {snapshot, bindings: {
      wait: declareHostOperation(() => new Promise<void>(resolve => {finish=resolve;entered();}), "re-issue")
    }});
    await Promise.race([ready, running]);
    try {snapshot=JSON.parse(await dump(running));}
    finally {finish();}
    expect(await running).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each(["let [value=7]=[]", "const {x:value=7}={}"])("initializes lexical bindings without consulting with: %s", async declaration => {
  const body = `const holder={value:"inner"};with(holder){${declaration};return [value,holder.value]}`;
  expect(await run(`return Function(${JSON.stringify(body)})();`))
    .toMatchObject({ok: true, returnValue: [7,"inner"]});
});
