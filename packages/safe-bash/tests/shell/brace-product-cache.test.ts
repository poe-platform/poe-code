import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { expandBraces } from "../../src/shell/brace-expansion.js";
import type { Word } from "../../src/shell/parser.js";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { ShellLimitError, type ShellLimits } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

function budgetFor(context: TestContext, limits: ShellLimits = {}): Budget {
  const budget = new Budget(resolveLimits(limits));
  context.after(() => { budget.close(); budget.values.close(); });
  return budget;
}

function wordFor(value: string): Word {
  return Object.freeze({ offset: 0, parts: [{ kind: "text" as const, value, quoted: false }] });
}

async function expand(word: Word, budget: Budget): Promise<Word[]> {
  const words: Word[] = [];
  for await (const value of expandBraces(word, budget, budget.signal)) words.push(value);
  return words;
}

test("literal brace products reuse ordered words only within one execution", async context => {
  const word = wordFor("{x,y}".repeat(10));
  const first = budgetFor(context);
  const second = budgetFor(context);
  const expected = Array.from({ length: 1024 }, (_, i) => i.toString(2).padStart(10, "0").replaceAll("0", "x").replaceAll("1", "y"));
  const values = await expand(word, first);
  assert.deepEqual(values.map(value => value.parts[0]?.kind === "text" ? value.parts[0].value : undefined), expected);
  const repeated = await expand(word, first);
  assert.deepEqual(repeated, values);
  assert.equal(repeated[0], values[0], "repeated expansion must reuse materialized syntax");
  const other = await expand(word, second);
  assert.deepEqual(other, values);
  assert.notEqual(other[0], values[0]);
  first.resetCountersForWarmReuse();
  const warmed = await expand(word, first);
  assert.deepEqual(warmed, values);
  assert.notEqual(warmed[0], values[0], "warm reuse must release the previous execution's products");
});

test("cached literal products retain per-use parse admission", async context => {
  const word = wordFor("{a,b}{c,d}");
  const measured = budgetFor(context);
  await expand(word, measured);
  const units = measured.parsing.admittedUnits;
  const budget = budgetFor(context, { maxParseUnits: units * 2 - 1 });
  await expand(word, budget);
  await assert.rejects(expand(word, budget), error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
});

test("cached products still check available expansion memory and cancellation", async context => {
  const word = wordFor("{a,b}{c,d}");
  const budget = budgetFor(context, { maxExpansionBytes: 32768 });
  await expand(word, budget);
  const held = budget.values.scope();
  held.reserveBytes(32768 - 64);
  await assert.rejects(expand(word, budget), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  held.close();
  const cancelled = budgetFor(context);
  await expand(word, cancelled);
  const reason = { cancelled: "cached product" };
  cancelled.abort(reason);
  await assert.rejects(expand(word, cancelled), error => error === reason);
});

test("incomplete brace expansion cannot publish a partial product", async context => {
  const word = wordFor("{a,b}{c,d}");
  const budget = budgetFor(context);
  const iterator = expandBraces(word, budget, budget.signal);
  const first = await iterator.next();
  await iterator.return(undefined);
  const values = await expand(word, budget);
  assert.equal(values.length, 4);
  assert.notEqual(values[0], first.value);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
});

test("repeated literal products respect braceexpand changes and positional ordering", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('for mode in -B +B -B; do set "$mode"; set -- {a,b}{c,d}; args "$@"; done');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["ac","ad","bc","bd"]["{a,b}{c,d}"]["ac","ad","bc","bd"]');
});

test("repeated braces evaluate variables, substitutions and globs afresh", async context => {
  const { shell, fs, commands } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  commands.register({ name: "add", async execute({ args }) {
    await writeFuseFile(fs, `/work/${args[0]}`, new Uint8Array());
    return { exitCode: 0 };
  } });
  const result = await shell.exec('for value in a b; do add "$value"; args {$value,$(say "$value")}; args /work/{a,b}*; done');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["a","a"]["/work/a","/work/b*"]["b","b"]["/work/a","/work/b"]');
});

test("reuse preserves the cold expansion's exact memory reservations", async context => {
  const word = wordFor("{x,y}".repeat(10));
  const budget = budgetFor(context, { maxExpansionBytes: 32768 });
  const allocation = context.mock.method(budget.values, "allocate");
  const grow = context.mock.method(budget.values, "grow");
  let peak = 0;
  const measure = async (): Promise<Word[]> => {
    const words: Word[] = [];
    for await (const value of expandBraces(word, budget, budget.signal)) {
      peak = Math.max(peak, budget.values.usage.bytes);
      words.push(value);
    }
    return words;
  };
  const first = await measure();
  const coldPeak = peak;
  const coldAllocations = allocation.mock.callCount() + grow.mock.callCount();
  allocation.mock.resetCalls();
  grow.mock.resetCalls();
  peak = 0;
  const cached = await measure();
  assert.equal(cached[0], first[0]);
  assert.equal(peak, coldPeak, "replay must admit the same tree and per-word memory");
  assert.ok(allocation.mock.callCount() + grow.mock.callCount() < coldAllocations / 4);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
});

test("product reuse is bounded and releases entries at execution end", async context => {
  const budget = budgetFor(context);
  for (let index = 0; index < 24; index++) await expand(wordFor(`${index}{a,b}`), budget);
  assert.equal(budget.braceProducts?.size, 16);
  const large = wordFor("{x,y}".repeat(11));
  const fresh = budgetFor(context);
  await expand(large, fresh);
  assert.equal(fresh.braceProducts?.has(large) ?? false, false);
  const long = wordFor("z".repeat(64) + "{x,y}".repeat(9));
  await expand(long, fresh);
  assert.equal(fresh.braceProducts?.has(long) ?? false, false);
  budget.close();
  assert.equal(budget.braceProducts, undefined);
});


test("cached products yield cooperatively and preserve cancellation reasons", async context => {
  const budget = budgetFor(context);
  const word = wordFor("{x,y}".repeat(10));
  await expand(word, budget);
  const reason = { cancelled: "product replay" };
  let yields = 0;
  registerYieldCheckpoint(budget.signal, () => { yields++; budget.abort(reason); });
  await assert.rejects(expand(word, budget), error => error === reason);
  assert.equal(yields, 1);
  assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
});
