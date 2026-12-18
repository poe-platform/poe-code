import assert from "node:assert/strict";
import { test } from "node:test";
import { stringify } from "./input.js";
import { Interpreter } from "./interpreter.js";
import { moduleMetadata, moduleProgram, parse } from "./parser.js";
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

test("module declarations and JSON imports retain their metadata", () => {
  assert.deepEqual(moduleProgram('module {description:"demo"}; import "data" as $d; .', budget()), {
    source: ".", metadata: { description: "demo" }, imports: [{ name: "data", alias: "d", data: true }],
  });
});

test("module metadata lists dependencies and definitions without loading dependencies", async () => {
  const source = 'module {description:"demo"}; import "missing" as m {search:"lib", note:1}; import "data" as $d; include "inc"; def z: m::f; def a($x): $d::d;';
  // Recorded with jq 1.7.1: "meta" | modulemeta.
  assert.deepEqual(JSON.parse(await stringify(moduleMetadata(source, budget()), budget())), {
    description: "demo",
    deps: [
      { search: "lib", note: 1, as: "m", is_data: false, relpath: "missing" },
      { as: "d", is_data: true, relpath: "data" },
      { is_data: false, relpath: "inc" },
    ],
    defs: ["z/0", "a/1"],
  });
});

test("modulemeta uses the supplied loader and validates its input", async () => {
  const limits = budget();
  limits.readModuleMetadata = async name => ({ name });
  const interpreter = new Interpreter(limits, new Map());
  const ast = parse("modulemeta", new Map(), limits);
  const values = [];
  for await (const value of interpreter.run(ast, "demo")) values.push(value);
  assert.deepEqual(values, [{ name: "demo" }]);
  await assert.rejects(async () => {
    for await (const value of interpreter.run(ast, null)) void value;
  }, /must be a string/u);
});
