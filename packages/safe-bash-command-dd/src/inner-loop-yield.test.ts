import assert from "node:assert/strict";
import { test } from "node:test";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { run } from "./helpers.js";

for (const path of ["fullblock read", "fullblock skip", "partial write"] as const) {
  for (const stop of ["checkpoint", "host turn", "complete"] as const) {
    test(`${path} cooperates during a record (${stop})`, async t => {
      const controller = new AbortController();
      const reason = new Error("stop inside record");
      const cleanups: (() => void | Promise<void>)[] = [];
      const closed = { input: 0, output: 0 };
      const source = Uint8Array.from({ length: path === "fullblock skip" ? 64 : 32 }, (_, i) => i);
      const accepted: number[] = [];
      let reads = 0, writes = 0, offset = 0, charged = 0, checkpoints = 0;
      let scheduled: ReturnType<typeof setImmediate> | undefined;
      t.after(() => { if (scheduled) clearImmediate(scheduled); });
      const execution = run([
        "of=/output", "bs=32", "count=1", "status=noxfer", "conv=noerror",
        ...(path === "partial write" ? [] : ["iflag=fullblock"]),
        ...(path === "fullblock skip" ? ["skip=1"] : []),
      ], undefined, {
        signal: controller.signal,
        registerCleanup(cleanup) { cleanups.push(cleanup); },
      }, {
        maxBlockBytes: 32, maxReadOperations: 64, maxTransferBytes: 64,
        async openFile(context, request) {
          if (request.direction === "input") return {
            type: "fifo",
            async read(size) {
              reads++;
              if (stop === "host turn" && path !== "partial write" && reads === 1) {
                scheduled = setImmediate(() => controller.abort(reason));
              }
              const chunk = source.subarray(offset, offset + (path === "partial write" ? size : 1));
              offset += chunk.length;
              return chunk;
            },
            async close() { closed.input++; },
          };
          registerYieldCheckpoint(context.signal, () => {
            checkpoints++;
            if (stop === "checkpoint") controller.abort(reason);
          });
          bindFileOutputBudget(context, sink => sink, async (_chunk, write) => {
            const count = await write();
            charged += count;
            return count;
          });
          return {
            async write(chunk) {
              writes++;
              if (stop === "host turn" && path === "partial write" && writes === 1) {
                scheduled = setImmediate(() => controller.abort(reason));
              }
              const count = path === "partial write" ? 1 : chunk.length;
              accepted.push(...chunk.subarray(0, count));
              return count;
            },
            async close() { closed.output++; },
          };
        },
      });
      if (stop === "complete") {
        const result = await execution;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "1+0 records in\n1+0 records out\n");
        assert.deepEqual(accepted, [...source.subarray(path === "fullblock skip" ? 32 : 0)]);
        assert.equal(reads, path === "partial write" ? 1 : source.length);
        assert.equal(writes, path === "partial write" ? 32 : 1);
      } else {
        await assert.rejects(execution, error => error === reason);
        assert.equal(reads, 1);
        assert.equal(writes, path === "partial write" ? 1 : 0);
        assert.deepEqual(accepted, path === "partial write" ? [0] : []);
      }
      assert.ok(checkpoints > 0);
      assert.equal(charged, accepted.length);
      assert.deepEqual(closed, { input: 1, output: 1 });
      for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
      assert.deepEqual(closed, { input: 1, output: 1 });
    });
  }
}
