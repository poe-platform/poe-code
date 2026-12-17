import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

for (const runtime of ["node", "bun"]) {
  for (const scenario of ["limit", "limit-and-read", "read", "abort"]) {
    test(`tac regex observes pending reads on ${scenario} failure in ${runtime}`, () => {
      // A separate process leaves the runtime's unhandled-rejection policy intact.
      const result = spawnSync(runtime, [
        ...(runtime === "node" ? ["--import", "tsx", "--input-type=module"] : []),
        "--eval", String.raw`
          import assert from "node:assert/strict";
          import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
          import { PagedStorage } from "@poe-code/safe-fs/storage";
          import { createCommandArguments } from "safe-bash-contracts";
          import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
          import { createTacCommand } from "./src/index.ts";

          const scenario = ${JSON.stringify(scenario)};
          const fs = createMemoryFuseFileSystem();
          const controller = new AbortController();
          const reason = new Error("abort during regex read");
          let reads = 0, yieldedWithRead = false, closed = 0, retained = 0;
          let stdout = "", stderr = "";
          const read = PagedStorage.prototype.read;
          const close = PagedStorage.prototype.close;
          PagedStorage.prototype.read = function (...args) {
            reads++;
            if (scenario === "limit") return read.apply(this, args);
            if (scenario === "abort") queueMicrotask(() => controller.abort(reason));
            return Promise.reject(new Error("read failure"));
          };
          PagedStorage.prototype.close = async function () {
            closed++;
            return close.call(this);
          };
          registerYieldCheckpoint(controller.signal, () => {
            if (reads) yieldedWithRead = true;
          });
          // 8173 bytes plus 18 input steps puts the first read on yielding step 8192.
          const input = Buffer.from("a".repeat(scenario === "abort" ? 8171 : 8190) + "\nc");
          const args = createCommandArguments(["-r", "-s", "\n"]);
          const running = createTacCommand({ limits: {
            maxSteps: scenario.startsWith("limit") ? 8210 : Infinity,
          } }).execute({
            command: "tac", args: args.args, argumentValues: args, cwd: "/",
            fs, env: { LC_ALL: "C.UTF-8" }, signal: controller.signal,
            stdin: (async function* () {
              for (let offset = 0; offset < input.length; offset += 509) yield input.subarray(offset, offset + 509);
            })(),
            memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
            stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
            stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
          });
          if (scenario === "abort") {
            await assert.rejects(Promise.resolve(running), error => error === reason);
            assert.equal(yieldedWithRead, true);
            assert.equal(stderr, "");
          } else {
            assert.deepEqual(await running, { exitCode: 1 });
            assert.equal(stderr, scenario === "read"
              ? "tac: internal error\n"
              : "tac: EFBIG: stream-inspection step limit exceeded\n");
          }
          assert.equal(reads, 1);
          assert.equal(closed, 1);
          assert.equal(retained, 0);
          assert.equal(stdout, "");
          await fs.destroy();
          // Let abandoned promises reach the host's unhandled-rejection check.
          await new Promise(resolve => setImmediate(resolve));
        `,
      ], { cwd: new URL("..", import.meta.url), encoding: "utf8", timeout: 10000 });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.signal, null);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
    });
  }
}
