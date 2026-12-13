import { describe, expect, it } from "vitest";

import { dump } from "./dump.js";
import { inspectSnapshotMigration, migrateSnapshot } from "./migrate.js";
import { restore } from "./restore.js";
import { run } from "./run.js";
import { EXECUTION_SEMANTICS } from "./snapshot/dump-format.js";

// Recorded with Node.js v26.15.0; retain undefined values as JS data.
const compoundCases = [ { operator: '+=', value: 14 },
  { operator: '-=', value: 10 },
  { operator: '*=', value: 24 },
  { operator: '/=', value: 6 },
  { operator: '%=', value: 0 },
  { operator: '**=', value: 144 },
  { operator: '&=', value: 0 },
  { operator: '|=', value: 14 },
  { operator: '^=', value: 14 },
  { operator: '<<=', value: 48 },
  { operator: '>>=', value: 3 },
  { operator: '>>>=', value: 3 } ];
const referenceFailures = [ { operator: '=', expected: [ 'right', 'ReferenceError' ] },
  { operator: '+=', expected: [ 'ReferenceError' ] },
  { operator: '&&=', expected: [ 'ReferenceError' ] },
  { operator: '||=', expected: [ 'ReferenceError' ] },
  { operator: '??=', expected: [ 'ReferenceError' ] } ];

describe("assignment reference evaluation", () => {
  it.each([
    Number.MAX_SAFE_INTEGER + 1,
    -(Number.MAX_SAFE_INTEGER + 1),
    1e100,
    -1e100,
    Number.MAX_VALUE / 4,
    -0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY
  ])("preserves numeric operand %s through host replay and migration inspection", async (input) => {
    const source = "let value = await load(); value *= 3; effect(value); return value;";
    let reads = 0;
    const effects: number[] = [];
    const bindings = {
      load: async () => {
        reads += 1;
        return input;
      },
      effect: (value: number) => {
        effects.push(value);
      }
    };
    const original = await run(source, { bindings });
    expect(original.returnValue).toBe(input * 3);
    const snapshot = JSON.parse(await dump(original));
    expect(inspectSnapshotMigration(snapshot, { source }).unresolvedCalls).toEqual([]);
    const result = await run(source, { snapshot: restore(snapshot, { source }), bindings });
    expect(result.returnValue).toBe(input * 3);
    expect(reads).toBe(1);
    expect(effects).toEqual([input * 3]);
  });

  it.each(compoundCases)("reads the member before the RHS for $operator", async ({ operator, value }) => {
    for (const shape of ["{ value: 12 }", "[12]"]) {
      const key = shape.startsWith("[") ? "0" : '"value"';
      const source = `
        const original = ${shape};
        let target = original;
        const trace = [];
        function base() { trace.push("base"); return target; }
        function key() { trace.push("key"); return ${key}; }
        function right() {
          trace.push("right");
          original[${key}] = 96;
          target = ${shape};
          return 2;
        }
        const assigned = base()[key()] ${operator} right();
        return [assigned, original[${key}], target[${key}], trace];
      `;
      await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: [value, value, 12, ["base", "key", "right"]] });
    }
  });

  it.each([ { operator: '=', initial: '0', expected: [ [ 'right', 'TypeError' ], 0 ] },
  { operator: '=', initial: '1', expected: [ [ 'right', 'TypeError' ], 1 ] },
  { operator: '=', initial: 'null', expected: [ [ 'right', 'TypeError' ], null ] },
  { operator: '=', initial: 'undefined', expected: [ [ 'right', 'TypeError' ], undefined ] },
  { operator: '+=', initial: '0', expected: [ [ 'right', 'TypeError' ], 0 ] },
  { operator: '+=', initial: '1', expected: [ [ 'right', 'TypeError' ], 1 ] },
  { operator: '+=', initial: 'null', expected: [ [ 'right', 'TypeError' ], null ] },
  { operator: '+=', initial: 'undefined', expected: [ [ 'right', 'TypeError' ], undefined ] },
  { operator: '&&=', initial: '0', expected: [ [ 0 ], 0 ] },
  { operator: '&&=', initial: '1', expected: [ [ 'right', 'TypeError' ], 1 ] },
  { operator: '&&=', initial: 'null', expected: [ [ null ], null ] },
  { operator: '&&=', initial: 'undefined', expected: [ [ undefined ], undefined ] },
  { operator: '||=', initial: '0', expected: [ [ 'right', 'TypeError' ], 0 ] },
  { operator: '||=', initial: '1', expected: [ [ 1 ], 1 ] },
  { operator: '||=', initial: 'null', expected: [ [ 'right', 'TypeError' ], null ] },
  { operator: '||=', initial: 'undefined', expected: [ [ 'right', 'TypeError' ], undefined ] },
  { operator: '??=', initial: '0', expected: [ [ 0 ], 0 ] },
  { operator: '??=', initial: '1', expected: [ [ 1 ], 1 ] },
  { operator: '??=', initial: 'null', expected: [ [ 'right', 'TypeError' ], null ] },
  { operator: '??=', initial: 'undefined', expected: [ [ 'right', 'TypeError' ], undefined ] } ])("orders constant assignment failures for $operator with $initial", async ({ operator, initial, expected }) => {
    const source = `
        const trace = [];
        const value = ${initial};
        function right() { trace.push("right"); return 2; }
        try { trace.push(value ${operator} right()); }
        catch (error) { trace.push(error.name); }
        return [trace, value];
      `;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(["let", "const"])("checks the %s temporal dead zone at the right operation", async kind => {
    for (const { operator, expected } of referenceFailures) {
      const source = `
        const trace = [];
        function right() { trace.push("right"); return 2; }
        try {
          value ${operator} right();
          ${kind} value = 1;
        } catch (error) { trace.push(error.name); }
        return trace;
      `;
      await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
    }
  });

  it.each(referenceFailures)("orders unresolved writes for $operator", async ({ operator, expected }) => {
    const source = `
      const trace = [];
      function right() { trace.push("right"); return 2; }
      try { missing ${operator} right(); }
      catch (error) { trace.push(error.name); }
      return trace;
    `;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it("keeps a member's original value across an awaited RHS and completed replay", async () => {
    const source = `
      const target = { value: 12 };
      async function right() {
        target.value = 96;
        return await read();
      }
      const result = target.value += await right();
      return [result, target.value];
    `;
    let reads = 0;
    const bindings = {
      read: async () => {
        reads += 1;
        return 2;
      }
    };
    const expected = [ 14, 14 ];
    const original = await run(source, { bindings });
    expect(original).toMatchObject({ ok: true, returnValue: expected });
    const snapshot = JSON.parse(await dump(original));
    const result = await run(source, {
      bindings,
      snapshot: restore(snapshot, { source })
    });
    expect(result).toMatchObject({ ok: true, returnValue: expected });
    expect(reads).toBe(1);
  });

  it("preserves existing own-property flags when assigning arguments.length", async () => {
    const source = `
      function inspect(first, second) {
        arguments.length = 1;
        return [arguments.length, Object.keys(arguments)];
      }
      return inspect(10, 20);
    `;
    const expected = [ 1, [ '0', '1' ] ];
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([ { operator: '=', expected: [ 'right', 'TypeError' ] },
  { operator: '+=', expected: [ 'TypeError' ] },
  { operator: '&&=', expected: [ 'TypeError' ] } ])("reads restricted arguments accessors only when required for $operator", async ({ operator, expected }) => {
    const source = `
      const trace = [];
      function inspect() {
        function right() { trace.push("right"); return 2; }
        try { arguments.callee ${operator} right(); }
        catch (error) { trace.push(error.name); }
      }
      inspect();
      return trace;
    `;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it("uses the captured RegExp.lastIndex for compound writes and updates", async () => {
    const source = `
      const expression = /text/g;
      expression.lastIndex = 12;
      const assigned = expression.lastIndex += (expression.lastIndex = 2);
      const previous = expression.lastIndex++;
      return [assigned, previous, expression.lastIndex];
    `;
    const expected = [ 14, 14, 15 ];
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([ { operator: '=', target: '"text"', key: '"length"', expected: [ 'right', 'TypeError' ] },
  { operator: '=', target: '"text"', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '=', target: '42', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '=', target: 'true', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '+=', target: '"text"', key: '"length"', expected: [ 'right', 'TypeError' ] },
  { operator: '+=', target: '"text"', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '+=', target: '42', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '+=', target: 'true', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '&&=', target: '"text"', key: '"length"', expected: [ 'right', 'TypeError' ] },
  { operator: '&&=', target: '"text"', key: '"missing"', expected: [ undefined ] },
  { operator: '&&=', target: '42', key: '"missing"', expected: [ undefined ] },
  { operator: '&&=', target: 'true', key: '"missing"', expected: [ undefined ] },
  { operator: '||=', target: '"text"', key: '"length"', expected: [ 4 ] },
  { operator: '||=', target: '"text"', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '||=', target: '42', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '||=', target: 'true', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '??=', target: '"text"', key: '"length"', expected: [ 4 ] },
  { operator: '??=', target: '"text"', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '??=', target: '42', key: '"missing"', expected: [ 'right', 'TypeError' ] },
  { operator: '??=', target: 'true', key: '"missing"', expected: [ 'right', 'TypeError' ] } ])("orders primitive property writes for $target[$key] $operator", async ({ operator, target, key, expected }) => {
    const source = `
          const trace = [];
          const target = ${target};
          function right() { trace.push("right"); return 2; }
          try { trace.push(target[${key}] ${operator} right()); }
          catch (error) { trace.push(error.name); }
          return trace;
        `;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(compoundCases)("coerces captured operands after the RHS for $operator", async ({ operator, value }) => {
    const source = `
      const trace = [];
      const original = { valueOf() { trace.push("left"); return 12; } };
      const target = { value: original };
      function right() {
        trace.push("right");
        target.value = 96;
        return { valueOf() { trace.push("operand"); return 2; } };
      }
      const result = target.value ${operator} right();
      return [result, target.value, trace];
    `;
    const expected = [value, value, ["right", "left", "operand"]];
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([ { expression: '++value', kind: 'let', expected: [ 'coerce', 13 ] },
  { expression: '++value', kind: 'const', expected: [ 'coerce', 'TypeError' ] },
  { expression: 'value++', kind: 'let', expected: [ 'coerce', 12 ] },
  { expression: 'value++', kind: 'const', expected: [ 'coerce', 'TypeError' ] },
  { expression: '--value', kind: 'let', expected: [ 'coerce', 11 ] },
  { expression: '--value', kind: 'const', expected: [ 'coerce', 'TypeError' ] },
  { expression: 'value--', kind: 'let', expected: [ 'coerce', 12 ] },
  { expression: 'value--', kind: 'const', expected: [ 'coerce', 'TypeError' ] },
  { expression: '++target.value', kind: 'const', expected: [ 'coerce', 13 ] },
  { expression: 'target.value++', kind: 'const', expected: [ 'coerce', 12 ] },
  { expression: '--target.value', kind: 'const', expected: [ 'coerce', 11 ] },
  { expression: 'target.value--', kind: 'const', expected: [ 'coerce', 12 ] } ])("coerces the captured value before writing $expression ($kind)", async ({ expression, kind, expected }) => {
    const source = `
          const trace = [];
          ${kind} value = { valueOf() { trace.push("coerce"); return 12; } };
          const target = { value };
          try { trace.push(${expression}); }
          catch (error) { trace.push(error.name); }
          return trace;
        `;
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it("does not fall back after both coercion methods return objects", async () => {
    const source = `
      const trace = [];
      let value = {
        valueOf() { trace.push("valueOf"); return {}; },
        toString() { trace.push("toString"); return {}; }
      };
      try { value += 1; } catch (error) { trace.push(error.name); }
      return trace;
    `;
    const expected = [ 'valueOf', 'toString', 'TypeError' ];
    await expect(run(source)).resolves.toMatchObject({ ok: true, returnValue: expected });
  });

  it("requires explicit migration instead of replaying earlier reference semantics", async () => {
    const source =
      "const target = { value: 1 }; target.value += (target.value = 4); return target.value;";
    const original = await run(source);
    const snapshot = JSON.parse(await dump(original));
    expect(() =>
      restore({ ...snapshot, clock: { next: Number.MAX_SAFE_INTEGER + 1 } }, { source })
    ).toThrow();
    expect(snapshot.executionSemantics).toBe(EXECUTION_SEMANTICS);
    const previous = { ...snapshot, executionSemantics: "jobs-v5" };
    expect(() => restore(previous, { source })).toThrow("incompatible execution semantics");
    const targetSource = "return import.meta.migration.result;";
    for (const predecessor of [previous, snapshot]) {
      const inspection = inspectSnapshotMigration(predecessor, { source });
      const migrated = migrateSnapshot(predecessor, {
        source,
        targetSource,
        state: { result: 5 },
        reconciliation: {
          checkpointDigest: inspection.checkpointDigest,
          quiescent: true,
          calls: []
        }
      });
      expect(migrated.executionSemantics).toBe(EXECUTION_SEMANTICS);
      await expect(run(targetSource, { snapshot: migrated })).resolves.toMatchObject({
        ok: true,
        returnValue: 5
      });
    }
  });
});
