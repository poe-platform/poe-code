import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

test("alias rejects oversized arguments without encoding or scanning the whole input", async (t) => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const context = {
    args: ["a=".padEnd(4096, "x")], signal: new AbortController().signal,
  } as CommandContext;
  await assert.rejects(
    async () => createAliasCommand({ limits: { maxArgumentBytes: 8 } }).execute(context),
    { name: "RangeError", message: "alias argument limit exceeded" },
  );
  assert.equal(encode.mock.callCount(), 0);
  assert.ok(codePointAt.mock.callCount() <= 9);
});

for (const value of ["", "ascii", "é", "€", "😀", "\ud800", "\udc00", "\ud800a", "\ud800\ud800", "😀\udc00", "é€😀\ud800"]) {
  test(`alias counts exact UTF-8 bytes for ${JSON.stringify(value)}`, async () => {
    const args = ["first=x", `a=${value}`];
    const byteLength = args.reduce((sum, arg) => sum + new TextEncoder().encode(arg).length, 0);
    for (const maxArgumentBytes of [byteLength, byteLength - 1]) {
      const aliases = new Map<string, string>();
      const command = createAliasCommand({ aliases, limits: { maxArgumentBytes } });
      const context = { args, signal: new AbortController().signal } as CommandContext;
      if (maxArgumentBytes === byteLength) {
        assert.equal((await command.execute(context)).exitCode, 0);
        assert.deepEqual([...aliases], [["first", "x"], ["a", value]]);
      } else {
        await assert.rejects(async () => command.execute(context), /alias argument limit exceeded/);
        assert.equal(aliases.size, 0);
      }
    }
  });
}

for (const prefix of [["-p"], ["--help"], ["known"], ["new=x"], ["missing"], ["-x"]]) {
  test(`alias preflights every argument before processing ${JSON.stringify(prefix)}`, async (t) => {
    const aliases = new Map([["known", "value"]]);
    const write = t.mock.fn();
    const context = {
      args: [...prefix, "a=".padEnd(4096, "x")], signal: new AbortController().signal,
      stdout: { write }, stderr: { write },
    } as CommandContext;
    await assert.rejects(
      async () => createAliasCommand({ aliases, limits: { maxArgumentBytes: 8 } }).execute(context),
      /alias argument limit exceeded/,
    );
    assert.deepEqual([...aliases], [["known", "value"]]);
    assert.equal(write.mock.callCount(), 0);
  });
}

test("alias checks cancellation before inspecting an argument", async (t) => {
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const codePointAt = t.mock.method(String.prototype, "codePointAt");
  const reason = new Error("cancelled");
  const context = { args: ["a=".padEnd(4096, "x")], signal: AbortSignal.abort(reason) } as CommandContext;
  await assert.rejects(async () => createAliasCommand().execute(context), reason);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(codePointAt.mock.callCount(), 0);
});
