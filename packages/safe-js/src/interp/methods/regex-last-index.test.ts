import { runInNewContext } from "node:vm";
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

async function matchesNative(source: string) {
  const expected = await runInNewContext(`(async()=>{'use strict';${source}})()`);
  expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
}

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
  const methods = flags === "g" ? ["exec", "test", "match", "search", "matchAll", "replace", "replaceAll", "split"]
    : ["exec", "test", "match", "search", "replace", "split"];
  describe.each(methods)(`RegExp /a/${flags} cursor during %s`, method => {
    const resetsCursor = flags === "g" && ["match", "replace", "replaceAll"].includes(method);
    it.each(resetsCursor ? ["-0", throwingCursor] : cursors.map(([cursor]) => cursor))("coerces %s at the native observation point", async cursor => {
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
        await matchesNative(source);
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
