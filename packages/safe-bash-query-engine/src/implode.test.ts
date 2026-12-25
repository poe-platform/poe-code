import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// Recorded jq 1.8.2 results; no reference process runs in tests.
for (const [input, expected] of [
  ['[65,"x",66]', 'string ("x") can\'t be imploded, unicode codepoint needs to be numeric'],
  ["[65,null,66]", "null (null) can't be imploded, unicode codepoint needs to be numeric"],
  ["[65,nan,66]", "number (null) can't be imploded, unicode codepoint needs to be numeric"],
  ["[65,true,66]", "boolean (true) can't be imploded, unicode codepoint needs to be numeric"],
  ["[65,{},66]", "object ({}) can't be imploded, unicode codepoint needs to be numeric"],
  ["[65,[],66]", "array ([]) can't be imploded, unicode codepoint needs to be numeric"],
  ["123", "implode input must be an array"],
  ["[-1,-0.5,65.9,infinite,-infinite,55296,1114112]", [65533, 0, 65, 65533, 65533, 65533, 65533]],
  ["[0,65,233,128512]", [0, 65, 233, 128512]],
  ["[]", []],
] as const) {
  test(`implode validates ${input}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(`${input} | try (implode | explode) catch .`);
      const output = [];
      for await (const value of session.run(null)) output.push(value);
      assert.deepEqual(output, [expected]);
    } finally { await session.close(); }
  });
}
