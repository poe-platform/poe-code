import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

for (const [flags, status, creates] of [
  [["-h"], 1, false],
  [["--no-dereference"], 1, false],
  [["-hc"], 0, false],
  [["--no-dereference", "--no-create"], 0, false],
  [[], 0, true],
] satisfies [string[], number, boolean][]) {
  test(`touch ${flags.join(" ")} handles missing operands and continues`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await writeFuseFile(fs, "/existing", new TextEncoder().encode("preserved"));
    const values = createCommandArguments([...flags, "-d", "@42.123456789", "/new", "/existing", "/after"]);
    let stdout = "", stderr = "";
    const result = await createTouchCommand().execute({
      command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, status, stderr);
    assert.equal(stdout, "");
    if (status === 1) {
      assert.ok(stderr.includes("ENOENT"), stderr);
      assert.ok(stderr.includes("/new"), stderr);
      assert.ok(stderr.includes("/after"), stderr);
    } else assert.equal(stderr, "");
    for (const path of ["/new", "/after"]) {
      if (creates) assert.equal((await statFusePath(fs, path)).size, 0n);
      else await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
    }
    const existing = await statFusePath(fs, "/existing");
    assert.equal(existing.atimeNs, 42123456789n);
    assert.equal(existing.mtimeNs, 42123456789n);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/existing")), "preserved");
  });
}

test("touch -h without an explicit timestamp never attempts creation", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  fs.create = async () => assert.fail("touch -h must not create files");
  const values = createCommandArguments(["-h", "/new"]);
  let stderr = "";
  const result = await createTouchCommand().execute({
    command: "touch", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("ENOENT"), stderr);
  await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
});
