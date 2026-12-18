import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";

for (const source of ["{ { { touch; }; }; }", ":\n{ { { touch; }; }; }"]) {
  test(`cached source honors a stricter syntax depth: ${JSON.stringify(source)}`, async context => {
    let commandsRun = 0;
    const commands = new CommandRegistry([
      { name: "touch", execute() { commandsRun++; return { exitCode: 0 }; } },
    ]);
    const fresh = new Shell({ fs: createMemoryFuseFileSystem(), commands });
    const cached = new Shell({ fs: createMemoryFuseFileSystem(), commands });
    context.after(() => fresh.dispose());
    context.after(() => cached.dispose());

    const strict = { limits: { maxSyntaxDepth: 1 } };
    const permissive = { limits: { maxSyntaxDepth: 32 } };
    const cold = await fresh.exec(source, strict);
    assert.notEqual(cold.exitCode, 0);
    assert.ok(cold.stderr.includes("Syntax nesting exceeds 1"), cold.stderr);
    assert.equal(commandsRun, 0);

    assert.equal((await cached.exec(source, permissive)).exitCode, 0);
    assert.equal((await cached.exec(source, permissive)).exitCode, 0);
    assert.equal(commandsRun, 2);
    const warm = await cached.exec(source, strict);
    assert.equal(commandsRun, 2, "rejected syntax must not execute the nested command");
    assert.equal(warm.exitCode, cold.exitCode);
    assert.equal(warm.stderr, cold.stderr);
    assert.equal(warm.stdout, cold.stdout);
    assert.equal((await cached.exec(source, permissive)).exitCode, 0);
    assert.equal(commandsRun, 3);
  });
}

test("warm source parsing still enforces parse charges and cancellation", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const source = ":\n{ { { :; }; }; }";
  assert.equal((await shell.exec(source, { limits: { maxSyntaxDepth: 32 } })).exitCode, 0);
  const cache = shell._getSourceParseCache(source, 32);
  const first = cache.first0;
  const next = first?.nextCached;
  assert.ok(first && next);
  const units = first.unitsCharged + next.unitsCharged;
  assert.ok(units > 0);
  for (let iteration = 0; iteration < 2; iteration++) {
    assert.equal((await shell.exec(source, { limits: { maxSyntaxDepth: 32, maxParseUnits: units } })).exitCode, 0);
    assert.equal(shell._getSourceParseCache(source, 32), cache);
    assert.equal(cache.first0, first);
    assert.equal(first.nextCached, next);
  }
  await assert.rejects(shell.exec(source, { limits: { maxSyntaxDepth: 32, maxParseUnits: units - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const reason = new Error("cancelled cached source");
  await assert.rejects(shell.exec(source, { limits: { maxSyntaxDepth: 32 }, signal: AbortSignal.abort(reason) }),
    error => error === reason);
});

test("default depth rejects source cached with a permissive override", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxSyntaxDepth: 1 } });
  context.after(() => shell.dispose());
  const source = ":\n{ { { :; }; }; }";
  const cold = await shell.exec(source);
  assert.notEqual(cold.exitCode, 0);
  assert.equal((await shell.exec(source, { limits: { maxSyntaxDepth: 32 } })).exitCode, 0);
  const warm = await shell.exec(source);
  assert.equal(warm.exitCode, cold.exitCode);
  assert.equal(warm.stderr, cold.stderr);
  assert.equal(warm.stdout, cold.stdout);
});
