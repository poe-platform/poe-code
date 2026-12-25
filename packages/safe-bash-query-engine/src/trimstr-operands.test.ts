import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 behavior; older jq versions passed non-string operands through.
for (const [name, predicate] of [["ltrimstr", "startswith"], ["rtrimstr", "endswith"]] as const) {
  const error = `${predicate}() requires string inputs`;
  for (const [filter, expected] of [
    [`[["hi",1],[1,"hi"],["hi","hi"],[1,1]] | .[] as [$x,$y] | try ["ok",($x | ${name}($y))] catch ["ko",.]`, [["ko", error], ["ko", error], ["ok", ""], ["ko", error]]],
    [`(null,false,42,[],{}) | try ${name}("") catch .`, [error, error, error, error, error]],
    [`"hi" | (null,false,42,[],{}) as $p | try ${name}($p) catch .`, [error, error, error, error, error]],
    [`"hi" | ${name}(("","x","hi"))`, ["hi", "hi", ""]],
    [`"hi" | [try ${name}(("h",1,"i")) catch .]`, [[name === "ltrimstr" ? "i" : "hi", error]]],
    [`1 | [${name}(empty)]`, [[]]],
    [`"hi" | first(${name}(("hi",error("unused"))))`, [""]],
  ] as const) {
    test(`${name} operands (jq 1.8.2): ${filter}`, async () => {
      const session = createYqQuerySession({ signal: new AbortController().signal });
      try {
        session.compileOnce(filter);
        const output = [];
        for await (const value of session.run(null)) output.push(value);
        assert.deepEqual(output, expected);
      } finally { await session.close(); }
    });
  }
}
