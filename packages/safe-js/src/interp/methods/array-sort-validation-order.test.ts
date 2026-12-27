import { expect, it } from "vitest";
import { declareHostOperation, dump, run } from "../../index.js";

it.each(["sort", "toSorted"])("%s rejects invalid comparators before observing the receiver", async method => {
  const source = `
    const events=[];
    const receiver={get length(){events.push('length');throw 'length read'}};
    const invalid=[null,true,false,'',/a/,42,42n,[],{},Symbol()];
    const errors=[];
    for(const compare of invalid){
      try{Array.prototype.${method}.call(receiver,compare)}catch(error){errors.push(error.name)}
    }
    return [events,errors];
  `;
  const expected = [[], Array(10).fill("TypeError")];
  expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
});

it.each(["sort", "toSorted"])("%s still reads length after accepting the comparator", async method => {
  const source = `
    const events=[];
    for(const compare of [undefined,()=>0]){
      const receiver={get length(){events.push('length');return 0}};
      Array.prototype.${method}.call(receiver,compare);
    }
    return events;
  `;
  expect(await run(source)).toMatchObject({ ok: true, returnValue: ["length", "length"] });
});

it.each([0, 1, 1.9, -1, NaN])("sort leaves indices untouched when length %s converts to at most one", async length => {
  expect(await run(`const events = [];
    const receiver = {
      get length() { events.push("length"); return ${length}; },
      get 0() { throw "index read"; },
      set 0(value) { throw "index written"; }
    };
    const result = Array.prototype.sort.call(receiver, () => { throw "compared"; });
    return [result === receiver, events];`))
    .toMatchObject({ok: true, returnValue: [true, ["length"]]});
});

it("sort observes only a singleton proxy's length", async () => {
  expect(await run(`const events = [];
    const receiver = new Proxy({length: 1, 0: 7}, {
      get(target, key) { events.push("get:" + key); return target[key]; },
      has() { throw "has"; }, set() { throw "set"; },
      deleteProperty() { throw "delete"; }
    });
    const result = Array.prototype.sort.call(receiver);
    return [result === receiver, events];`))
    .toMatchObject({ok: true, returnValue: [true, ["get:length"]]});
});

it("sort leaves a singleton array accessor untouched", async () => {
  expect(await run(`const array = [0];
    Object.defineProperty(array, "0", {get() { throw "index read"; }});
    return array.sort() === array;`))
    .toMatchObject({ok: true, returnValue: true});
});

it("sort returns frozen singleton arrays and boxed single-character strings", async () => {
  expect(await run(`const array = Object.freeze([7]);
    const boxed = Array.prototype.sort.call("x");
    return [array.sort() === array, boxed instanceof String, boxed.valueOf()];`))
    .toMatchObject({ok: true, returnValue: [true, true, "x"]});
});

it("sort still observes index zero for length two", async () => {
  expect(await run(`const marker = {};
    try { Array.prototype.sort.call({length: 2, get 0() { throw marker; }}); }
    catch (error) { return error === marker; }`))
    .toMatchObject({ok: true, returnValue: true});
});

it("toSorted still reads a singleton before copying it", async () => {
  expect(await run(`const events = [];
    const receiver = {get length() { events.push("length"); return 1; },
      get 0() { events.push("index"); return 7; }};
    const result = Array.prototype.toSorted.call(receiver);
    return [result, events];`))
    .toMatchObject({ok: true, returnValue: [[7], ["length", "index"]]});
});

it("preserves singleton sort behavior after restoring without repeating prior work", async () => {
  const source = `const receiver = Object.freeze([7]); mark();
    return receiver.sort() === receiver;`;
  const entered = Promise.withResolvers<void>();
  const execution = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, execution.then(() => { throw new Error("Finished before checkpoint"); })]);
  let snapshot;
  try { await execution.pause(); snapshot = JSON.parse(await dump(execution)); }
  finally { execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: true}); }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => { throw new Error("Repeated mark"); }, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: true});
  }
});
