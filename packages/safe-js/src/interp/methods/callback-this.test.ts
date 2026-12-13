import { describe, expect, it } from "vitest";

import { run } from "../../run.js";
import { dump } from "../../dump.js";
import { restore } from "../../restore.js";
import { serializeSafeJSSnapshot } from "../../snapshot/dump-format.js";
import { createSandboxClosure, createSandboxPromise } from "../values.js";

const callbackSites = [
  ...[
    "map",
    "filter",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "some",
    "every",
    "forEach",
    "flatMap"
  ].map((method) => ({
    name: `Array.${method}`,
    source: "[2, 5, -1, 0]",
    call: `source.${method}(visit, receiver, { wrong: true })`,
    omitted: `source.${method}(visit)`
  })),
  {
    name: "Map.forEach",
    source: 'new Map([["first", 2], ["second", 5]])',
    call: "source.forEach(visit, receiver, { wrong: true })",
    omitted: "source.forEach(visit)"
  },
  {
    name: "Set.forEach",
    source: "new Set([2, 5, -1, 0])",
    call: "source.forEach(visit, receiver, { wrong: true })",
    omitted: "source.forEach(visit)"
  },
  {
    name: "Array.from",
    source: "[2, 5, -1, 0]",
    call: "Array.from(source, visit, receiver, { wrong: true })",
    omitted: "Array.from(source, visit)"
  }
];

// Recorded with Node.js v26.15.0. Keep undefined results as JavaScript values.
const recorded: Record<string, { receiver: object; identity: object; lexical: object }> = { 'Array.map':
   { receiver:
      { result: [ 6, 15, -3, 0 ],
        seen: [ [ true, 2, 0, true, 3 ], [ true, 5, 1, true, 3 ], [ true, -1, 2, true, 3 ], [ true, 0, 3, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: [ 2, 5, -1, 0 ], seen: [ true, true, true, true ] },
     lexical: { result: [ 14, 35, -7, 0 ], seen: [ true, true, true, true ] } },
  'Array.filter':
   { receiver:
      { result: [ 2, 5, -1 ],
        seen: [ [ true, 2, 0, true, 3 ], [ true, 5, 1, true, 3 ], [ true, -1, 2, true, 3 ], [ true, 0, 3, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: [ 2, 5, -1 ], seen: [ true, true, true, true ] },
     lexical: { result: [ 2, 5, -1 ], seen: [ true, true, true, true ] } },
  'Array.find':
   { receiver: { result: 2, seen: [ [ true, 2, 0, true, 3 ] ], values: [ 2, 5, -1, 0 ], receiver: { scale: 3, calls: 1 } },
     identity: { result: 2, seen: [ true ] },
     lexical: { result: 2, seen: [ true ] } },
  'Array.findIndex':
   { receiver: { result: 0, seen: [ [ true, 2, 0, true, 3 ] ], values: [ 2, 5, -1, 0 ], receiver: { scale: 3, calls: 1 } },
     identity: { result: 0, seen: [ true ] },
     lexical: { result: 0, seen: [ true ] } },
  'Array.findLast':
   { receiver: { result: -1, seen: [ [ true, 0, 3, true, 3 ], [ true, -1, 2, true, 3 ] ], values: [ 2, 5, -1, 0 ], receiver: { scale: 3, calls: 2 } },
     identity: { result: -1, seen: [ true, true ] },
     lexical: { result: -1, seen: [ true, true ] } },
  'Array.findLastIndex':
   { receiver: { result: 2, seen: [ [ true, 0, 3, true, 3 ], [ true, -1, 2, true, 3 ] ], values: [ 2, 5, -1, 0 ], receiver: { scale: 3, calls: 2 } },
     identity: { result: 2, seen: [ true, true ] },
     lexical: { result: 2, seen: [ true, true ] } },
  'Array.some':
   { receiver: { result: true, seen: [ [ true, 2, 0, true, 3 ] ], values: [ 2, 5, -1, 0 ], receiver: { scale: 3, calls: 1 } },
     identity: { result: true, seen: [ true ] },
     lexical: { result: true, seen: [ true ] } },
  'Array.every':
   { receiver:
      { result: false,
        seen: [ [ true, 2, 0, true, 3 ], [ true, 5, 1, true, 3 ], [ true, -1, 2, true, 3 ], [ true, 0, 3, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: false, seen: [ true, true, true, true ] },
     lexical: { result: false, seen: [ true, true, true, true ] } },
  'Array.forEach':
   { receiver:
      { result: undefined,
        seen: [ [ true, 2, 0, true, 3 ], [ true, 5, 1, true, 3 ], [ true, -1, 2, true, 3 ], [ true, 0, 3, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: undefined, seen: [ true, true, true, true ] },
     lexical: { result: undefined, seen: [ true, true, true, true ] } },
  'Array.flatMap':
   { receiver:
      { result: [ 6, 15, -3, 0 ],
        seen: [ [ true, 2, 0, true, 3 ], [ true, 5, 1, true, 3 ], [ true, -1, 2, true, 3 ], [ true, 0, 3, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: [ 2, 5, -1, 0 ], seen: [ true, true, true, true ] },
     lexical: { result: [ 14, 35, -7, 0 ], seen: [ true, true, true, true ] } },
  'Map.forEach':
   { receiver:
      { result: undefined,
        seen: [ [ true, 2, 'first', true, 3 ], [ true, 5, 'second', true, 3 ] ],
        values: [ [ 'first', 2 ], [ 'second', 5 ] ],
        receiver: { scale: 3, calls: 2 } },
     identity: { result: undefined, seen: [ true, true ] },
     lexical: { result: undefined, seen: [ true, true ] } },
  'Set.forEach':
   { receiver:
      { result: undefined,
        seen: [ [ true, 2, 2, true, 3 ], [ true, 5, 5, true, 3 ], [ true, -1, -1, true, 3 ], [ true, 0, 0, true, 3 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: undefined, seen: [ true, true, true, true ] },
     lexical: { result: undefined, seen: [ true, true, true, true ] } },
  'Array.from':
   { receiver:
      { result: [ 6, 15, -3, 0 ],
        seen: [ [ true, 2, 0, false, 2 ], [ true, 5, 1, false, 2 ], [ true, -1, 2, false, 2 ], [ true, 0, 3, false, 2 ] ],
        values: [ 2, 5, -1, 0 ],
        receiver: { scale: 3, calls: 4 } },
     identity: { result: [ 2, 5, -1, 0 ], seen: [ true, true, true, true ] },
     lexical: { result: [ 14, 35, -7, 0 ], seen: [ true, true, true, true ] } } };

const recordedReductions: Record<string, object> = { reduce:
   { result: { total: 16 },
     initialValue: { total: 16 },
     seen: [ [ true, true, 0, true ], [ true, true, 1, true ], [ true, true, 2, true ], [ true, true, 3, true ] ],
     same: true,
     source: [ 2, 5, -1, 0 ] },
  reduceRight:
   { result: { total: 16 },
     initialValue: { total: 16 },
     seen: [ [ true, true, 3, true ], [ true, true, 2, true ], [ true, true, 1, true ], [ true, true, 0, true ] ],
     same: true,
     source: [ 2, 5, -1, 0 ] } };

describe.each(callbackSites)("$name callback this", ({ name, source: input, call, omitted }) => {
  it("preserves receiver identity, mutation, arguments, and recorded output", async () => {
    const source = `
      const source = ${input};
      const receiver = { scale: 3, calls: 0 };
      const seen = [];
      function visit(value, key, collection) {
        this.calls++;
        seen.push([this === receiver, value, key, collection === source, arguments.length]);
        return value * this.scale;
      }
      const result = ${call};
      return { result, seen, values: Array.from(source), receiver };
    `;
    const expected = recorded[name]!.receiver;
    const original = await run(source);
    expect(original).toMatchObject({ ok: true, returnValue: expected });
    if (name === "Array.map" || name === "Map.forEach") {
      const snapshot = JSON.parse(serializeSafeJSSnapshot(original.snapshot));
      await expect(run(source, { snapshot })).resolves.toMatchObject({
        ok: true,
        returnValue: expected
      });
    }
  });

  it.each(name === "Array.map" ? ["undefined", "null", "false", "0", '"receiver"', "17"] : ["null"])(
    "preserves the exact %s receiver without coercion",
    async (receiver) => {
      const source = `
        const source = ${input};
        const receiver = ${receiver};
        const seen = [];
        function visit(value) {
          seen.push(this === receiver);
          return value;
        }
        const result = ${call};
        return { result, seen };
      `;
      const expected = recorded[name]!.identity;
      await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
    }
  );

  it("uses undefined when thisArg is omitted", async () => {
    const source = `
      const source = ${input};
      const seen = [];
      function visit(value) {
        seen.push(this === undefined);
        return value;
      }
      const result = ${omitted};
      return { result, seen };
    `;
    const expected = recorded[name]!.identity;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(["arrow", "bound"])("does not replace %s this", async (kind) => {
    const callback =
      kind === "arrow"
        ? "const visit = (value) => { seen.push(this === lexical); return value * this.scale; };"
        : `function callback(value) {
            seen.push(this === lexical);
            return value * this.scale;
          }
          const visit = callback.bind(lexical);`;
    const source = `
      const lexical = { scale: 7 };
      function outer() {
        const source = ${input};
        const receiver = { scale: 3 };
        const seen = [];
        ${callback}
        const result = ${call};
        return { result, seen };
      }
      return outer.call(lexical);
    `;
    const expected = recorded[name]!.lexical;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });
});

describe("callback argument positions and replay", () => {
  it.each([
    ["map", "ordinary"],
    ["map", "arrow"],
    ["map", "bound"],
    ["from", "ordinary"],
    ["from", "arrow"],
    ["from", "bound"]
  ])("restores %s %s callback this across an active await checkpoint", async (method, kind) => {
    const callback = `async ${kind === "arrow" ? "(value, index) =>" : "function (value, index)"} {
      const before = this === receiver;
      await wait();
      return [before, this === receiver, value * this.scale, index];
    }`;
    const source = `
      const receiver = { scale: 3 };
      async function outer() {
        const values = [2, 5, -1, 0];
        const callback = ${callback};
        const visit = ${kind === "bound" ? "callback.bind(receiver)" : "callback"};
        const supplied = ${kind === "ordinary" ? "receiver" : "{ scale: 99 }"};
        return await Promise.all(${method === "map" ? "values.map(visit, supplied)" : "Array.from(values, visit, supplied)"});
      }
      return await outer.call(receiver);
    `;
    const expected = [ [ true, true, 6, 0 ], [ true, true, 15, 1 ], [ true, true, -3, 2 ], [ true, true, 0, 3 ] ];
    let release!: (value: undefined) => void;
    const pending = new Promise<undefined>((resolve) => {
      release = resolve;
    });
    const original = run(source, {
      bindings: {
        wait: createSandboxClosure({
          async: true,
          call: () => createSandboxPromise(pending),
          name: "wait"
        })
      }
    });
    let checkpoint;
    try {
      checkpoint = JSON.parse(await dump(original));
    } finally {
      release(undefined);
    }
    expect(checkpoint.pendingAwaits.length).toBeGreaterThan(0);
    await expect(original).resolves.toMatchObject({ ok: true, returnValue: expected });
    await expect(
      run(source, {
        bindings: {
          wait: createSandboxClosure({
            async: true,
            call: () => createSandboxPromise(Promise.resolve(undefined)),
            name: "wait"
          })
        },
        snapshot: restore(checkpoint, { source })
      })
    ).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(["reduce", "reduceRight"])("keeps %s initialValue separate from this", async (method) => {
    const source = `
      const source = [2, 5, -1, 0];
      const initialValue = { total: 10 };
      const seen = [];
      const result = source.${method}(function (accumulator, value, index, array) {
        seen.push([this === undefined, accumulator === initialValue, index, array === source]);
        accumulator.total += value;
        return accumulator;
      }, initialValue, { wrong: true });
      return { result, initialValue, seen, same: result === initialValue, source };
    `;
    const expected = recordedReductions[method];
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(["sort", "toSorted"])(
    "ignores extra %s comparator receiver arguments",
    async (method) => {
      const source = `
      const source = [5, 2, -1, 0];
      let correctThis = true;
      let comparatorCalled = false;
      const result = source.${method}(function (left, right) {
        comparatorCalled = true;
        correctThis = correctThis && this === undefined;
        return left - right;
      }, { wrong: true });
      return { result, correctThis, comparatorCalled, source };
    `;
      const expected = {
        result: [-1, 0, 2, 5],
        correctThis: true,
        comparatorCalled: true,
        source: method === "sort" ? [-1, 0, 2, 5] : [5, 2, -1, 0]
      };
      const actual = await run(source);
      expect(actual).toMatchObject({ ok: true, returnValue: expected });
    }
  );

  it("keeps bound arguments and binding across completed replay", async () => {
    const source = `
      const receiver = { scale: 7 };
      function visit(prefix, value, index, array) {
        return [prefix, value * this.scale, index, array === values, this === receiver];
      }
      const values = [2, 5, -1, 0];
      return values.map(visit.bind(receiver, "bound"), { scale: 3 });
    `;
    const expected = [ [ 'bound', 14, 0, true, true ], [ 'bound', 35, 1, true, true ], [ 'bound', -7, 2, true, true ], [ 'bound', 0, 3, true, true ] ];
    const original = await run(source);
    expect(original).toMatchObject({ ok: true, returnValue: expected });
    const snapshot = JSON.parse(serializeSafeJSSnapshot(original.snapshot));
    await expect(run(source, { snapshot })).resolves.toMatchObject({
      ok: true,
      returnValue: expected
    });
  });
});
