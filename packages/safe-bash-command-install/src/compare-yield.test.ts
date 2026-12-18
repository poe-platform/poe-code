import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { run } from "./test-helpers.js";

for (const chunkSize of [1, 65536]) {
  for (const cancellation of ["none", "checkpoint", "host"] as const) {
    test(`compare yields with ${chunkSize}-byte chunks and ${cancellation} cancellation`, async t => {
      const fs = createMemoryFuseFileSystem();
      const contents = new Uint8Array(chunkSize === 1 ? 2048 : 3 * 65536).fill(42);
      await writeFuseFile(fs, "/source", contents, { mode: 0o755 });
      await writeFuseFile(fs, "/target", contents, { mode: 0o755 });
      const before = await statFusePath(fs, "/target");
      const controller = new AbortController(), reason = new Error("stop comparison");
      const open = t.mock.method(fs, "open"), release = t.mock.method(fs, "release");
      const mutate = t.mock.fn(() => { throw new Error("comparison must not mutate files"); });
      let reads = 0, lastCheckpointReads = 0, checkpoints = 0, hostTurns = 0;
      const host = { ...fs,
        async getattr(...args: Parameters<typeof fs.getattr>) {
          return { ...await fs.getattr(...args), preferredIoBlockSize: chunkSize === 1 ? 65536n : 8388608n };
        },
        async read(_ino: Parameters<typeof fs.read>[0], _handle: Parameters<typeof fs.read>[1], offset: bigint, size: number) {
          assert.equal(controller.signal.aborted, false, "no reads after cancellation");
          assert.ok(size <= 65536, "comparison must bound reads even with a large backend block hint");
          reads++;
          return contents.subarray(Number(offset), Number(offset) + Math.min(size, chunkSize));
        },
        create: mutate, write: mutate, unlink: mutate, rename: mutate, setattr: mutate,
      };
      delete host.openReadRange;
      delete host.openSnapshot;
      registerYieldCheckpoint(controller.signal, () => {
        assert.ok(reads > lastCheckpointReads);
        assert.ok(reads - lastCheckpointReads <= (chunkSize === 1 ? 2048 : 2), "comparison exceeded its work quantum");
        lastCheckpointReads = reads;
        checkpoints++;
        if (cancellation === "checkpoint") controller.abort(reason);
      });
      t.mock.method(performance, "now", () => 0);
      t.mock.method(Date, "now", () => 0);
      let turn = setImmediate(function observe() {
        hostTurns++;
        if (cancellation === "host") controller.abort(reason);
        else turn = setImmediate(observe);
      });
      t.after(() => clearImmediate(turn));

      const result = run(["-Cbv", "source", "target"], host, {}, { signal: controller.signal });
      if (cancellation === "none") {
        assert.deepEqual(await result, { exitCode: 0, stdout: "", stderr: "" });
        assert.ok(checkpoints >= 2);
        assert.ok(hostTurns >= 2, "comparison must give the host real turns");
      } else {
        await assert.rejects(result, error => error === reason);
        assert.equal(checkpoints, 1);
        assert.equal(reads, lastCheckpointReads, "no payload reads after the abort checkpoint");
      }
      assert.equal(open.mock.callCount(), 2);
      assert.equal(release.mock.callCount(), 2);
      for (const call of open.mock.calls) {
        const handle = await call.result;
        assert.equal(release.mock.calls.filter(closed => closed.arguments[1] === handle).length, 1);
      }
      assert.equal(mutate.mock.callCount(), 0);
      assert.deepEqual(await statFusePath(fs, "/target"), before);
    });
  }
}
