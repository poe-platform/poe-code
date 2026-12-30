import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, run } from "./helpers.test.js";

// Recorded GNU patch 2.7.6/2.8.1 insertion bytes. Default mismatch backups
// follow 2.8.1; 2.7.6 omits them for insertions displaced to EOF.
for (const [original, coordinate, expected, displaced] of [
  ["one\n", 2, "one\nADDED\n", true],
  ["", 5, "ADDED\n", true],
  ["tail", 5, "tail\nADDED\n", true],
  ["one\ntwo\nthree\n", 5, "one\ntwo\nthree\nADDED\n", true],
  ["one\ntwo\nthree\n", 0, "ADDED\none\ntwo\nthree\n", false],
  ["one\ntwo\nthree\n", 2, "one\ntwo\nADDED\nthree\n", false],
  ["one\n", 1, "one\nADDED\n", false],
  ["tail", 1, "tail\nADDED\n", false],
  ["", 0, "ADDED\n", false],
] as const) {
  for (const format of ["normal", "unified"]) {
    for (const mode of ["-f", "-t"]) {
      test(`${format} insertion at ${coordinate} into ${JSON.stringify(original)} ${mode}`, async () => {
        const input = format === "normal" ? `${coordinate}a${coordinate + 1}\n> ADDED\n`
          : `--- target\n+++ target\n@@ -${coordinate},0 +${coordinate + 1} @@\n+ADDED\n`;
        const result = await run("patch", ["--silent", mode, "target"], { files: { target: original }, input });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
        assert.equal(await contents(result.fs, "target"), expected);
        assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(),
          displaced ? ["target", "target.orig"] : ["target"]);
        if (displaced) assert.equal(await contents(result.fs, "target.orig"), original);
      });
    }
  }
}

for (const backup of ["--no-backup-if-mismatch", "--backup-if-mismatch", "-b"]) {
  test(`EOF insertion respects ${backup}`, async () => {
    const result = await run("patch", ["-f", backup, "target"], {
      files: { target: "one\n" }, input: "2a3\n> ADDED\n",
    });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "patching file target\nHunk #1 succeeded at 2 (offset -1 lines).\n");
    assert.equal(await contents(result.fs, "target"), "one\nADDED\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      backup === "--no-backup-if-mismatch" ? ["target"] : ["target", "target.orig"]);
    if (backup !== "--no-backup-if-mismatch") assert.equal(await contents(result.fs, "target.orig"), "one\n");
  });
}
