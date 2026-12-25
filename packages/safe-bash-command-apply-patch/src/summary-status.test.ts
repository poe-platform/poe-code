import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createApplyPatchCommands } from "./index.js";
import { fixture, run } from "./helpers.test-support.js";

// Recorded contract: Codex apply_patch c780fc5aa5358f44523dd1bad76a834718f46066,
// apply_hunks_to_files / print_summary and the standalone exit status.
test("summary groups additions, modifications and deletions, preserving order within each group", async t => {
  const fs = await fixture({ "delete-z": "gone\n", "delete-a": "gone\n", "update-z": "old\n", "update-a": "old\n" });
  t.after(() => fs.destroy());
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: `*** Begin Patch
*** Delete File: delete-z
*** Update File: update-z
@@
-old
+new
*** Add File: add-z
+created
*** Delete File: delete-a
*** Add File: add-a
+created
*** Update File: update-a
@@
-old
+new
*** End Patch
` });
  assert.deepEqual(result, { exitCode: 0, stdout: "Success. Updated the following files:\nA add-z\nA add-a\nM update-z\nM update-a\nD delete-z\nD delete-a\n", stderr: "" });
  for (const name of ["add-z", "add-a", "update-z", "update-a"]) {
    assert.equal(Buffer.from(await readFuseFile(fs, `/work/${name}`)).toString(), name.startsWith("add") ? "created\n" : "new\n");
  }
  for (const name of ["delete-z", "delete-a"]) await assert.rejects(readFuseFile(fs, `/work/${name}`), { code: "ENOENT" });
});

for (const input of [
  "not a patch",
  "*** Begin Patch\n*** Unknown File: file\n*** End Patch",
  "*** Begin Patch\n*** Add File: added\n+new\n*** Add File: file\ninvalid\n*** End Patch",
  "*** Begin Patch\n*** Update File: file\n@@\n*** End Patch",
]) test(`invalid syntax returns status 1 without mutations: ${JSON.stringify(input)}`, async t => {
  const fs = await fixture({ file: "old\n" });
  t.after(() => fs.destroy());
  const result = await run("apply_patch", [], { fs, commands: createApplyPatchCommands(), stdin: input });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("apply_patch: "), result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "old\n");
  assert.equal((await readFuseDirectory(fs, "/work")).length, 1);
});

for (const available of [true, false]) test(`move summary accounts for destination path bytes before mutation: ${available}`, async t => {
  const fs = await fixture({ x: "old\n" });
  t.after(() => fs.destroy());
  const stdout = "Success. Updated the following files:\nM ./é-destination\n";
  const result = await run("apply_patch", [], { fs,
    commands: createApplyPatchCommands({ limits: { maxOutputBytes: Buffer.byteLength(stdout) - (available ? 0 : 1) } }),
    stdin: "*** Begin Patch\n*** Update File: x\n*** Move to: ./é-destination\n@@\n-old\n+new\n*** End Patch\n" });
  assert.equal(result.exitCode, available ? 0 : 1, result.stderr);
  assert.equal(result.stdout, available ? stdout : "");
  assert.equal(Buffer.from(await readFuseFile(fs, available ? "/work/é-destination" : "/work/x")).toString(), available ? "new\n" : "old\n");
  await assert.rejects(readFuseFile(fs, available ? "/work/x" : "/work/é-destination"), { code: "ENOENT" });
  if (available) assert.equal(result.stderr, "");
  else assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
});

for (const [args, exitCode] of [[[], 2], [[""], 1], [["one", "two"], 2]] as const) {
  test(`standalone usage status is distinct from invalid syntax: ${JSON.stringify(args)}`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run("apply_patch", args, { fs, commands: createApplyPatchCommands(), stdin: "" });
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("apply_patch: "), result.stderr);
    assert.equal((await readFuseDirectory(fs, "/work")).length, 0);
  });
}
