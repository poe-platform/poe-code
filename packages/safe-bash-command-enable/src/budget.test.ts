import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createEnableCommand } from "./index.js";

function context(args: string[], checkBudget: () => void): CommandContext {
  return {
    args, checkBudget, signal: new AbortController().signal,
    stdout: { write() { assert.fail("exhausted work must not produce output"); } },
    stderr: { write() { assert.fail("exhausted work must not produce diagnostics"); } },
  } as unknown as CommandContext;
}

for (const args of [["-n", "echo"], ["-a"], ["--help"]]) {
  test(`enable checks an exhausted budget before ${args.join(" ")}`, async () => {
    const reason = new Error("execution budget exhausted");
    const disabled = new Set<string>();
    let calls = 0;
    await assert.rejects(async () => createEnableCommand({
      builtins: new Set(["echo"]), disabled,
    }).execute(context(args, () => { calls++; throw reason; })), error => error === reason);
    assert.equal(calls, 1);
    assert.deepEqual([...disabled], []);
  });
}

for (const [kind, args] of [
  ["empty arguments", Array(32).fill("")],
  ["separate options", Array(32).fill("-n")],
  ["combined options", ["-" + "n".repeat(32)]],
] as const) {
  test(`enable interrupts repeated ${kind}`, async () => {
    const reason = new Error("execution budget exhausted");
    const disabled = new Set<string>();
    let calls = 0;
    await assert.rejects(async () => createEnableCommand({
      builtins: new Set(["echo"]), disabled,
    }).execute(context(args, () => { if (++calls === 8) throw reason; })), error => error === reason);
    assert.equal(calls, 8);
    assert.deepEqual([...disabled], []);
  });
}

for (const name of ["echo", ""]) {
  test(`enable checks repeated ${JSON.stringify(name)} operands before further state changes`, async (t) => {
    const reason = new Error("execution budget exhausted");
    const disabled = new Set<string>();
    const add = t.mock.method(disabled, "add");
    await assert.rejects(async () => createEnableCommand({
      builtins: new Set([name, "test"]), disabled,
    }).execute(context(["-n", name, name, "test"], () => {
      if (disabled.has(name)) throw reason;
    })), error => error === reason);
    assert.deepEqual([...disabled], [name]);
    assert.equal(add.mock.callCount(), 1);
  });
}

test("enable budgets inventory collection before sorting or output", async () => {
  const reason = new Error("execution budget exhausted");
  const builtins = new Set(Array.from({ length: 32 }, (_, i) => `builtin${i}`));
  let calls = 0;
  await assert.rejects(async () => createEnableCommand({ builtins }).execute(context([], () => {
    if (++calls === 8) throw reason;
  })), error => error === reason);
  assert.equal(calls, 8);
});

test("enable can interrupt sorting before output", async (t) => {
  const reason = new Error("execution budget exhausted");
  let comparisons = 0;
  const sort = Array.prototype.sort;
  t.after(() => { Array.prototype.sort = sort; });
  Array.prototype.sort = function (this: string[], compare?: (a: string, b: string) => number) {
    return sort.call(this, (a: string, b: string) => {
      comparisons++;
      return compare ? compare(a, b) : a < b ? -1 : a > b ? 1 : 0;
    });
  };
  await assert.rejects(async () => createEnableCommand({
    builtins: new Set(["z", "a", "y", "b", "x", "c"]),
  }).execute(context([], () => { if (comparisons === 2) throw reason; })), error => error === reason);
  assert.equal(comparisons, 2);
});

test("enable stops listing immediately when output exhausts the budget", async () => {
  const reason = new Error("execution budget exhausted");
  const output: string[] = [];
  const ctx = context([], () => { if (output.length) throw reason; });
  await assert.rejects(async () => createEnableCommand({
    builtins: new Set(["test", "echo", "enable"]),
  }).execute({ ...ctx, stdout: { async write(bytes: Uint8Array) { output.push(new TextDecoder().decode(bytes)); } } }), error => error === reason);
  assert.deepEqual(output, ["enable echo\n"]);
});

for (const work of ["operands", "options", "inventory"] as const) {
  test(`enable checkpoints scale with ${work} work`, async () => {
    const counts: number[] = [];
    for (const size of [8, 32]) {
      let calls = 0;
      const args = work === "operands" ? ["-n", ...Array(size).fill("")]
        : work === "options" ? ["-" + "n".repeat(size)] : ["-n"];
      const builtins = work === "inventory"
        ? new Set(Array.from({ length: size }, (_, i) => `builtin${i}`)) : new Set([""]);
      assert.equal((await createEnableCommand({ builtins }).execute(context(args, () => { calls++; }))).exitCode, 0);
      counts.push(calls);
    }
    assert.ok(counts[1]! - counts[0]! >= 24, "additional work must receive additional checkpoints");
  });
}

for (const output of [false, true]) {
  test(`enable budgets long UTF-8 ${output ? "output" : "argument"} scans`, async (t) => {
    const reason = new Error("execution budget exhausted");
    const scan = t.mock.method(String.prototype, "codePointAt");
    const name = "x" + "😀".repeat(4096);
    await assert.rejects(async () => createEnableCommand({ builtins: new Set([name]) }).execute(
      context(output ? [] : [name], () => { if (scan.mock.callCount() >= 8) throw reason; }),
    ), error => error === reason);
    assert.ok(scan.mock.callCount() <= 1024, "UTF-8 scanning must checkpoint within bounded work");
  });
}
