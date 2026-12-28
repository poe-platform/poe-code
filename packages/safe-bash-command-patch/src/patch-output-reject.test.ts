import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { contents, replacement, run } from "./helpers.test.js";

// Recorded GNU patch 2.7.6/2.8.1 expectations.
for (const backup of [[], ["--no-backup-if-mismatch"], ["-b"], ["-b", "-Vnumbered"]]) {
  for (const reject of [undefined, "custom.rej", "-"]) {
    test(`alternate output rejects: ${[...backup, reject].join(" ")}`, async () => {
      const destination = reject === "-" ? undefined : reject ?? "result.rej";
      const result = await run("patch", ["-t", "-o", "result", ...backup, ...(reject === undefined ? [] : ["-r", reject])], {
        files: { target: "different\n" }, input: replacement,
      });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "patching file result (read from target)\nHunk #1 FAILED at 1.\n"
        + `1 out of 1 hunk FAILED${destination === undefined ? "" : ` -- saving rejects to file ${destination}`}\n`);
      assert.equal(await contents(result.fs, "target"), "different\n");
      assert.equal(await contents(result.fs, "result"), "different\n");
      const names = (await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort();
      assert.deepEqual(names, ["target", "result", ...(destination === undefined ? [] : [destination])].sort());
      if (destination !== undefined) assert.equal(await contents(result.fs, destination), replacement);
    });
  }
}

test("in-place failure keeps the target reject name", async () => {
  const result = await run("patch", ["-t", "--no-backup-if-mismatch"], {
    files: { target: "different\n" }, input: replacement,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "patching file target\nHunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file target.rej\n");
  assert.equal(await contents(result.fs, "target.rej"), replacement);
  assert.equal(await contents(result.fs, "target"), "different\n");
  assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["target", "target.rej"]);
});

for (const backup of [[], ["--no-backup-if-mismatch"], ["-b"], ["-b", "-Vnumbered"]]) {
  test(`successful alternate output creates no backup or reject: ${backup.join(" ")}`, async () => {
    const result = await run("patch", ["-t", "-o", "result", ...backup], { files: { target: "old\n" }, input: replacement });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "patching file result (read from target)\n");
    assert.equal(await contents(result.fs, "target"), "old\n");
    assert.equal(await contents(result.fs, "result"), "new\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["result", "target"]);
  });
}

for (const failed of [false, true]) {
  for (const { args, suffix } of [
    { args: [], suffix: failed ? ".orig" : undefined },
    { args: ["--no-backup-if-mismatch"], suffix: undefined },
    { args: ["-b"], suffix: ".orig" },
    { args: ["-b", "-Vnumbered"], suffix: ".~1~" },
  ]) {
    test(`in-place backup policy: ${failed ? "failure" : "success"} ${args.join(" ")}`, async () => {
      const original = failed ? "different\n" : "old\n";
      const result = await run("patch", ["-t", "-r", "custom.rej", ...args], {
        files: { target: original }, input: replacement,
      });
      assert.equal(result.exitCode, failed ? 1 : 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "patching file target\n" + (failed
        ? "Hunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file custom.rej\n" : ""));
      assert.equal(await contents(result.fs, "target"), failed ? original : "new\n");
      const names = (await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort();
      assert.deepEqual(names, ["target", ...(failed ? ["custom.rej"] : []), ...(suffix === undefined ? [] : [`target${suffix}`])].sort());
      if (suffix !== undefined) assert.equal(await contents(result.fs, `target${suffix}`), original);
      if (failed) assert.equal(await contents(result.fs, "custom.rej"), replacement);
    });
  }
}
