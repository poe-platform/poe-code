import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";
import { Interpreter } from "./interpreter.js";
import { parse } from "./parser.js";
import { Budget, JqLimitError, resolveJqLimits } from "./limits.js";

// jq 1.7.1 builtin.jq: JOIN collects the row and every index result in one array.
for (const [filter, expected] of [
  ['["a","missing"] | JOIN({a:10}; .)', [[["a", 10], ["missing", null]]]],
  ['JOIN({a:10}; ("a","missing"); .)', [["a", 10], ["missing", null]]],
  ['JOIN({a:10}; ("a","missing"); .; {key:.[0], value:.[1]})', [{key:"a", value:10}, {key:"missing", value:null}]],
  ['["a"] | JOIN({a:10,b:20}; (.,"b"))', [[["a",10,20]]]],
  ['["a"] | JOIN({}; empty)', [[["a"]]]],
  ['[] | JOIN(error("index evaluated first"); .)', 'index evaluated first'],
  ['JOIN(({}, {a:10}); "a"; .)', [["a",null], ["a",10]]],
  ['JOIN(empty; error("unreachable"); .)', []],
  ['JOIN({}; empty; .)', []],
  ['[] | JOIN({}; .)', [[]]],
  ['JOIN([10,20]; (0,1,2); .)', [[0,10], [1,20], [2,null]]],
  ['JOIN({a:10}; "a"; .; (.[1], .[0]))', [10,"a"]],
  ['JOIN({a:10}; "a"; .; empty)', []],
  ['first(JOIN({a:10}; ("a",error("unreachable")); .))', [["a",10]]],
  ['JOIN({"1":10}; 1; .)', 'Cannot index object with number (1)'],
  ['{index:{a:10}, rows:["a"]} | JOIN(.index; .rows[]; .)', [["a",10]]],
  ['[0,1,-1,1e-310,2.2250738585072014e-308,infinite,nan,"x",null,false,[],{}] | map(normals)', [[1,-1,2.2250738585072014e-308]]],
  ['[0,1,-1,1e-310,infinite,-infinite,nan,"x",null,false,[],{}] | map(finites | if isnan then "nan" else . end)', [[0,1,-1,1e-310,"nan"]]],
  ['[nan | finites | isnan]', [[true]]],
  ['[1,2] | INDEX(tostring) | keys', [["1","2"]]],
  ['builtins | map(select(. == "JOIN/2" or . == "JOIN/3" or . == "JOIN/4" or . == "normals/0" or . == "finites/0")) | sort', [["JOIN/2","JOIN/3","JOIN/4","finites/0","normals/0"]]],
] as const) {
  test(`join and numeric filters: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      if (typeof expected === "string") {
        await assert.rejects(session.run(null).next(), { message: expected });
      } else {
        const values: unknown[] = [];
        for await (const value of session.run(null)) {
          values.push(JSON.parse(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 10000, limitName: "maxValueBytes" })));
        }
        assert.deepEqual(values, expected);
      }
    } finally { await session.close(); }
  });
}

for (const [filter, limits] of [
  ['[0] | JOIN({}; tostring)', { maxCollectionSize: 1 }],
  ['JOIN({}; 0; range(20) | tostring)', { maxCollectionSize: 10 }],
  ['JOIN({}; 0; repeat("x"))', { maxSteps: 200 }],
  ['[range(10)] | JOIN({}; tostring)', { maxValueBytes: 40 }],
] as const) {
  test(`JOIN respects budgets: ${filter} ${JSON.stringify(limits)}`, async () => {
    const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
    const ast = parse(filter, new Map(), budget);
    const interpreter = new Interpreter(budget, new Map());
    await assert.rejects(interpreter.run(ast, null).next(), JqLimitError);
  });
}
