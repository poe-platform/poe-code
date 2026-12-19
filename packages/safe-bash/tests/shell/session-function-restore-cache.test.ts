import assert from "node:assert/strict";
import test from "node:test";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { jobsExtension } from "../../src/shell/extensions/jobs/index.js";
import { setup } from "./helpers.js";

for (const limits of [{}, { maxParseUnits: 10_000, maxSyntaxDepth: 32 }]) {
  test(`repeated restores parse JSON functions once (${"maxParseUnits" in limits ? "finite" : "unlimited"} limits)`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const state: { cwd: string; functions: Record<string, string> } = JSON.parse(JSON.stringify({
      cwd: "/",
      functions: Object.fromEntries(Array.from({ length: 8 }, (_, index) => [
        `f${index}`, `f${index}(){ ${":; ".repeat(index ? 32 : 0)}say ${index}; }`,
      ])),
    }));
    const original = JSON.stringify(state);
    const budgets = new Set<ParseBudget>();
    const admit = ParseBudget.prototype.admit;
    context.mock.method(ParseBudget.prototype, "admit", function (this: ParseBudget, units?: number) {
      budgets.add(this);
      return admit.call(this, units);
    });
    for (let turn = 0; turn < 3; turn++) {
      budgets.clear();
      const result = await shell.exec("f0", { state, limits });
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["0\n", "", 0]);
      assert.equal(budgets.size, turn === 0 ? 9 : 1, "one execution budget plus one per uncached definition");
    }
    assert.equal(JSON.stringify(state), original, "restore must not modify the saved state");
    state.functions = { ...state.functions, f0: "f0(){ say replacement; }" };
    budgets.clear();
    const replaced = await shell.exec("f0", { state, limits });
    assert.deepEqual([replaced.stdout, replaced.stderr, replaced.exitCode], ["replacement\n", "", 0]);
    assert.equal(budgets.size, 2, "only the replaced definition is parsed");
    delete state.functions.f0;
    assert.equal((await shell.exec("declare -F f0", { state, limits })).exitCode, 1);
    state.functions = { ...state.functions, f0: "f0(){ say recreated; }" };
    assert.equal((await shell.exec("f0", { state, limits })).stdout, "recreated\n");
    state.functions = { ...state.functions, f0: "f0(){" };
    assert.equal((await shell.exec("declare -F f0", { state, limits })).exitCode, 1);
  });
}

test("restored function cache follows edited source metadata and parse locale", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const state = {
    cwd: "/",
    functions: { f: `f(){ say "\${BASH_SOURCE[0]}" $'\\u00e9'; }` },
    functionSources: { f: { sourceName: "/original", sourceFile: "/original", byteLocale: false } },
  };
  for (let turn = 0; turn < 2; turn++) {
    const result = await shell.exec("f", { state });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["/original é\n", "", 0]);
  }
  state.functionSources = { f: { sourceName: "/replacement", sourceFile: "/replacement", byteLocale: true } };
  for (let turn = 0; turn < 2; turn++) {
    const result = await shell.exec("f", { state });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["/replacement \\u00E9\n", "", 0]);
  }
});

test("restored functions are parsed with each shell's syntax capabilities", async context => {
  const { shell: enabled } = setup({ extensions: [jobsExtension()] });
  const { shell: disabled } = setup();
  context.after(() => enabled.dispose());
  context.after(() => disabled.dispose());
  const state = { cwd: "/", functions: { f: "f(){ : & }" } };
  for (const shell of [enabled, enabled, disabled, enabled]) {
    const result = await shell.exec("declare -F f", { state });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode],
      shell === enabled ? ["f\n", "", 0] : ["", "", 1]);
  }
});

for (const limits of [{ maxParseUnits: 100 }, { maxSyntaxDepth: 1 }]) {
  test(`restored function cache honors changed parse limits: ${JSON.stringify(limits)}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const state = { cwd: "/", functions: { f: `f(){ { { ${":; ".repeat(32)} }; }; }` } };
    for (const current of [{}, {}, limits, {}]) {
      const result = await shell.exec("declare -F f", { state, limits: current });
      assert.deepEqual([result.stdout, result.stderr, result.exitCode],
        current === limits ? ["", "", 1] : ["f\n", "", 0]);
    }
  });
}

test("captured function caches honor public edits without changing prior snapshots", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());
  assert.equal((await session.exec("f(){ say original; }")).exitCode, 0);
  const state = session.state!;
  const original = JSON.stringify(state);
  Object.assign(state, { functions: { ...state.functions, f: "f(){ say edited; }" } });
  for (let turn = 0; turn < 2; turn++) {
    const result = await shell.exec("f", { state });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["edited\n", "", 0]);
  }
  assert.equal((await shell.exec("f", { state: JSON.parse(original) })).stdout, "original\n");
});
