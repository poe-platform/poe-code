import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFindCommand } from "../../src/commands/find/index.js";

for (const deny of [false, true]) {
  test(`bundled find ${deny ? "rejects" : "releases"} glob token reservations`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const reason = new Error("glob memory denied");
    let attempts = 0, live = 0, stdout = "";
    const execute = async () => createFindCommand().execute({
      command: "find", args: ["/", "-maxdepth", "0", "-name", "*"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        if (++attempts === 2 && deny) throw reason;
        live += bytes;
        return () => { live -= bytes; };
      } },
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    if (deny) await assert.rejects(execute, error => error === reason);
    else assert.equal((await execute()).exitCode, 0);
    assert.equal(stdout, deny ? "" : "/\n");
    assert.ok(attempts >= (deny ? 2 : 3), "expression and glob tokens use the owning budget");
    assert.equal(live, 0);
  });
}
