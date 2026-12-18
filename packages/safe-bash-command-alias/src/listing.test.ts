import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createAliasCommand } from "./index.js";

for (const reverse of [false, true]) {
  for (const args of [[], ["-p"], ["z", "a\u{10000}", "a\uE000", "a"]]) {
    test(`alias listing uses UTF-8 order: reverse=${reverse}, args=${JSON.stringify(args)}`, async () => {
      const entries: [string, string][] = [["a", "prefix"], ["a\uE000", "bmp"], ["a\u{10000}", "astral"], ["z", "last"]];
      const aliases = new Map(reverse ? entries.toReversed() : entries);
      const before = [...aliases];
      let stdout = "";
      let stderr = "";
      const context = {
        args, signal: new AbortController().signal,
        stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      } as CommandContext;
      assert.equal((await createAliasCommand({ aliases }).execute(context)).exitCode, 0);
      // Recorded UTF-8 byte order: EE 80 80 (U+E000) precedes F0 90 80 80 (U+10000).
      assert.equal(stdout, args.length > 1
        ? "alias z='last'\nalias a\u{10000}='astral'\nalias a\uE000='bmp'\nalias a='prefix'\n"
        : "alias a='prefix'\nalias a\uE000='bmp'\nalias a\u{10000}='astral'\nalias z='last'\n");
      assert.equal(stderr, "");
      assert.deepEqual([...aliases], before);
    });
  }
}

test("alias listing awaits each write and checks cancellation before the next entry", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel listing");
  const writes: string[] = [];
  let finishWrite!: () => void;
  const pendingWrite = new Promise<void>(resolve => { finishWrite = resolve; });
  const context = {
    args: [], signal: controller.signal,
    stdout: { write(bytes: Uint8Array) {
      writes.push(new TextDecoder().decode(bytes));
      return pendingWrite;
    } },
  } as CommandContext;
  const execution = createAliasCommand({ aliases: new Map([["b", "second"], ["a", "first"]]) }).execute(context);
  await Promise.resolve();
  assert.deepEqual(writes, ["alias a='first'\n"]);
  controller.abort(reason);
  finishWrite();
  await assert.rejects(async () => execution, error => error === reason);
  assert.deepEqual(writes, ["alias a='first'\n"]);
});
