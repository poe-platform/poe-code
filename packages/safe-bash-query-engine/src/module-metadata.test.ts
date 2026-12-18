import assert from "node:assert/strict";
import { test } from "node:test";
import { moduleProgram } from "./parser.js";
import { Budget, JqError, JqLimitError, resolveJqLimits } from "./limits.js";

const budget = () => new Budget(resolveJqLimits(), new AbortController().signal);

// jq module metadata consists of constant objects; search accepts strings or arrays.
for (const directive of ['import "a" as a', 'include "a"']) {
  test(`${directive} retains module metadata`, () => {
    const program = moduleProgram(`${directive} {search:[".","lib"], info:{enabled:true, value:null}}; .`, budget());
    assert.deepEqual(program, {
      source: ".",
      imports: [{ name: "a", ...(directive.startsWith("import") ? { alias: "a" } : {}),
        metadata: { search: [".", "lib"], info: { enabled: true, value: null } } }],
    });
  });
}

test("metadata-free imports keep their existing shape", () => {
  assert.deepEqual(moduleProgram('import "a" as a; include "b"; .', budget()), {
    source: ".", imports: [{ name: "a", alias: "a" }, { name: "b" }],
  });
});

for (const metadata of ['{search:.}', '{search:env}', '{search}', '{search:"\\(.)"}', '[]', 'null', '{search:"."']) {
  test(`rejects nonconstant or malformed metadata: ${metadata}`, () => {
    assert.throws(() => moduleProgram(`import "a" as a ${metadata}; .`, budget()), JqError);
  });
}

test("metadata obeys collection limits", () => {
  const limited = new Budget(resolveJqLimits({ maxCollectionSize: 2 }), new AbortController().signal);
  assert.throws(() => moduleProgram('include "a" {search:["a","b","c"]}; .', limited), JqLimitError);
});

test("metadata obeys value limits", () => {
  const limited = new Budget(resolveJqLimits({ maxValueBytes: 10 }), new AbortController().signal);
  assert.throws(() => moduleProgram('include "a" {search:"long-directory"}; .', limited), JqLimitError);
});
