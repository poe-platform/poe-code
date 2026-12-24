import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";

// Recorded with jq 1.8.2; no reference process runs in tests.
for (const [filter, expected] of [
  ["[1,2,3,4,5,6,7,8,9] | [skip(3; .[])]", "[4,5,6,7,8,9]\n"],
  ["[skip(0; 1,null,false,[],{})]", "[1,null,false,[],{}]\n"],
  ["[skip(2; empty)]", "[]\n"],
  ["[skip(9; range(3))]", "[]\n"],
  ["[skip((0,1,3); range(4))]", "[0,1,2,3,1,2,3,3]\n"],
  ["{n:2,items:[4,5,6]} | [skip(.n; .items[])]", "[6]\n"],
  ["[skip((0.5,1.5,2.9); range(4))]", "[0,1,2,3,1,2,3,2,3]\n"],
  ["[skip(empty; error(\"unused\"))]", "[]\n"],
  ["[try skip(-1; error(\"unused\")) catch .]", "[\"skip doesn't support negative count\"]\n"],
  ["[try skip(-0.5; empty) catch .]", "[\"skip doesn't support negative count\"]\n"],
  ["[try skip((1,-1,0); range(3)) catch .]", "[1,2,\"skip doesn't support negative count\"]\n"],
  ["[try skip(error(\"count\"); error(\"unused\")) catch .]", "[\"count\"]\n"],
  ["[try skip(2; (1,error(\"stream\"))) catch .]", "[\"stream\"]\n"],
  ["[try skip(1; (1,2,error(\"after\"))) catch .]", "[2,\"after\"]\n"],
  ["first(skip((2,error(\"count tail\")); (0,1,2,error(\"stream tail\"))))", "2\n"],
  ["[limit(2; skip(3; range(1000000)))]", "[3,4]\n"],
  ["[try skip((null,false,true); empty) catch .]", "[\"skip doesn't support negative count\"]\n"],
  ["[try skip(\"x\"; 1) catch .]", "[\"string (\\\"x\\\") and number (1) cannot be subtracted\"]\n"],
  ["[skip(\"x\"; empty)]", "[]\n"],
  ["[try skip([]; 1) catch .]", "[\"array ([]) and number (1) cannot be subtracted\"]\n"],
  ["[try skip({}; 1) catch .]", "[\"object ({}) and number (1) cannot be subtracted\"]\n"],
  ["[skip(9007199254740992; range(3))]", "[]\n"],
] as const) {
  test(`skip/2 (jq 1.8.2): ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      let output = "";
      for await (const value of session.run(null)) {
        output += await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 10000, limitName: "maxValueBytes" }) + "\n";
      }
      assert.equal(output, expected);
    } finally { await session.close(); }
  });
}

test("skip charges discarded values and cannot catch budget exhaustion", async () => {
  const budget = new Budget(resolveJqLimits({ maxSteps: 200 }), new AbortController().signal);
  const ast = parse('try skip(1000000; range(1000000)) catch "caught"', new Map(), budget);
  await assert.rejects(new Interpreter(budget, new Map()).run(ast, null).next(), JqLimitError);
});

test("skip remains cancellable while discarding values", async () => {
  const controller = new AbortController();
  const budget = new Budget(resolveJqLimits(), controller.signal);
  const ast = parse('skip(1000000; range(1000000))', new Map(), budget);
  const pending = new Interpreter(budget, new Map()).run(ast, null).next();
  const reason = new Error("cancel skip");
  controller.abort(reason);
  await assert.rejects(pending, reason);
});
