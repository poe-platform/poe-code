import {expect, it} from "vitest";
import {run} from "../run.js";
import {declareHostOperation, dump, type RunSnapshot} from "../index.js";

it.each(["undefined", "null", "3", "'text'", "true", "Symbol.for('receiver')"])(
  "preserves %s as the receiver of inherited super getters", async receiver => {
    expect(await run(`
      class Base { get value() { return this; } }
      class Middle extends Base {}
      class Derived extends Middle {
        named() { return super.value; }
        computed() { return super['value']; }
      }
      const receiver = ${receiver};
      return [Derived.prototype.named.call(receiver) === receiver,
        Derived.prototype.computed.call(receiver) === receiver];
    `)).toMatchObject({ok: true, returnValue: [true, true]});
  }
);

it.each(["super.method()", "super['method']()", "super.method`tag`"])(
  "preserves an undefined receiver through getter and invocation: %s", async expression => {
    expect(await run(`
      class Base { get method() {
        const receiver = this;
        return function() { return [receiver === undefined, this === undefined]; };
      } }
      class Derived extends Base { read() { return ${expression}; } }
      return Derived.prototype.read.call(undefined);
    `)).toMatchObject({ok: true, returnValue: [true, true]});
  }
);

it.each(["super.value += 1", "super.value++"])(
  "preserves an undefined receiver through super read and write: %s", async expression => {
    expect(await run(`
      const events = [];
      class Base {
        get value() { events.push(['get', this === undefined]); return 4; }
        set value(value) { events.push(['set', this === undefined, value]); }
      }
      class Derived extends Base { update() { ${expression}; } }
      Derived.prototype.update.call(undefined);
      return events;
    `)).toMatchObject({ok: true, returnValue: [['get', true], ['set', true, 5]]});
  }
);

it("passes an undefined receiver to a proxy in the super prototype chain", async () => {
  expect(await run(`
    const events = [];
    const base = new Proxy({get value() { 'use strict'; return this; }}, {
      get(target, key, receiver) { events.push(receiver === undefined); return Reflect.get(target, key, receiver); }
    });
    const object = {__proto__: base, read() { 'use strict'; return super.value; }};
    return [object.read.call(undefined) === undefined, events];
  `)).toMatchObject({ok: true, returnValue: [true, [true]]});
});

it.each([
  {
    name: "computed key and getter",
    source: `class Base { get value() { mark(2); return this === undefined; } }
      class Derived extends Base { read() {
        const key = {toString() { mark(1); return 'value'; }};
        return super[key];
      } }
      return Derived.prototype.read.call(undefined);`,
    expected: true
  },
  {
    name: "getter and returned method",
    source: `class Base { get method() {
        const receiver = this; mark(1);
        return function() { mark(2); return [receiver === undefined, this === undefined]; };
      } }
      class Derived extends Base { read() { return super.method(); } }
      return Derived.prototype.read.call(undefined);`,
    expected: [true, true]
  },
  {
    name: "compound getter and setter",
    source: `const events = []; class Base {
        get value() { events.push(this === undefined); mark(1); return 4; }
        set value(value) { events.push(this === undefined, value); mark(2); }
      }
      class Derived extends Base { update() { super.value += 1; } }
      Derived.prototype.update.call(undefined); return events;`,
    expected: [true, true, 5]
  }
])("retains the undefined super receiver across $name checkpoints", async ({source, expected}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= 2; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated super access");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => { throw new Error("Finished before checkpoint"); })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    for (let restore = 0; restore < 2; restore++)
      expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
        if (index <= step) throw new Error("Repeated super access");
      }}})).toMatchObject({ok: true, returnValue: expected});
  }
});
