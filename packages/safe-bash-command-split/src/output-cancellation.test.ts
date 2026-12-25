import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { files, run } from "./test-helpers.js";

for (const { name, args, pendingWrite, expected } of [
  { name: "first selected chunk", args: ["-n", "1/2"], pendingWrite: 1, expected: "a" },
  { name: "subsequent selected chunk", args: ["-n", "1/2"], pendingWrite: 2, expected: "a\n" },
  { name: "verbose message", args: ["-l", "1", "--verbose"], pendingWrite: 1, expected: "creating file 'xaa'\n" },
]) {
  test(`split cancels a pending ${name} write and observes its later rejection`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("cancel split output");
    let rejectSink!: (error: Error) => void;
    const sink = new Promise<void>((_resolve, reject) => { rejectSink = reject; });
    let startedWriting!: () => void;
    const writing = new Promise<void>(resolve => { startedWriting = resolve; });
    let writes = 0;
    let output = "";
    let closed = false;
    let settled = false;
    const input = (async function* () {
      try { yield Buffer.from("a\nb\n"); }
      finally { closed = true; }
    })();
    const execution = run(args, input, { limits: { maxChunkBytes: 1 } }, {
      fs, signal: controller.signal,
      stdout: { write(bytes) {
        output += Buffer.from(bytes).toString();
        if (++writes !== pendingWrite) return Promise.resolve();
        startedWriting();
        return sink;
      } },
    });
    const rejected = assert.rejects(execution, error => {
      settled = true;
      return error === reason;
    });
    try {
      await writing;
      controller.abort(reason);
      await setImmediate();
      assert.equal(settled, true, "execute must reject while the sink is still pending");
      await rejected;
      assert.equal(closed, true, "input iterator must be closed");
      assert.equal(output, expected);
      assert.equal(writes, pendingWrite);
      assert.deepEqual(await files(fs), {});
    } finally {
      rejectSink(new Error("late sink failure"));
      await rejected;
      await setImmediate();
      await fs.destroy();
    }
  });

  test(`split preserves immediate ${name} failures`, async () => {
    let writes = 0;
    const result = await run(args, "a\nb\n", { limits: { maxChunkBytes: 1 } }, {
      stdout: { async write() {
        if (++writes === pendingWrite) throw new Error("sink failed");
      } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(writes, pendingWrite);
    assert.deepEqual(await files(result.fs), {});
  });
}

test("selected chunks and verbose messages retain output byte limits", async () => {
  for (const [args, maximum, expected] of [
    [["-n", "1/2"], 1, "a"],
    [["-l", "1", "--verbose"], 17, ""],
  ] as const) {
    const result = await run(args, "a\nb\n", { limits: { maxChunkBytes: 1, maxOutputBytes: maximum } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit exceeded/u);
    assert.equal(result.stdout, expected);
    assert.deepEqual(await files(result.fs), {});
  }
});
