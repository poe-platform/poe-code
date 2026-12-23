import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { FsError, toByteSource } from "safe-bash-contracts";
import { command, encode, Inputs, settings } from "./table-text/internal.js";

for (const flush of ["handler", "cleanup", "catch"] as const) {
  for (const denial of ["persistent", "once"] as const) {
    test(`${flush} retires output after ${denial} allocation denial`, async () => {
      let live = 0, denied = 0, stdout = "", stderr = "";
      const result = await command("comm", settings({}), async (context, budget) => {
        const inputs = new Inputs(context, budget, 10);
        try {
          await budget.output([encode("a")]);
          await budget.output([encode("bc")]);
          if (flush === "handler") await budget.flushOutput();
          if (flush === "catch") throw new FsError("EINVAL");
          return { exitCode: 0 };
        } finally {
          if (flush !== "catch") await inputs.close();
        }
      }).execute({
        command: "comm", args: [], cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
        memoryBudget: { reserve(size) {
          if (live + size > 16385 && (denial === "persistent" || denied === 0)) {
            denied++;
            throw new FsError("ENOMEM");
          }
          live += size;
          let released = false;
          return () => { assert.equal(released, false); released = true; live -= size; };
        } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(denied, 1);
      assert.equal(stdout, "a");
      assert.equal(stderr, "comm: ENOMEM: not enough memory\n");
      assert.equal(live, 0);
    });
  }
}

for (const failure of ["abort", "execution"] as const) {
  test(`error-handler flush preserves ${failure} propagation`, async () => {
    const reason = new Error(failure);
    const controller = new AbortController();
    let flushing = false, live = 0, stdout = "", stderr = "";
    const result = command("comm", settings({}), async (_context, budget) => {
      await budget.output([encode("a")]);
      await budget.output([encode("bc")]);
      flushing = true;
      if (failure === "abort") controller.abort(reason);
      throw new FsError("EINVAL");
    }).execute({
      command: "comm", args: [], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: controller.signal,
      checkBudget() { if (flushing) throw reason; },
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
    });
    await assert.rejects(async () => result, error => error === reason);
    assert.equal(stdout, "a");
    assert.equal(stderr, "");
    assert.equal(live, 0);
  });
}
