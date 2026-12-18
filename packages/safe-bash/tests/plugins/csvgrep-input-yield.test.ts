import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrep } from "../../src/commands/csvgrep/index.js";

test("bundled csvgrep yields during empty stdin and closes it on cancellation", async t => {
  t.mock.method(Date, "now", () => 0);
  t.mock.method(performance, "now", () => 0);
  const controller = new AbortController();
  const reason = new Error("stop empty input");
  let pulls = 0, closes = 0;
  const context: CommandContext = {
    command: "csvgrep", args: ["-cx", "-ma"], cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin: { [Symbol.asyncIterator]: () => ({
      async next(): Promise<IteratorResult<Uint8Array>> {
        if (pulls === 12000) return { done: true, value: undefined };
        pulls++;
        return { done: false, value: new Uint8Array() };
      },
      async return(): Promise<IteratorResult<Uint8Array>> {
        closes++;
        return { done: true, value: undefined };
      }
    }) },
    stdout: { async write() { assert.fail("output before cancellation"); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } }
  };
  const turn = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(csvgrep(context), error => error === reason);
    assert.ok(pulls > 0 && pulls <= 4096);
    assert.equal(closes, 1);
  } finally { clearImmediate(turn); }
});
