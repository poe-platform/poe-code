import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

for (const count of [32, 64]) {
  test(`alias accounts initial state once for ${count} assignments`, async () => {
    let visits = 0;
    class CountingMap extends Map<string, string> {
      override *[Symbol.iterator]() {
        for (const entry of super[Symbol.iterator]()) {
          visits++;
          yield entry;
        }
      }
    }
    const aliases = new CountingMap([["initial", "value"], ["other", "value"]]);
    const args = Array.from({ length: count }, (_, i) => `a${String(i).padStart(3, "0")}=v`);
    const context = { args, signal: new AbortController().signal } as CommandContext;
    assert.deepEqual(await createAliasCommand({ aliases }).execute(context), { exitCode: 0 });
    assert.equal(aliases.size, count + 2);
    assert.equal(visits, 2);
  });
}

test("alias updates UTF-8 storage for replacements, shrinking values and empty values", async () => {
  const aliases = new Map([["é", "😀"]]);
  const command = createAliasCommand({ aliases, limits: { maxAliasBytes: 8 } });
  const context = {
    args: ["é=", "猫=é", "é=x", "猫=", "é=😀"],
    signal: new AbortController().signal,
  } as CommandContext;
  await assert.rejects(async () => command.execute(context), /storage limit/);
  assert.deepEqual([...aliases], [["é", "x"], ["猫", ""]]);
  assert.deepEqual(await command.execute({ ...context, args: ["猫=é"] }), { exitCode: 0 });
  assert.deepEqual([...aliases], [["é", "x"], ["猫", "é"]]);
});

test("alias recounts externally added, replaced and deleted definitions on reuse", async () => {
  const aliases = new Map<string, string>();
  const command = createAliasCommand({ aliases, limits: { maxAliasBytes: 6 } });
  const context = { args: ["a=x"], signal: new AbortController().signal } as CommandContext;
  assert.deepEqual(await command.execute(context), { exitCode: 0 });
  aliases.set("b", "😀");
  await assert.rejects(async () => command.execute({ ...context, args: ["a=xx"] }), /storage limit/);
  assert.equal(aliases.get("a"), "x");
  aliases.set("b", "é");
  assert.deepEqual(await command.execute({ ...context, args: ["a=xx"] }), { exitCode: 0 });
  aliases.delete("b");
  assert.deepEqual(await command.execute({ ...context, args: ["a=12345"] }), { exitCode: 0 });
  assert.deepEqual([...aliases], [["a", "12345"]]);
});

test("alias can shrink externally supplied state back within its storage limit", async () => {
  const aliases = new Map([["a", "oversized"], ["b", "x"]]);
  const context = { args: ["a="], signal: new AbortController().signal } as CommandContext;
  assert.deepEqual(await createAliasCommand({ aliases, limits: { maxAliasBytes: 3 } }).execute(context), { exitCode: 0 });
  assert.deepEqual([...aliases], [["a", ""], ["b", "x"]]);
});

test("alias preserves cancellation while accounting initial state", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel alias accounting");
  class AbortingMap extends Map<string, string> {
    override *[Symbol.iterator]() {
      for (const entry of super[Symbol.iterator]()) {
        controller.abort(reason);
        yield entry;
      }
    }
  }
  const aliases = new AbortingMap([["a", "old"]]);
  const context = { args: ["b=new"], signal: controller.signal } as CommandContext;
  await assert.rejects(async () => createAliasCommand({ aliases }).execute(context), error => error === reason);
  assert.equal(aliases.get("a"), "old");
  assert.equal(aliases.has("b"), false);
});
