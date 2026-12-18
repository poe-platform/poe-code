import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFindCommand } from "../../src/commands/find/index.js";

for (const deny of [false, true]) {
  test(`bundled find admits printf memory before output: denied=${deny}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error("printf memory exhausted");
    let live = 0, peak = 0, stdout = "";
    const result = Promise.resolve(createFindCommand().execute({
      command: "find", args: ["/", "-maxdepth", "0", "-printf", "%p%p%p%p"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        if (deny) throw reason;
        live += bytes;
        assert.ok(live <= 64 * 1024);
        peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } },
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) {
        assert.ok(live > 0, "format and render scratch remain admitted during output");
        stdout += new TextDecoder().decode(bytes);
      } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    }));
    if (deny) await assert.rejects(result, error => error === reason);
    else {
      assert.equal((await result).exitCode, 0);
      assert.ok(peak > 0);
    }
    assert.equal(stdout, deny ? "" : "////");
    assert.equal(live, 0);
  });
}
