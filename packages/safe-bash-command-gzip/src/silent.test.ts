import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { helloMember, run } from "./test-helpers.js";

test("gzip --silent suppresses the already-suffixed warning and retains the file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.gz", helloMember);
  const original = await readFuseFile(fs, "/input.gz");
  const warning = await run("gzip", ["input.gz"], undefined, { fs });
  assert.notEqual(warning.stderr, "");
  for (const flags of [["--quiet"], ["--silent"], ["--silent", "--silent"]]) {
    const result = await run("gzip", [...flags, "input.gz"], undefined, { fs });
    assert.equal(result.exitCode, warning.exitCode);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.gz"), original);
    await assert.rejects(statFusePath(fs, "/input.gz.gz"), { code: "ENOENT" });
  }
});

for (const command of ["gzip", "gunzip", "zcat"]) {
  test(`${command} treats --silent after -- as an operand`, async () => {
    const result = await run(command, ["--", "--silent"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("--silent"));
    assert.ok(!result.stderr.includes("unrecognized option"));
  });
}
