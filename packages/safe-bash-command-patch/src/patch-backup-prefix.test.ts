import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, replacement, run } from "./helpers.test.js";

// Recorded with GNU patch 2.7.6: prefixes suppress both .orig and the
// SIMPLE_BACKUP_SUFFIX default, but retain an explicitly supplied -z suffix.
for (const prefix of ["-B", "-Y"]) {
  for (const { args, env, name } of [
    { args: [], env: {}, name: "saved-target" },
    { args: [], env: { SIMPLE_BACKUP_SUFFIX: ".env" }, name: "saved-target" },
    { args: ["-z", ".bak"], env: { SIMPLE_BACKUP_SUFFIX: ".env" }, name: "saved-target.bak" },
  ]) {
    test(`backup prefix ${prefix} ${JSON.stringify({ args, env })}`, async () => {
      const result = await run("patch", ["-b", prefix, "saved-", ...args], {
        env, input: replacement, files: { target: "old\n" },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "patching file target\n");
      assert.equal(result.stderr, "");
      assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), [name, "target"]);
      assert.equal(await contents(result.fs, "target"), "new\n");
      assert.equal(await contents(result.fs, name), "old\n");
    });
  }
}
