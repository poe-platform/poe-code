import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compileFindExpression, type Entry } from "./expression.js";
import { createFindCommand } from "./index.js";
import { FindRegexBudget } from "./regex.js";

const entry: Entry = { path: "/aaa", display: "/aaa", root: "/aaa", relative: "", depth: 0,
  type: "directory", name: "aaa", symlink: false, prune: false };
function context(args: string[], overrides: Partial<CommandContext> = {}): CommandContext {
  return { command: "find", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected action"); } },
    stderr: { async write() {} }, ...overrides };
}
const compile = async (ctx: CommandContext) => {
  const expression = await compileFindExpression(ctx,
    async () => { assert.fail("unexpected execution"); }, createByteDirectoryReader());
  assert.ok(expression);
  return expression;
};

for (const failure of ["work", "memory", "abort"] as const) {
  test(`regex compilation admits ${failure} before reference lookup or actions`, async t => {
    const reason = new Error(failure);
    const ctx = context(["/aaa", "-regextype", "posix-extended", "-regex", "/(a+)+$", "-newer", "/reference", "-print"],
      failure === "work" ? { checkBudget() { throw reason; } }
        : failure === "memory" ? { memoryBudget: { reserve() { throw reason; } } }
        : { signal: AbortSignal.abort(reason) });
    const lookup = t.mock.method(ctx.fs, "lookup", async () => { assert.fail("unexpected lookup"); });
    await assert.rejects(compile(ctx), error => error === reason);
    assert.equal(lookup.mock.callCount(), 0);
  });
}

for (const failure of ["work", "abort"] as const) {
  test(`tiny nested repetitions check ${failure} inside matching`, async () => {
    const reason = new Error(failure);
    const abort = new AbortController();
    let matching = false, checks = 0;
    const expression = await compile(context(["/aaa", "-regextype", "posix-extended", "-regex", "/(a+)+$", "-print"], {
      signal: abort.signal,
      checkBudget() {
        if (matching && ++checks === 8) {
          if (failure === "abort") abort.abort(reason);
          else throw reason;
        }
      },
    }));
    try {
      matching = true;
      await assert.rejects(async () => expression.evaluate(entry), error => error === reason);
      assert.equal(checks, 8);
    } finally { await expression[Symbol.asyncDispose](); }
  });
}

for (const locale of ["C", "C.UTF-8"]) for (const failure of ["success", "syntax", "work", "memory", "abort", "action"] as const) {
  test(`regex memory is released after ${failure} in ${locale}`, async () => {
    let held = 0, reserved = 0, released = 0;
    let matching = false;
    const abort = new AbortController();
    const reason = new Error(failure);
    const ctx = context(["/aaa", "-maxdepth", "0", "-regextype", "posix-extended", "-regex", failure === "syntax" ? "[" : "/(a+)+$", "-print"], {
      env: { LC_ALL: locale },
      signal: abort.signal,
      checkBudget() { if (matching && failure === "work") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (matching && failure === "memory") throw reason;
        held += bytes; reserved++;
        return () => { held -= bytes; released++; };
      } },
      stdout: { async write() { if (failure === "action") throw reason; } },
    });
    await mkdirFusePath(ctx.fs, "/aaa");
    if (["work", "memory", "abort"].includes(failure)) {
      await using expression = await compile(ctx);
      assert.ok(held > 0);
      const compiled = held;
      assert.equal(await expression.evaluate(entry), true);
      assert.equal(held, compiled, "matching scratch retires before the next path");
      matching = true;
      if (failure === "abort") abort.abort(reason);
      await assert.rejects(async () => expression.evaluate(entry), error => error === reason);
    } else {
      const result = await createFindCommand().execute(ctx);
      assert.equal(result.exitCode, failure === "success" ? 0 : failure === "syntax" ? 2 : 1);
    }
    assert.ok(reserved > 0);
    assert.equal(held, 0);
    assert.equal(released, reserved);
  });
}

test("regex budget failure stops later roots, traversal, print, and queued exec", async t => {
  const reason = new Error("matcher budget");
  let matching = false, checks = 0, actions = 0, failed = false;
  const ctx = context(["/aaa", "/later", "-exec", "echo", "{}", "+", ",", "-regextype", "posix-extended", "-regex", "/(a+)+$", "-print"], {
    checkBudget() {
      if (matching && ++checks === 8) { failed = true; throw reason; }
    },
    stdout: { async write() { actions++; } },
    invoke: async () => { actions++; return { exitCode: 0 }; },
  });
  await mkdirFusePath(ctx.fs, "/aaa/child", { recursive: true });
  await mkdirFusePath(ctx.fs, "/later");
  const lookup = ctx.fs.lookup.bind(ctx.fs);
  t.mock.method(ctx.fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    assert.equal(failed, false, "no lookup after matcher failure");
    const result = await lookup(...args);
    matching = true;
    return result;
  });
  await assert.rejects(async () => createFindCommand().execute(ctx), error => error === reason);
  assert.equal(failed, true);
  assert.equal(actions, 0);
});

for (const [predicate, pattern, display, expected] of [
  ["-regex", "/(aaa|bbb)", "/aaa", true],
  ["-regex", "/(aaa|bbb)", "/aaax", false],
  ["-iregex", "/(AAA|BBB)", "/bbb", true],
  ["-regex", "/[[:digit:]]+", "/123", true],
  ["-regex", "/é😀", "/é😀", true],
  ["-regex", "/.*", Uint8Array.of(47, 255), true],
] as const) test(`bounded regex preserves whole paths: ${predicate} ${pattern}`, async () => {
  await using expression = await compile(context(["/", "-regextype", "posix-extended", predicate, pattern]));
  assert.equal(await expression.evaluate({ ...entry, display }), expected);
});

test("matcher ledger charges compilation and each tiny match to the caller", async () => {
  let checks = 0, stopAt = Infinity;
  const reason = new Error("finite matcher budget");
  using budget = new FindRegexBudget(context([], {
    checkBudget() { if (++checks === stopAt) throw reason; },
  }));
  const matches = await budget.compile("/(a+)+$", "/(a+)+$", false, "posix-extended");
  const compiledWork = budget.usage.work;
  assert.ok(compiledWork > 0);
  assert.equal(await matches("/aaa"), true);
  const matchedWork = budget.usage.work;
  assert.ok(matchedWork > compiledWork, "matcher reports work beyond compilation");
  stopAt = checks + 8;
  await assert.rejects(matches("/aaa"), error => error === reason);
  assert.ok(budget.usage.work > matchedWork, "failure occurs during charged matching work");
  assert.equal(checks, stopAt);
});

for (const failure of ["work", "memory"] as const) test(`regex parser retires allocations when compilation exhausts ${failure}`, async () => {
  const reason = new Error(`compile ${failure}`);
  let checks = 0, held = 0, reservations = 0;
  {
    using budget = new FindRegexBudget(context([], {
      checkBudget() { if (++checks === 8 && failure === "work") throw reason; },
      memoryBudget: { reserve(bytes) {
        if (++reservations === 2 && failure === "memory") throw reason;
        held += bytes;
        return () => { held -= bytes; };
      } },
    }));
    await assert.rejects(budget.compile("/(a+)+$", "/(a+)+$", false, "posix-extended"), error => error === reason);
    assert.ok(held > 0, "source was admitted before parser failure");
  }
  assert.equal(held, 0);
});

for (const [type, pattern] of [["findutils-default", "/\\(a+\\)+$"], ["posix-basic", "/\\(a\\+\\)\\+$"]] as const) {
  test(`${type} matching retains work, memory and cancellation admission`, async () => {
    let held = 0, checks = 0, matching = false;
    const abort = new AbortController(), reason = new Error("dialect matching cancelled");
    {
      using budget = new FindRegexBudget(context([], {
        signal: abort.signal,
        checkBudget() { if (matching && ++checks === 8) abort.abort(reason); },
        memoryBudget: { reserve(bytes) { held += bytes; return () => { held -= bytes; }; } },
      }));
      const matches = await budget.compile(pattern, pattern, false, type);
      const compiled = held;
      assert.ok(compiled > 0);
      assert.equal(await matches("/aaa"), true);
      assert.equal(held, compiled);
      matching = true;
      await assert.rejects(matches("/aaa"), error => error === reason);
      assert.equal(checks, 8);
      assert.equal(held, compiled);
    }
    assert.equal(held, 0);
  });
}
