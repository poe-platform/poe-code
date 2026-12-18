import assert from "node:assert/strict";
import { test } from "node:test";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { getOrParseSingleEvalUnit } from "../../src/shell/runtime.js";
import { ShellLimitError, ShellSyntaxError } from "../../src/shell/types.js";

test("global eval cache rejects nested syntax admitted under a more permissive depth", () => {
  const source = "{ { { :; }; }; }";
  let coldError: ShellSyntaxError | undefined;
  assert.throws(() => getOrParseSingleEvalUnit(source, false, new ParseBudget(1000, undefined, undefined, 1)), error => {
    assert.ok(error instanceof ShellSyntaxError);
    assert.equal(error.reason, "Syntax nesting exceeds 1");
    coldError = error;
    return true;
  });
  assert.ok(coldError);
  const entry = getOrParseSingleEvalUnit(source, false, new ParseBudget(1000, undefined, undefined, 32));
  assert.ok(entry);
  assert.throws(() => getOrParseSingleEvalUnit(source, false, new ParseBudget(1000, undefined, undefined, 1)), coldError);
  assert.equal(getOrParseSingleEvalUnit(source, false, new ParseBudget(1000, undefined, undefined, 32)), entry);
});

test("same-depth eval cache hits preserve parse charges and cancellation", () => {
  const source = "{ { { : cached_depth_budget; }; }; }";
  const budget = new ParseBudget(1000, undefined, undefined, 32);
  const entry = getOrParseSingleEvalUnit(source, false, budget);
  assert.ok(entry);
  assert.equal(budget.admittedUnits, entry.unitsCharged);
  const hitBudget = new ParseBudget(entry.unitsCharged, undefined, undefined, 32);
  assert.equal(getOrParseSingleEvalUnit(source, false, hitBudget), entry);
  assert.equal(hitBudget.admittedUnits, entry.unitsCharged);
  assert.throws(() => getOrParseSingleEvalUnit(source, false, new ParseBudget(entry.unitsCharged - 1, undefined, undefined, 32)),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const reason = new Error("cancelled cached eval");
  assert.throws(() => getOrParseSingleEvalUnit(source, false, new ParseBudget(0, AbortSignal.abort(reason), undefined, 32)),
    error => error === reason);
});

test("eval rejects cached deep syntax across distinct shell instances before executing it", async context => {
  let commandsRun = 0;
  const commands = new CommandRegistry([
    { name: "record", execute() { commandsRun++; return { exitCode: 0 }; } },
  ]);
  const fresh = new Shell({ fs: createMemoryFuseFileSystem(), commands, limits: { maxSyntaxDepth: 1 } });
  const permissive = new Shell({ fs: createMemoryFuseFileSystem(), commands, limits: { maxSyntaxDepth: 32 } });
  const cached = new Shell({ fs: createMemoryFuseFileSystem(), commands, limits: { maxSyntaxDepth: 1 } });
  context.after(() => fresh.dispose());
  context.after(() => permissive.dispose());
  context.after(() => cached.dispose());
  const source = "eval '{ { { record; }; }; }'";
  const cold = await fresh.exec(source);
  assert.notEqual(cold.exitCode, 0);
  assert.ok(cold.stderr.includes("syntax error"), cold.stderr);
  assert.equal(commandsRun, 0);
  assert.equal((await permissive.exec(source)).exitCode, 0);
  assert.equal(commandsRun, 1);
  const warm = await cached.exec(source);
  assert.equal(commandsRun, 1, "rejected syntax must not execute the nested command");
  assert.equal(warm.exitCode, cold.exitCode);
  assert.equal(warm.stderr, cold.stderr);
  assert.equal(warm.stdout, cold.stdout);
  assert.equal((await permissive.exec(source)).exitCode, 0);
  assert.equal(commandsRun, 2);
});
