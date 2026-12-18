import assert from "node:assert/strict";
import { test } from "node:test";
import { createYqQuerySession } from "./query-core.js";

// jq 1.7.1: l selects the longest match; without it alternatives retain priority.
for (const [filter, expected] of [
  ['test("a|aa"; "l")', true],
  ['test("z"; "l")', false],
  ['match("a|aa"; "l")', { offset: 0, length: 2, string: "aa", captures: [] }],
  ['match("a|aa") | .string', "a"],
  ['[scan("a|aa"; "l")]', ["aa"]],
  ['[scan("a|aa")]', ["a", "a"]],
  ['split("a|aa"; "l")', ["", ""]],
  ['split("a|aa"; "")', ["", "", ""]],
  ['[splits("a|aa"; "l")]', ["", ""]],
  ['match("A|AA"; "il") | .string', "aa"],
  ['capture("(?<value>a|aa)"; "l") | .value', "aa"],
  ['capture("(?<value>a|aa)") | .value', "a"],
  ['[capture("(?<value>a|aa)"; "gl") | .value]', ["aa"]],
  ['capture("(?<value>A|AA)"; "il") | .value', "aa"],
  ['[capture("(?<value>z)"; "l")]', []],
] as const) {
  test(`regex modifiers: ${filter}`, async () => {
    const session = createYqQuerySession({ signal: new AbortController().signal });
    try {
      session.compileOnce(filter);
      const values = [];
      for await (const value of session.run("aa")) values.push(value);
      assert.deepEqual(values, [expected]);
    } finally { await session.close(); }
  });
}
