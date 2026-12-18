import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compileFindExpression, type Entry } from "./expression.js";
import { createFindCommand } from "./index.js";

function fixture(t: TestContext, args: string[], overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let held = 0, reserved = 0, released = 0, output = "";
  const context: CommandContext = {
    command: "find", args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      held += bytes;
      reserved++;
      let live = true;
      return () => { assert.ok(live, "reservation released once"); live = false; held -= bytes; released++; };
    } },
    ...overrides,
  };
  t.after(() => { assert.equal(held, 0); assert.equal(released, reserved); });
  return { context, get held() { return held; }, get reserved() { return reserved; }, get output() { return output; } };
}

async function compile(context: CommandContext) {
  const expression = await compileFindExpression(context, async () => { assert.fail("unexpected execution"); }, createByteDirectoryReader());
  assert.ok(expression);
  return expression;
}
const entry: Entry = { path: "/alpha", display: "/alpha", root: "/", relative: "alpha", depth: 1,
  type: "file", name: "alpha", symlink: false, prune: false };

for (const predicate of ["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename"]) {
  test(`${predicate} admits the shared matcher's tokens before allocation`, async t => {
    const pattern = "*alpha";
    const reason = new Error("pattern memory denied");
    const run = fixture(t, ["/", predicate, pattern]);
    const memory = run.context.memoryBudget!;
    let attempts = 0, tokenArrays = 0;
    const from = Array.from;
    t.mock.method(Array, "from", function(...args: Parameters<typeof Array.from>) {
      if (args[0] === pattern) tokenArrays++;
      return Reflect.apply(from, Array, args);
    });
    await assert.rejects(compile({ ...run.context, memoryBudget: { reserve(bytes) {
      if (++attempts === 2) throw reason;
      return memory.reserve(bytes);
    } } }), error => error === reason);
    assert.equal(attempts, 2);
    assert.equal(tokenArrays, 0);
  });
}

for (const pattern of ["alpha", "*a"]) {
  for (const allowedPrograms of [0, 1]) {
    test(`${pattern} rejects a tiny token budget for program ${allowedPrograms + 1}`, async t => {
      const reason = new Error("token allowance exhausted");
      const run = fixture(t, ["/", "-name", pattern]);
      const memory = run.context.memoryBudget!;
      let attempts = 0;
      const tokenBytes = 128 + pattern.length * 64;
      let remaining = tokenBytes * (allowedPrograms + 1) - 1;
      await assert.rejects(compile({ ...run.context, memoryBudget: { reserve(bytes) {
        if (++attempts > 1) {
          remaining -= bytes;
          if (remaining < 0) throw reason;
        }
        return memory.reserve(bytes);
      } } }), error => error === reason);
      assert.equal(attempts, allowedPrograms + 2);
    });
  }

  test(`${pattern} shares the owning CPU allowance across candidates`, async t => {
    const reason = new Error("matching work exhausted");
    let checks = 0, stopAt = Infinity;
    const run = fixture(t, ["/", "-name", pattern, "-print"], {
      checkBudget() { if (++checks === stopAt) throw reason; },
    });
    {
      await using expression = await compile(run.context);
      const before = checks;
      assert.equal(await expression.evaluate(entry), true);
      const perCandidate = checks - before;
      assert.ok(perCandidate > entry.name.length, "checks include matcher work");
      assert.equal(run.output, "/alpha\n");
      stopAt = checks + Math.floor(perCandidate / 2);
      await assert.rejects(async () => expression.evaluate(entry), error => error === reason);
      assert.equal(checks, stopAt);
      assert.equal(run.output, "/alpha\n", "second candidate never reaches its action");
    }
    assert.equal(run.held, 0);
  });
}

for (const failure of ["work", "abort"] as const) {
  test(`pattern compilation releases token storage after ${failure}`, async t => {
    const reason = new Error(`compiler ${failure}`);
    const abort = new AbortController();
    const run = fixture(t, ["/", "-name", "alpha"], { signal: abort.signal });
    await assert.rejects(compile({ ...run.context, checkBudget() {
      if (run.reserved < 2) return;
      if (failure === "work") throw reason;
      abort.abort(reason);
    } }), error => error === reason);
    assert.equal(run.reserved, 2);
  });

  test(`pattern matching stops during ${failure} before an action`, async t => {
    const reason = new Error(`matcher ${failure}`);
    const abort = new AbortController();
    let matching = false, checks = 0;
    const run = fixture(t, ["/", "-name", "*a", "-print"], {
      signal: abort.signal,
      checkBudget() {
        if (matching && ++checks === 5) {
          if (failure === "work") throw reason;
          abort.abort(reason);
        }
      },
    });
    {
      await using expression = await compile(run.context);
      matching = true;
      await assert.rejects(async () => expression.evaluate(entry), error => error === reason);
      assert.equal(checks, 5);
      assert.equal(run.output, "");
    }
  });
}

test("pre-aborted glob invocation never allocates or traverses", async t => {
  const reason = new Error("already cancelled");
  const run = fixture(t, ["/", "-name", "*a"], { signal: AbortSignal.abort(reason) });
  const lookup = t.mock.method(run.context.fs, "lookup");
  await assert.rejects(async () => createFindCommand().execute(run.context), error => error === reason);
  assert.equal(run.reserved, 0);
  assert.equal(lookup.mock.callCount(), 0);
});

for (const outcome of ["success", "traversal", "output", "abort"] as const) {
  test(`compiled glob reservations retire after ${outcome}`, async t => {
    const reason = new Error(outcome);
    const abort = new AbortController();
    const run = fixture(t, [outcome === "traversal" ? "/missing" : "/alpha", "-name", "*a", "-print"], { signal: abort.signal });
    await writeFuseFile(run.context.fs, "/alpha", new Uint8Array());
    const write = run.context.stdout.write;
    const result = Promise.resolve(createFindCommand().execute({ ...run.context, stdout: { async write(bytes) {
      assert.ok(run.held > 0);
      if (outcome === "output") throw reason;
      if (outcome === "abort") abort.abort(reason);
      await write(bytes);
    } } }));
    if (outcome === "abort") await assert.rejects(result, error => error === reason);
    else assert.equal((await result).exitCode, outcome === "success" ? 0 : 1);
    assert.ok(run.reserved >= 3, "expression and both glob programs were admitted");
    assert.equal(run.held, 0);
  });
}
