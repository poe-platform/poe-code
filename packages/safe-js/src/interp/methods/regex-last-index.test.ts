import { describe, expect, it } from "vitest";
import { run } from "../../core.js";
import { Budget } from "../budget.js";

const throwingCursor = "{valueOf(){seen.push('throw');throw marker}}";

// Stored types recorded with Node.js 26.15.0; assignment never coerces the cursor.
const cursors = [["undefined", "undefined"], ["null", "object"], ["false", "boolean"], ["true", "boolean"],
  ["'2'", "string"], ["[]", "object"], ["[2]", "object"], ["{}", "object"], ["Infinity", "number"],
  ["-Infinity", "number"], ["NaN", "number"], ["-0", "number"], ["1.7", "number"],
  ["{valueOf(){seen.push('value');return 2}}", "object"],
  ["{valueOf(){seen.push('value');return {}},toString(){seen.push('string');return '2'}}", "object"],
  ["Object.create({valueOf(){seen.push('inherited');return 2}})", "object"],
  ["{async valueOf(){seen.push('async');return 2},toString(){seen.push('string');return '2'}}", "object"],
  [throwingCursor, "object"]] as const;

// Full observations recorded with Node.js 26.15.0; rows follow cursors above.
const nonGlobalExecObservations = [
  [ [ [ 'a' ], 0, 'aba' ], true, 'undefined', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'boolean', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'boolean', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'string', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'number', 'Infinity', [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'number', '-Infinity', [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'number', 'NaN', [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'number', '0', [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'number', '1.7', [] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [ 'value' ] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [ 'value', 'string' ] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [ 'inherited' ] ],
  [ [ [ 'a' ], 0, 'aba' ], true, 'object', null, [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

const nonGlobalTestObservations = [
  [ true, true, 'undefined', null, [] ],
  [ true, true, 'object', null, [] ],
  [ true, true, 'boolean', null, [] ],
  [ true, true, 'boolean', null, [] ],
  [ true, true, 'string', null, [] ],
  [ true, true, 'object', null, [] ],
  [ true, true, 'object', null, [] ],
  [ true, true, 'object', null, [] ],
  [ true, true, 'number', 'Infinity', [] ],
  [ true, true, 'number', '-Infinity', [] ],
  [ true, true, 'number', 'NaN', [] ],
  [ true, true, 'number', '0', [] ],
  [ true, true, 'number', '1.7', [] ],
  [ true, true, 'object', null, [ 'value' ] ],
  [ true, true, 'object', null, [ 'value', 'string' ] ],
  [ true, true, 'object', null, [ 'inherited' ] ],
  [ true, true, 'object', null, [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

const searchObservations = [
  [ 0, true, 'undefined', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'boolean', null, [] ],
  [ 0, true, 'boolean', null, [] ],
  [ 0, true, 'string', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'number', 'Infinity', [] ],
  [ 0, true, 'number', '-Infinity', [] ],
  [ 0, true, 'number', 'NaN', [] ],
  [ 0, true, 'number', '0', [] ],
  [ 0, true, 'number', '1.7', [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ],
  [ 0, true, 'object', null, [] ]
];

const nonGlobalReplaceObservations = [
  [ 'Xba', true, 'undefined', null, [] ],
  [ 'Xba', true, 'object', null, [] ],
  [ 'Xba', true, 'boolean', null, [] ],
  [ 'Xba', true, 'boolean', null, [] ],
  [ 'Xba', true, 'string', null, [] ],
  [ 'Xba', true, 'object', null, [] ],
  [ 'Xba', true, 'object', null, [] ],
  [ 'Xba', true, 'object', null, [] ],
  [ 'Xba', true, 'number', 'Infinity', [] ],
  [ 'Xba', true, 'number', '-Infinity', [] ],
  [ 'Xba', true, 'number', 'NaN', [] ],
  [ 'Xba', true, 'number', '0', [] ],
  [ 'Xba', true, 'number', '1.7', [] ],
  [ 'Xba', true, 'object', null, [ 'value' ] ],
  [ 'Xba', true, 'object', null, [ 'value', 'string' ] ],
  [ 'Xba', true, 'object', null, [ 'inherited' ] ],
  [ 'Xba', true, 'object', null, [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

const splitObservations = [
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'undefined', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'boolean', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'boolean', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'string', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'number', 'Infinity', [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'number', '-Infinity', [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'number', 'NaN', [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'number', '0', [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'number', '1.7', [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ '', 'b', '' ], undefined, undefined ], true, 'object', null, [] ]
];

const globalExecObservations = [
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ null, false, 'number', '0', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 0, 'aba' ], false, 'number', '1', [] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [ 'value' ] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [ 'value', 'string' ] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [ 'inherited' ] ],
  [ [ [ 'a' ], 2, 'aba' ], false, 'number', '3', [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

const globalTestObservations = [
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '3', [] ],
  [ true, false, 'number', '3', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '3', [] ],
  [ true, false, 'number', '1', [] ],
  [ false, false, 'number', '0', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '1', [] ],
  [ true, false, 'number', '3', [] ],
  [ true, false, 'number', '3', [ 'value' ] ],
  [ true, false, 'number', '3', [ 'value', 'string' ] ],
  [ true, false, 'number', '3', [ 'inherited' ] ],
  [ true, false, 'number', '3', [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

const matchAllObservations = [
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'undefined', null, [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'boolean', null, [] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'boolean', null, [] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'string', null, [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [] ],
  [ [ [], undefined, undefined ], true, 'number', 'Infinity', [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'number', '-Infinity', [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'number', 'NaN', [] ],
  [ [ [ [ [ 'a' ], 0 ], [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'number', '0', [] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'number', '1.7', [] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [ 'value' ] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [ 'value', 'string' ] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [ 'inherited' ] ],
  [ [ [ [ [ 'a' ], 2 ] ], undefined, undefined ], true, 'object', null, [ 'async', 'string' ] ],
  [ true, true, undefined, [ 'throw' ] ]
];

describe("RegExp lastIndex storage", () => {
  it.each(cursors)("stores %s without coercion", async (cursor, storedType) => {
    const source = `const seen=[];const marker={id:1};const cursor=${cursor};const regex=/a/g;
      try{regex.lastIndex=cursor;return [typeof regex.lastIndex,Object.is(regex.lastIndex,cursor),seen]}
      catch(error){return [error===marker,error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [storedType, true, []] });
  });

  it("clones without coercing the original cursor", async () => {
    const source = "const seen=[];const cursor={valueOf(){seen.push('cursor');throw 'coerced'}};const regex=/a/g;regex.lastIndex=cursor;const copy=new RegExp(regex);return [RegExp(regex)===regex,copy.lastIndex,regex.lastIndex===cursor,seen]";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [true, 0, true, []] });
  });
});

for (const flags of ["", "g"]) {
  const methods = flags === "g" ? [
    ["exec", globalExecObservations], ["test", globalTestObservations], ["match", []],
    ["search", searchObservations], ["matchAll", matchAllObservations], ["replace", []],
    ["replaceAll", []], ["split", splitObservations]
  ] as const : [
    ["exec", nonGlobalExecObservations], ["test", nonGlobalTestObservations], ["match", nonGlobalExecObservations],
    ["search", searchObservations], ["replace", nonGlobalReplaceObservations], ["split", splitObservations]
  ] as const;
  describe.each(methods)(`RegExp /a/${flags} cursor during %s`, (method, observations) => {
    const resetsCursor = flags === "g" && ["match", "replace", "replaceAll"].includes(method);
    it.each((resetsCursor ? ["-0", throwingCursor] : cursors.map(([cursor]) => cursor))
      .map((cursor, index) => [cursor, observations[index]] as const))("coerces %s at the native observation point", async (cursor, observation) => {
      const operation = method === "exec" || method === "test" ? `regex.${method}('aba')`
        : method === "matchAll" ? "Array.from('aba'.matchAll(regex)).map(match=>[Array.from(match),match.index])"
        : `'aba'.${method}(regex${method === "replace" || method === "replaceAll" ? ",'X'" : ""})`;
      const source = `const seen=[];const marker={id:1};const cursor=${cursor};const regex=/a/${flags};let assigned=false;
        try{regex.lastIndex=cursor;assigned=true;const result=${operation};
          return [Array.isArray(result)?[Array.from(result),result.index,result.input]:result,
            Object.is(regex.lastIndex,cursor),typeof regex.lastIndex,typeof regex.lastIndex==='number'?String(regex.lastIndex):null,seen]}
        catch(error){return [assigned,error===marker,error.name,seen]}`;
      if (resetsCursor) {
        // Node.js 26.15.0: reset before coercion, then finish the global scan at zero.
        const expected = [method === "match" ? [["a", "a"], undefined, undefined] : "XbX",
          false, "number", "0", []];
        expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
      } else {
        expect(await run(source)).toMatchObject({ ok: true, returnValue: observation });
      }
    });
  });
}

describe("RegExp cursor coercion order", () => {
  it("converts the input before reading the cursor", async () => {
    const source = "const seen=[];const regex=/a/g;regex.lastIndex={valueOf(){seen.push('old');return 2}};const result=regex.exec({toString(){seen.push('input');regex.lastIndex={valueOf(){seen.push('new');return 0}};return 'aba'}});return [result.index,regex.lastIndex,seen]";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [0, 1, ["input", "new"]] });
  });

  it("uses the converted cursor even when its hook changes lastIndex", async () => {
    const source = "const regex=/a/g;regex.lastIndex={valueOf(){regex.lastIndex=0;return 2}};const result=regex.exec('aba');return [result.index,regex.lastIndex]";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [2, 3] });
  });
});

describe("RegExp cursor admission", () => {
  describe.each([false, true])("matching input with coercion=%s", coerce => {
    it.each(["exec", "test", "match", "matchAll", "replace"])("retains live input during %s cursor hooks", async method => {
      const input = coerce ? "{toString(){return 'b'.repeat(4000)}}" : "'b'.repeat(4000)";
      const replacement = method === "replace" ? ",'X'" : "";
      const operation = method === "exec" || method === "test" ? `regex.${method}(${input})`
        : coerce ? `''.${method}.call(${input},regex${replacement})` : `(${input}).${method}(regex${replacement})`;
      const source = `const regex=/a/${method === "matchAll" ? "g" : ""};
        regex.lastIndex={valueOf(){const temporary='y'.repeat(4000);return 0}};
        try{${operation}}catch(error){return 'caught'}return true`;
      await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
      expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: true });
    });
  });

  it.each(["exec", "match", "matchAll", "replace"])("retains a replaced cursor during %s fallback coercion", async method => {
    const operation = method === "exec" ? "regex.exec('aba')"
      : `'aba'.${method}(regex${method === "replace" ? ",'X'" : ""})`;
    const source = `const regex=/a/${method === "matchAll" ? "g" : ""};regex.lastIndex={payload:'x'.repeat(4000),
      valueOf:()=>{regex.lastIndex=0;const temporary='y'.repeat(4000);return {}},toString(){return '2'}};
      ${operation};return true`;
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: true });
  });
});
