import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { contents, run } from "./helpers.test.js";
import { evalSyncPatch } from "./sync.js";

// Git extended headers: https://git-scm.com/docs/diff-format
test("Git new-file mode preserves executable permissions", async () => {
  const input = "diff --git a/run b/run\nnew file mode 100755\n--- /dev/null\n+++ b/run\n@@ -0,0 +1 @@\n+echo hello\n";
  const result = await run("patch", ["-p1"], { input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "patching file run\n");
  assert.equal(await contents(result.fs, "run"), "echo hello\n");
  assert.equal((await statFusePath(result.fs, "/work/run")).mode! & 0o777, 0o755);
});

test("Git mode-only changes apply and reverse", async () => {
  const input = "diff --git a/target b/target\nold mode 100644\nnew mode 100755\n";
  const result = await run("patch", ["-p1"], { files: { target: "unchanged\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), "unchanged\n");
  assert.equal((await statFusePath(result.fs, "/work/target")).mode! & 0o777, 0o755);
  const reverse = await run("patch", ["-Rp1"], { fs: result.fs, input });
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal((await statFusePath(result.fs, "/work/target")).mode! & 0o777, 0o644);
});

for (const operation of ["rename", "copy"]) test(`Git ${operation} with similarity metadata`, async () => {
  const input = `diff --git a/source b/destination\nsimilarity index 100%\n${operation} from source\n${operation} to destination\n`;
  const result = await run("patch", ["-p1"], { files: { source: "unchanged\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "destination"), "unchanged\n");
  if (operation === "rename") await assert.rejects(statFusePath(result.fs, "/work/source"));
  else assert.equal(await contents(result.fs, "source"), "unchanged\n");
  const reverse = await run("patch", ["-Rp1"], { fs: result.fs, input });
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal(await contents(result.fs, "source"), "unchanged\n");
  await assert.rejects(statFusePath(result.fs, "/work/destination"));
});

for (const atomic of [false, true]) for (const operation of ["rename", "copy"]) test(`Git edited ${operation}, atomic=${atomic}`, async () => {
  const input = `diff --git a/source b/destination\nold mode 100644\nnew mode 100755\nsimilarity index 50%\n${operation} from source\n${operation} to destination\n--- a/source\n+++ b/destination\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n`;
  const args = atomic ? ["--atomic", "-p1"] : ["-p1"];
  const result = await run("patch", args, { files: { source: "same\nold\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "patching file source\n");
  assert.equal(await contents(result.fs, "destination"), "same\nnew\n");
  assert.equal((await statFusePath(result.fs, "/work/destination")).mode! & 0o777, 0o755);
  const reverse = await run("patch", [...args, "-R"], { fs: result.fs, input });
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  assert.equal(await contents(result.fs, "source"), "same\nold\n");
  await assert.rejects(statFusePath(result.fs, "/work/destination"));
});

test("Git metadata sections compose with ordinary hunks in atomic mode", async () => {
  const input = "diff --git a/source b/source\nnew file mode 100755\n--- /dev/null\n+++ b/source\n@@ -0,0 +1 @@\n+old\n"
    + "diff --git a/source b/destination\nsimilarity index 100%\nrename from source\nrename to destination\n"
    + "diff --git a/destination b/destination\n--- a/destination\n+++ b/destination\n@@ -1 +1 @@\n-old\n+new\n";
  const result = await run("patch", ["--atomic", "-p1"], { input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "destination"), "new\n");
  assert.equal((await statFusePath(result.fs, "/work/destination")).mode! & 0o777, 0o755);
  await assert.rejects(statFusePath(result.fs, "/work/source"));
});

for (const name of ["file name", 'quote"name', "café"]) test(`Git quoted mode-only filename ${name}`, async () => {
  const input = `diff --git ${JSON.stringify(`a/${name}`)} ${JSON.stringify(`b/${name}`)}\nold mode 100644\nnew mode 100755\n`;
  const result = await run("patch", ["-p1"], { files: { [name]: "text\n" }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(result.fs, `/work/${name}`)).mode! & 0o777, 0o755);
});

test("Git empty executable creation and deletion reverse", async () => {
  const input = "diff --git a/empty b/empty\nnew file mode 100755\nindex 0000000..e69de29\n";
  const result = await run("patch", ["-p1"], { input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "empty"), "");
  assert.equal((await statFusePath(result.fs, "/work/empty")).mode! & 0o777, 0o755);
  const reverse = await run("patch", ["-Rp1"], { fs: result.fs, input });
  assert.equal(reverse.exitCode, 0, reverse.stderr);
  await assert.rejects(statFusePath(result.fs, "/work/empty"));
});

for (const metadata of ["rename from ../source\nrename to destination", "old mode 120000\nnew mode 100755", "old mode 100644", "similarity index 101%\nrename from source\nrename to destination"]) test(`Git malformed metadata is rejected: ${metadata}`, async () => {
  const result = await run("patch", ["-p1"], { files: { source: "old\n" }, input: `diff --git a/source b/destination\n${metadata}\n` });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(await contents(result.fs, "source"), "old\n");
  await assert.rejects(statFusePath(result.fs, "/work/destination"));
});

test("Git rename does not overwrite an existing destination", async () => {
  const result = await run("patch", ["-p1"], { files: { source: "old\n", destination: "retained\n" }, input: "diff --git a/source b/destination\nsimilarity index 100%\nrename from source\nrename to destination\n" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(await contents(result.fs, "source"), "old\n");
  assert.equal(await contents(result.fs, "destination"), "retained\n");
});

test("sync evaluator defers Git metadata instead of discarding its side effects", () => {
  let wrote = false;
  const input = "diff --git a/run b/run\nnew file mode 100755\n--- /dev/null\n+++ b/run\n@@ -0,0 +1 @@\n+echo hello\n";
  assert.equal(evalSyncPatch(Buffer.from(input), ["-p1"], () => undefined, () => { wrote = true; return true; }), undefined);
  assert.equal(wrote, false);
});
