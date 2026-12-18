import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStatCommand } from "./command.js";

test("stat enforces argument count before filesystem access and accepts the boundary", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const lookup = t.mock.method(fs, "lookup");
  for (const maxArguments of [2, 3]) {
    const values = createCommandArguments(["-c", "%n", "/"]);
    let stdout = "", stderr = "";
    const result = await createStatCommand({ limits: { maxArguments } }).execute({
      command: "stat", args: values.args, argumentValues: values, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (maxArguments === 2) {
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, "");
      assert.match(stderr, /metadata argument limit exceeded/);
      assert.equal(lookup.mock.callCount(), 0);
    } else {
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "/\n", stderr: "" });
    }
  }
});
