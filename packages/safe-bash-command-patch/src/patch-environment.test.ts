import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, replacement, run } from "./helpers.test.js";

// Recorded with GNU patch 2.7.6; no host commands run in these tests.
for (const env of [{}, { POSIXLY_CORRECT: "" }, { POSIXLY_CORRECT: "1" }]) {
  test(`POSIX target selection with ${JSON.stringify(env)}`, async () => {
    const input = "--- longer\n+++ f\n@@ -1 +1 @@\n-old\n+new\n";
    const result = await run("patch", [], { env, input, files: { longer: "old\n", f: "old\n" } });
    const posix = env.POSIXLY_CORRECT !== undefined;
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `patching file ${posix ? "longer" : "f"}\n`);
    assert.equal(await contents(result.fs, "longer"), posix ? "new\n" : "old\n");
    assert.equal(await contents(result.fs, "f"), posix ? "old\n" : "new\n");
  });
}

for (const { env, args, backup } of [
  { env: {}, args: [], backup: true },
  { env: { POSIXLY_CORRECT: "" }, args: [], backup: false },
  { env: { POSIXLY_CORRECT: "1" }, args: ["--backup-if-mismatch"], backup: true },
  { env: { POSIXLY_CORRECT: "1" }, args: ["-b"], backup: true },
]) {
  test(`mismatch backup ${JSON.stringify({ env, args })}`, async () => {
    const result = await run("patch", args, { env, input: replacement, files: { target: "prefix\nold\n" } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "patching file target\nHunk #1 succeeded at 2 (offset 1 line).\n");
    assert.equal(await contents(result.fs, "target"), "prefix\nnew\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), backup ? ["target", "target.orig"] : ["target"]);
    if (backup) assert.equal(await contents(result.fs, "target.orig"), "prefix\nold\n");
  });
}

const backups: { env: Record<string, string>; args?: string[]; name: string }[] = [
  { env: { VERSION_CONTROL: "numbered" }, name: "target.~1~" },
  { env: { PATCH_VERSION_CONTROL: "t" }, name: "target.~1~" },
  { env: { PATCH_VERSION_CONTROL: "simple", VERSION_CONTROL: "numbered" }, name: "target.orig" },
  { env: { PATCH_VERSION_CONTROL: "", VERSION_CONTROL: "numbered" }, name: "target.orig" },
  { env: { VERSION_CONTROL: "" }, name: "target.orig" },
  { env: { VERSION_CONTROL: "existing" }, name: "target.orig" },
  { env: { VERSION_CONTROL: "never" }, name: "target.orig" },
  { env: { VERSION_CONTROL: "numbered" }, args: ["-Vsimple"], name: "target.orig" },
  { env: { PATCH_VERSION_CONTROL: "invalid", VERSION_CONTROL: "invalid" }, args: ["--version-control=simple"], name: "target.orig" },
  { env: { SIMPLE_BACKUP_SUFFIX: ".bak" }, name: "target.bak" },
  { env: { SIMPLE_BACKUP_SUFFIX: "" }, name: "target.orig" },
  { env: { SIMPLE_BACKUP_SUFFIX: ".bak" }, args: ["-z.saved"], name: "target.saved" },
  { env: { SIMPLE_BACKUP_SUFFIX: ".bak", VERSION_CONTROL: "numbered" }, name: "target.~1~" },
];
for (const { env, args = [], name } of backups) {
  test(`backup environment ${JSON.stringify({ env, args })}`, async () => {
    const result = await run("patch", ["-b", ...args], { env, input: replacement, files: { target: "old\n" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "patching file target\n");
    assert.equal(await contents(result.fs, "target"), "new\n");
    assert.equal(await contents(result.fs, name), "old\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["target", name].sort());
  });
}

for (const key of ["PATCH_VERSION_CONTROL", "VERSION_CONTROL"]) {
  test(`invalid ${key} fails before mutation`, async () => {
    const result = await run("patch", [], { env: { [key]: "invalid" }, input: replacement, files: { target: "old\n" } });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "patch: invalid version control: invalid\n");
    assert.equal(await contents(result.fs, "target"), "old\n");
  });
}

test("environment defaults retain backup path and output limits", async () => {
  for (const options of [
    { env: { SIMPLE_BACKUP_SUFFIX: "/../../outside" } },
    { env: { QUOTING_STYLE: "c" }, options: { maxOutputBytes: 1 } },
  ]) {
    const result = await run("patch", ["-b"], { ...options, input: replacement, files: { target: "old\n" } });
    assert.equal(result.exitCode, 2);
    assert.notEqual(result.stderr, "");
    assert.equal(await contents(result.fs, "target"), "old\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
  }
});

for (const { style, args, name } of [
  { style: "c", args: [], name: '"target"' },
  { style: "shell-always", args: [], name: "'target'" },
  { style: "literal", args: [], name: "target" },
  { style: "invalid", args: [], name: "target" },
  { style: "", args: [], name: "target" },
  { style: "c", args: ["--quoting-style=literal"], name: "target" },
]) {
  test(`quoting environment ${JSON.stringify({ style, args })}`, async () => {
    const result = await run("patch", args, { env: { QUOTING_STYLE: style }, input: replacement, files: { target: "old\n" } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `patching file ${name}\n`);
    assert.equal(await contents(result.fs, "target"), "new\n");
  });
}
