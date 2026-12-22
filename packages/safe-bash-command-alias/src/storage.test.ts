import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

for (const count of [32, 64, 128]) {
  for (const [name, value] of [["a", "猫".repeat(count)], ["猫".repeat(count), "x"]]) {
    test(`alias rejects oversized ${name === "a" ? "value" : "name"} storage without encoding (${count})`, async (t) => {
      const aliases = new Map<string, string>();
      const encode = t.mock.method(TextEncoder.prototype, "encode");
      const write = t.mock.fn();
      const context = {
        args: [`${name}=${value}`], signal: new AbortController().signal,
        stdout: { write }, stderr: { write },
      } as CommandContext;
      await assert.rejects(
        async () => createAliasCommand({ aliases, limits: { maxAliasBytes: 8 } }).execute(context),
        { name: "RangeError", message: "alias storage limit exceeded" },
      );
      assert.equal(aliases.size, 0);
      assert.equal(write.mock.callCount(), 0);
      assert.equal(encode.mock.callCount(), 0);
    });
  }
}

test("alias counts host state and shrinking replacements without encoding", async (t) => {
  const aliases = new Map([["猫".repeat(32), "😀".repeat(32)]]);
  const command = createAliasCommand({ aliases, limits: { maxAliasBytes: 8 } });
  const context = { args: ["a=x"], signal: new AbortController().signal } as CommandContext;
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  await assert.rejects(async () => command.execute(context), /alias storage limit exceeded/);
  assert.equal(aliases.has("a"), false);
  aliases.clear();
  aliases.set("猫", "😀".repeat(32));
  assert.deepEqual(await command.execute({ ...context, args: ["猫=é", "a=é"] }), { exitCode: 0 });
  assert.deepEqual([...aliases], [["猫", "é"], ["a", "é"]]);
  assert.equal(encode.mock.callCount(), 0);
});

for (const text of ["ascii", "é", "猫", "😀", "\ud800", "\udc00", "\ud800a", "\ud800\ud800", "😀\udc00", "é猫😀\ud800"]) {
  test(`alias storage counts exact UTF-8 bytes for ${JSON.stringify(text)}`, async () => {
    const bytes = new TextEncoder().encode(text).length * 2;
    for (const maxAliasBytes of [bytes, bytes - 1]) {
      const aliases = new Map<string, string>();
      const command = createAliasCommand({ aliases, limits: { maxAliasBytes } });
      const context = { args: [`${text}=${text}`], signal: new AbortController().signal } as CommandContext;
      if (maxAliasBytes === bytes) {
        assert.deepEqual(await command.execute(context), { exitCode: 0 });
        assert.deepEqual([...aliases], [[text, text]]);
      } else {
        await assert.rejects(async () => command.execute(context), /alias storage limit exceeded/);
        assert.equal(aliases.size, 0);
      }
    }
  });
}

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
