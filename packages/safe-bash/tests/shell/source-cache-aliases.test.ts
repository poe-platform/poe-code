import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";

for (const source of [
  `if false; then ${": hello; ".repeat(1500)}fi; echo ok`,
  "echo first\necho second",
  "unused ok",
]) {
  test(`unchanged aliases reuse parsed units: ${source.slice(0, 30)}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    for (const command of basicCommands()) shell.register(command);
    const session = shell.createSession();
    context.after(() => session.dispose());
    context.after(() => shell.dispose());
    await session.exec("shopt -s expand_aliases; alias unused=echo other=false");
    const run = context.mock.method(Runtime.prototype, "runUnit");
    const first = await session.exec(source);
    const scripts = run.mock.calls.map(call => call.arguments[0]);
    run.mock.resetCalls();
    const second = await session.exec(source);
    assert.deepEqual([second.stdout, second.stderr, second.exitCode], [first.stdout, "", 0]);
    assert.equal(run.mock.calls.length, scripts.length);
    for (const [index, call] of run.mock.calls.entries()) assert.equal(call.arguments[0], scripts[index]);

    // Session restoration and insertion order do not change alias definitions.
    await session.exec("unalias -a; alias other=false unused=echo");
    run.mock.resetCalls();
    await session.exec(source);
    for (const [index, call] of run.mock.calls.entries()) assert.equal(call.arguments[0], scripts[index]);
  });
}

test("cached aliases follow redefinition, removal and expansion options", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  context.after(() => session.dispose());
  context.after(() => shell.dispose());
  const source = "echo original";
  for (const [setup, expected] of [
    ["shopt -s expand_aliases; alias echo='echo first'", "first original\n"],
    ["alias echo='echo second'", "second original\n"],
    ["shopt -u expand_aliases", "original\n"],
    ["shopt -s expand_aliases", "second original\n"],
    ["unalias echo", "original\n"],
  ]) {
    assert.equal((await session.exec(setup!)).exitCode, 0);
    for (let repeat = 0; repeat < 2; repeat++) {
      const result = await session.exec(source);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [expected, "", 0]);
    }
  }
  // A regular invocation must not consume a session's alias-expanded first unit.
  await session.exec("alias echo='echo session'");
  await session.exec(source);
  await shell.exec("");
  const ordinary = await shell.exec(source);
  assert.deepEqual([ordinary.stdout, ordinary.stderr, ordinary.exitCode], ["original\n", "", 0]);
});

test("cached units observe alias changes and disabled expansion between lines", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());
  const source = `shopt -s expand_aliases; alias echo='echo first'
echo original
alias echo='echo second'
echo original
shopt -u expand_aliases
echo original
shopt -s expand_aliases; unalias echo
echo original`;
  for (let repeat = 0; repeat < 3; repeat++) {
    const result = await shell.exec(source);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["first original\nsecond original\noriginal\noriginal\n", "", 0]);
  }
});

test("alias cache hits preserve parse admission and syntax depth", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  const session = shell.createSession();
  context.after(() => session.dispose());
  context.after(() => shell.dispose());
  await session.exec("shopt -s expand_aliases; alias go=': expanded'");
  const source = "go\n{ { { go; }; }; }";
  const options = { limits: { maxSyntaxDepth: 32 } };
  assert.equal((await session.exec(source, options)).exitCode, 0);
  const cache = shell._getSourceParseCache(source, 32);
  const first = cache.first0;
  const next = first?.nextCached;
  assert.ok(first && next, "alias-expanded units should enter the cache");
  const units = first.unitsCharged + next.unitsCharged;
  assert.equal((await session.exec(source, { limits: { maxSyntaxDepth: 32, maxParseUnits: units } })).exitCode, 0);
  assert.equal(cache.first0, first);
  assert.equal(first.nextCached, next);
  await assert.rejects(session.exec(source, { limits: { maxSyntaxDepth: 32, maxParseUnits: units - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const strict = await session.exec(source, { limits: { maxSyntaxDepth: 1 } });
  assert.notEqual(strict.exitCode, 0);
  assert.ok(strict.stderr.includes("Syntax nesting exceeds 1"), strict.stderr);
});

test("alias cache follows locale and extglob changes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  context.after(() => session.dispose());
  context.after(() => shell.dispose());
  await session.exec("shopt -s expand_aliases; alias go=echo");
  for (const locale of ["C", "C.UTF-8", "C"]) {
    await session.exec(`LC_ALL=${locale}`);
    for (let repeat = 0; repeat < 2; repeat++) {
      const result = await session.exec("go $'\\u00e9'");
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [locale === "C" ? "\\u00E9\n" : "é\n", "", 0]);
    }
  }
  const source = "case yes in @(yes|ok)) go hit;; esac";
  for (const option of ["-s", "-u", "-s"]) {
    await session.exec(`shopt ${option} extglob`);
    for (let repeat = 0; repeat < 2; repeat++) {
      const result = await session.exec(source);
      if (option === "-s") assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["hit\n", "", 0]);
      else assert.notEqual(result.exitCode, 0);
    }
  }
});

test("alias redefinitions replace cached units without retaining old variants", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  const session = shell.createSession();
  context.after(() => session.dispose());
  context.after(() => shell.dispose());
  await session.exec("shopt -s expand_aliases; alias go=': 0'");
  const run = context.mock.method(Runtime.prototype, "runUnit");
  await session.exec("go");
  const original = run.mock.calls.at(-1)!.arguments[0];
  run.mock.resetCalls();
  for (let index = 1; index < 40; index++) {
    await session.exec(`alias go=': ${index}'`);
    await session.exec("go");
    run.mock.resetCalls();
  }
  await session.exec("alias go=': 0'");
  await session.exec("go");
  assert.notEqual(run.mock.calls.at(-1)!.arguments[0], original);
});
