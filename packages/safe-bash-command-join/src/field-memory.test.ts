import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { Budget } from "safe-bash-table-text-engine/table-text/internal";
import { createJoinCommand, type JoinLimits } from "./index.js";

for (const failure of ["none", "fields", "memory", "output", "sink", "source", "abort", "group records", "group bytes", "order"] as const) {
  test(`join balances field metadata with duplicate groups and lookahead: ${failure}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/right", new TextEncoder().encode("a R\nb S\n"));
    const controller = new AbortController();
    const reason = new Error(failure);
    let live = 0, peak = 0, rows = 0, peakRows = 0, requests = 0, releases = 0;
    let stdout = "", stderr = "";
    const limits: Partial<JoinLimits> = failure === "fields" ? { maxFields: 1 }
      : failure === "output" ? { maxOutputBytes: 1 }
      : failure === "group records" ? { maxGroupRecords: 2 }
      : failure === "group bytes" ? { maxGroupBytes: 8 } : {};
    const output = Budget.prototype.output;
    let products = 0;
    t.mock.method(Budget.prototype, "output", function (this: Budget, parts: readonly Uint8Array[]) {
      if (products++ === 0 && failure === "none") {
        assert.equal(rows, 5, "two left duplicates, one right match and both lookahead rows remain admitted");
        assert.ok(live >= 16384 + 5 * 896, "every retained field array and view has a live reservation");
      }
      return output.call(this, parts);
    });
    const execute = async () => createJoinCommand({ limits }).execute({
      command: "join", args: ["--check-order", "-", "/right"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: failure === "source" || failure === "abort" ? { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("a L\na M\n");
        assert.ok(rows >= 3, "failure occurs with retained group metadata");
        if (failure === "abort") controller.abort(reason);
        throw reason;
      } } : toByteSource(failure === "order" ? "b L\na M\n" : "a L\na M\nb N\n"),
      stdout: { async write(bytes) {
        if (failure === "sink") throw reason;
        stdout += new TextDecoder().decode(bytes);
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: controller.signal,
      memoryBudget: { reserve(size) {
        if (failure === "memory" && rows === 3) throw reason;
        assert.ok(live + size <= 22000, `retained ${live} before requesting ${size}`);
        live += size; peak = Math.max(peak, live); requests++;
        if (size === 512) { rows++; peakRows = Math.max(peakRows, rows); }
        let released = false;
        return () => {
          assert.equal(released, false, "each reservation is released once");
          released = true; releases++; live -= size;
          if (size === 512) rows--;
        };
      } },
    });
    if (failure === "abort") await assert.rejects(execute, error => error === reason);
    else {
      const result = await execute();
      assert.equal(result.exitCode, failure === "none" ? 0 : 1, stderr);
      if (failure === "none") {
        assert.equal(stdout, "a L R\na M R\nb N S\n");
        assert.equal(stderr, "");
        assert.equal(peakRows, 5);
      } else {
        assert.notEqual(stderr, "");
        if (failure !== "sink" && failure !== "order") assert.equal(stdout, "");
      }
    }
    assert.ok(peak > 16384);
    assert.ok(peakRows > 0);
    assert.equal(rows, 0);
    assert.equal(live, 0);
    assert.equal(releases, requests);
  });
}
