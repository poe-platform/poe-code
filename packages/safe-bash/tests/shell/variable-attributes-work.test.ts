import assert from "node:assert/strict";
import test from "node:test";
import { hasActiveVariableAttributes, RootShellState } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("plain declarations do not scan empty attributes on each command", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const iterator = Map.prototype[Symbol.iterator];
  let scans = 0;
  Map.prototype[Symbol.iterator] = function(this: Map<unknown, unknown>) {
    if (this.get("local0") === "" && this.has("local99")) scans++;
    return iterator.call(this);
  };
  const declarations = Array.from({ length: 100 }, (_, i) => `local${i}=ok`).join(" ");
  let result;
  try {
    result = await shell.exec(`declare ${declarations}; declare empty; for i in {1..100}; do :; done; declare -p empty local99; say "$i"`);
  } finally { Map.prototype[Symbol.iterator] = iterator; }
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'declare -- empty\ndeclare -- local99="ok"\n100\n');
  assert.equal(scans, 0);
});

test("active attributes follow replacements, deletion, clearing and builtin guards", () => {
  const state = new RootShellState("/", Object.create(null) as Record<string, string>, undefined, undefined, "1");
  assert.equal(hasActiveVariableAttributes(state), false);
  state.variableAttributes.set("empty", "");
  state.variableAttributes.set("value", "i");
  state.variableAttributes.set("value", "u");
  assert.equal(hasActiveVariableAttributes(state), true);
  state.variableAttributes.set("value", "");
  assert.equal(hasActiveVariableAttributes(state), false);
  state.variableAttributes.set("first", "n");
  state.variableAttributes.set("second", "l");
  state.variableAttributes.delete("first");
  state.variableAttributes.delete("first");
  assert.equal(hasActiveVariableAttributes(state), true);
  state.variableAttributes.delete("second");
  assert.equal(hasActiveVariableAttributes(state), false);
  for (const name of ["UID", "EUID", "PPID"]) {
    state.readonlyVariables!.delete(name);
    assert.equal(hasActiveVariableAttributes(state), true);
    state.readonlyVariables!.add(name);
    assert.equal(hasActiveVariableAttributes(state), false);
  }
  state.variableAttributes.set("OPTIND", "iu");
  assert.equal(hasActiveVariableAttributes(state), true);
  state.variableAttributes.clear();
  assert.equal(hasActiveVariableAttributes(state), false);
});

for (const [name, source, expected] of [
  ["disable and unset", 'declare -u value=first; say "$value"; declare +u value; value=second; say "$value"; declare -i value=2+3; say "$value"; unset value; value=2+3; say "$value"', "FIRST\nsecond\n5\n2+3\n"],
  ["restore active outer binding", 'declare -u value=outer; f() { local value=inner; say "$value"; }; f; for value in after; do say "$value"; done', "inner\nAFTER\n"],
  ["restore plain outer binding", 'declare value=outer; f() { local -u value=inner; say "$value"; }; f; for value in after; do say "$value"; done', "INNER\nafter\n"],
  ["clone attributes independently", 'declare -u value=outer; (declare +u value; value=child; say "$value"); for value in after; do say "$value"; done', "child\nAFTER\n"],
] as const) {
  test(`attribute fast paths ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("restored session attributes stay active and fresh executions clear them", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const source = 'for value in after; do say "$value"; done';
  const restored = await shell.exec(source, { state: {
    cwd: "/", variables: { value: "before" }, variableAttributes: { value: "u" },
  } });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "AFTER\n");
  const fresh = await shell.exec(source);
  assert.equal(fresh.exitCode, 0, fresh.stderr);
  assert.equal(fresh.stdout, "after\n");
});
