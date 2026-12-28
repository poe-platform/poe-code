import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, run, storageBudget } from "./helpers.test.js";

const patches = {
  unified: "--- target\n+++ target\n@@ -1,5 +1,5 @@\n a\n b\n-c\n+CHANGED\n d\n e\n",
  context: "*** target\n--- target\n***************\n*** 1,5 ****\n  a\n  b\n! c\n  d\n  e\n--- 1,5 ----\n  a\n  b\n! CHANGED\n  d\n  e\n",
};

// Recorded GNU patch 2.7.6 and 2.8.1 results, including backup and status output.
for (const [format, input] of Object.entries(patches)) {
  for (const style of ["merge", "diff3"]) {
    for (const backup of [[], ["--no-backup-if-mismatch"], ["-b"]]) {
      test(`${format} ${style}: already applied ${backup.join(" ")}`, async t => {
        storageBudget(t, 2);
        const original = "a\nb\nCHANGED\nd\ne\nf\ng\n";
        const result = await run("patch", ["-t", `--merge=${style}`, ...backup], { input, files: { target: original } });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "patching file target\nHunk #1 already applied at 3.\n");
        assert.equal(await contents(result.fs, "target"), original);
        const backedUp = !backup.includes("--no-backup-if-mismatch");
        assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), backedUp ? ["target", "target.orig"] : ["target"]);
        if (backedUp) assert.equal(await contents(result.fs, "target.orig"), original);
      });
    }
    for (const local of ["exact", "first-context", "last-context", "conflict"]) {
      test(`${format} ${style}: ${local}`, async t => {
        storageBudget(t, 2);
        const original = `${local === "first-context" ? "A" : "a"}\nb\n${local === "conflict" ? "LOCAL" : "c"}\nd\n${local === "last-context" ? "E" : "e"}\nf\ng\n`;
        const conflict = `<<<<<<<\nLOCAL\n${style === "diff3" ? "|||||||\nc\n" : ""}=======\nCHANGED\n>>>>>>>\n`;
        const result = await run("patch", ["-t", style === "merge" ? "--merge" : "--merge=diff3"], { input, files: { target: original } });
        assert.equal(result.exitCode, local === "conflict" ? 1 : 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "patching file target\n" + (local === "exact" ? "" : local === "conflict"
          ? `Hunk #1 NOT MERGED at 3-${style === "diff3" ? 9 : 7}.\n` : "Hunk #1 merged at 3.\n"));
        assert.equal(await contents(result.fs, "target"), original.replace(local === "conflict" ? "LOCAL\n" : "c\n", local === "conflict" ? conflict : "CHANGED\n"));
        assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), local === "exact" ? ["target"] : ["target", "target.orig"]);
        if (local !== "exact") assert.equal(await contents(result.fs, "target.orig"), original);
      });
    }
  }
}
