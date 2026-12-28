import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { contents, replacement, run } from "./helpers.test.js";

// Recorded GNU patch 2.7.6/2.8.1 expectations. Backup behavior is a separate concern.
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
      assert.deepEqual(names.filter(name => name.endsWith(".rej")), destination === undefined ? [] : [destination]);
      if (backup.includes("--no-backup-if-mismatch")) {
        assert.deepEqual(names, ["target", "result", ...(destination === undefined ? [] : [destination])].sort());
      }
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

test("successful alternate output creates no reject", async () => {
  const result = await run("patch", ["-t", "-o", "result"], { files: { target: "old\n" }, input: replacement });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "patching file result (read from target)\n");
  assert.equal(await contents(result.fs, "target"), "old\n");
  assert.equal(await contents(result.fs, "result"), "new\n");
  assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["result", "target"]);
});
