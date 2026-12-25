import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

for (const [filter, expected] of [
  ['"aa" | try ["OK", bsearch(0)] catch ["KO",.]', '["KO","string (\\"aa\\") cannot be searched from"]'],
  ['[null, false, 1, "", {}] | map(try bsearch(0) catch .)', '["null (null) cannot be searched from","boolean (false) cannot be searched from","number (1) cannot be searched from","string (\\"\\") cannot be searched from","object ({}) cannot be searched from"]'],
  ['[1,3,5] | [bsearch((0,1,2,3,4,5,6))]', '[-1,0,-2,1,-3,2,-4]'],
  ['[] | bsearch(0)', '-1'],
  ['"aa" | [bsearch(empty)]', '[]'],
  ['"aa" | try bsearch(error("argument error")) catch .', '"argument error"'],
] as const) {
  test(`bsearch: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const output: string[] = [];
      for await (const value of session.run(null)) {
        output.push(await session.ownedWork.stringifyJson(value, { pretty: false, maxBytes: 1000, limitName: "maxValueBytes" }));
      }
      assert.deepEqual(output, [expected]);
    } finally { await session.close(); }
  });
}
