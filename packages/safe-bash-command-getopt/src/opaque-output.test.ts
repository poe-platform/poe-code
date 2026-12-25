import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { after, test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type ByteSink } from "safe-bash-contracts";
import { createGetoptCommand } from "./index.js";

const fs = createMemoryFuseFileSystem();
after(() => fs.destroy());

for (const [channel, owned, reason, rejectWrite] of [
  ["stdout", false, new Error("cancel stdout"), false],
  ["stderr", false, null, true],
  ["stdout", false, false, true],
  ["stdout", false, 0, false],
  ["stdout", false, "", false],
  ["stdout", true, new Error("cancel owned stdout"), false],
] as const) {
  test(`${owned ? "owned" : "opaque"} ${channel} cancellation preserves ${String(reason)}`, async () => {
    const caller = new AbortController();
    const consumer = new AbortController();
    let startWrite!: () => void;
    let finishWrite!: () => void;
    let rejectWriteLater!: (error: Error) => void;
    const started = new Promise<void>(resolve => { startWrite = resolve; });
    const writing = new Promise<void>((resolve, reject) => { finishWrite = resolve; rejectWriteLater = reject; });
    const reservations = new Set<number>();
    let retained = 0;
    let next = 0;
    let settled = false;
    let sinkFinished = false;
    let captured: Uint8Array | undefined;
    const write: ByteSink["write"] = async bytes => {
      assert.equal(captured, undefined, "admit only one write");
      captured = bytes;
      startWrite();
      try { await writing; }
      finally { sinkFinished = true; }
    };
    const sink: ByteSink = owned
      ? { async write() { assert.fail("use owned output"); }, ownedOutput: { consumerClosed: consumer.signal, write } }
      : { write };
    const unused: ByteSink = { async write() { assert.fail("unexpected output"); } };
    const execution = createGetoptCommand().execute({
      command: "getopt", cwd: "/", env: {}, fs, stdin: toByteSource(""),
      args: channel === "stdout" ? ["-o", "a:", "--", "-a", "two words"] : ["-o", "", "--", "--bad"],
      stdout: channel === "stdout" ? sink : unused,
      stderr: channel === "stderr" ? sink : unused,
      signal: caller.signal,
      memoryBudget: { reserve(bytes) {
        const id = next++;
        reservations.add(id);
        retained += bytes;
        return () => {
          assert.ok(reservations.delete(id), "release each reservation once");
          retained -= bytes;
        };
      } },
    });
    const rejected = assert.rejects(async () => execution, error => error === reason)
      .then(() => { settled = true; });
    try {
      await started;
      const expected = captured!.slice();
      caller.abort(reason);
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(settled, !owned, "only cooperative output delays cancellation until the sink settles");
      assert.equal(sinkFinished, false, "cancellation does not terminate the caller's write");
      assert.deepEqual(captured, expected, "the admitted bytes remain intact");
      if (owned) assert.ok(retained >= captured!.length);
      else {
        assert.equal(retained, captured!.length, "only the sink-owned copy remains reserved");
        assert.equal(reservations.size, 1);
        assert.deepEqual(getEventListeners(caller.signal, "abort"), []);
      }
    } finally {
      if (rejectWrite) rejectWriteLater(new Error("late sink failure"));
      else finishWrite();
      await rejected;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(sinkFinished, true);
    assert.equal(retained, 0);
    assert.equal(reservations.size, 0);
    assert.deepEqual(getEventListeners(caller.signal, "abort"), []);
    assert.deepEqual(getEventListeners(consumer.signal, "abort"), []);
  });
}
