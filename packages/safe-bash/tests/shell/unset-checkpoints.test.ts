import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, Runtime } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const [operation, expected] of [
  ['x=1; unset x', '500 unset\n'],
  ['x=1; unset -v -- x', '500 unset\n'],
  ['x(){ :; }; unset -f -- x', '500 unset\n'],
]) {
  test(`single-name ${operation} avoids a timer per invocation`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
    Object.defineProperty(globalThis, "setImmediate", { ...immediate, value: undefined });
    context.after(() => Object.defineProperty(globalThis, "setImmediate", immediate));
    const timeout = globalThis.setTimeout;
    let turns = 0;
    context.mock.method(globalThis, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
      if (args[1] === 0) turns++;
      return timeout(...args);
    });
    const result = await shell.exec(`for i in {1..500}; do ${operation}; done; say "$i \${x-unset}"; declare -F x`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    context.diagnostic(`500 single-name unsets scheduled ${turns} timer turns`);
    assert.ok(turns < 10, `scheduled ${turns} turns for 500 unsets`);
  });
}

for (const option of ["-v", "-f"]) {
  test(`unset ${option} retains bounded operand checkpoints`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const immediate = globalThis.setImmediate;
    let turns = 0;
    let active = false;
    const builtin = Runtime.prototype.builtin;
    context.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
      active = args[0].command === "unset";
      try { return await builtin.apply(this, args); }
      finally { active = false; }
    });
    context.mock.method(globalThis, "setImmediate", (callback: () => void) => {
      if (active) turns++;
      return immediate(callback);
    });
    const result = await shell.exec(`x=1; x(){ :; }; unset ${option} ${Array(256).fill("x").join(" ")}; say "\${x-unset}"; declare -F x`);
    assert.equal(result.exitCode, option === "-v" ? 0 : 1);
    assert.equal(result.stdout, option === "-v" ? "unset\nx\n" : "1\n");
    assert.equal(result.stderr, "");
    assert.equal(turns, 2);
  });

  test(`unset ${option} preserves cancellation at an operand checkpoint`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const reason = Object.freeze({ cancelled: "unset operands" });
    const builtin = Runtime.prototype.builtin;
    let timer: ReturnType<typeof setImmediate> | undefined;
    context.after(() => { if (timer) clearImmediate(timer); });
    context.mock.method(Runtime.prototype, "builtin", function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
      if (args[0].command === "unset") timer = setImmediate(() => this.budget.abort(reason));
      return builtin.apply(this, args);
    });
    await assert.rejects(shell.exec(`unset ${option} ${Array(256).fill("x").join(" ")}`), error => error === reason);
  });
}

test("unset operand checkpoints retain CPU enforcement", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let active = false;
  const builtin = Runtime.prototype.builtin;
  context.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
    active = args[0].command === "unset";
    try { return await builtin.apply(this, args); }
    finally { active = false; }
  });
  const checkpoint = Budget.prototype.cpuCheckpoint;
  context.mock.method(Budget.prototype, "cpuCheckpoint", function (this: Budget) {
    if (active) this.fail("maxCpuMs");
    checkpoint.call(this);
  });
  await assert.rejects(shell.exec(`unset -f ${Array(256).fill("x").join(" ")}`), error => error instanceof ShellLimitError && error.limit === "maxCpuMs");
});
