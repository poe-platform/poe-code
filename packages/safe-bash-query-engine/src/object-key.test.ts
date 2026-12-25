import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJson } from "./input.js";
import { Budget, resolveJqLimits } from "./limits.js";

test("JSON object keys retain jq's invalid string diagnostic and location", () => {
  const budget = new Budget(resolveJqLimits(), new AbortController().signal);
  assert.throws(() => parseJson("{'a': 123}", budget), {
    message: "Invalid string literal; expected \", but got '",
    line: 1,
    column: 5,
  });
  for (const input of ["'a'", "['a']", '{"a":\'a\'}']) {
    assert.throws(() => parseJson(input, budget), error =>
      error instanceof Error && error.message.startsWith("Invalid numeric literal"));
  }
});
