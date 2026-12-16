import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { evalSyncPatch } from "./sync.js";
import { contents, replacement, run } from "./helpers.test.js";

// Recorded GNU patch 2.7.6: a missing Prereq in batch mode exits 2,
// emits this diagnostic, and creates neither backups nor rejects.
for (const args of [["--batch"], ["-t"], ["--atomic", "-t"], []]) {
  test(`missing prerequisite refuses changes: ${args}`, async () => {
    const result = await run("patch", args, {
      files: { target: "old\n" }, input: `Prereq: v1\n${replacement}`,
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "patch: **** This file doesn't appear to be the v1 version -- aborting.\n");
    assert.equal(await contents(result.fs, "target"), "old\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
  });
}

for (const version of ["v1", " v1 ", "\tv1\t", "xv1", "v1x", "(v1)"]) {
  test(`prerequisite requires a whitespace-delimited word: ${JSON.stringify(version)}`, async () => {
    const result = await run("patch", ["-t"], {
      files: { target: `old\n${version}` }, input: `Prereq: v1\n${replacement}`,
    });
    const matches = version.trim() === "v1";
    assert.equal(result.exitCode, matches ? 0 : 2, result.stderr);
    assert.equal(await contents(result.fs, "target"), `${matches ? "new" : "old"}\n${version}`);
  });
}

test("force warns and applies despite a missing prerequisite", async () => {
  const result = await run("patch", ["-f"], { files: { target: "old\n" }, input: `Prereq: v1\n${replacement}` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Warning: this file doesn't appear to be the v1 version -- patching anyway.\npatching file target\n");
  assert.equal(result.stderr, "");
  assert.equal(await contents(result.fs, "target"), "new\n");
});

test("prerequisites are scoped to their own file section", async () => {
  const result = await run("patch", ["-t"], {
    files: { target: "old\nv1\n", other: "old\n" },
    input: `Prereq: v1\n${replacement}${replacement.replaceAll("target", "other")}`,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), "new\nv1\n");
  assert.equal(await contents(result.fs, "other"), "new\n");
});

for (const args of [[], ["--batch"], ["-t"], ["-R"], ["-t", "-N"]]) {
  test(`reversal requires explicit reverse or batch mode: ${args}`, async () => {
    const result = await run("patch", args, { files: { target: "new\n" }, input: replacement });
    const reverse = args.length > 0 && !args.includes("-N");
    assert.equal(result.exitCode, reverse ? 0 : 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(await contents(result.fs, "target"), reverse ? "old\n" : "new\n");
    if (!reverse) {
      assert.equal(result.stdout, "patching file target\nReversed (or previously applied) patch detected!  Skipping patch.\n1 out of 1 hunk ignored -- saving rejects to file target.rej\n");
      assert.equal(await contents(result.fs, "target.rej"), replacement);
    }
  });
}

for (const [name, input] of [
  ["normal", "Index: target\nPrereq: v1\n1c1\n< old\n---\n> new\n"],
  ["context", "Prereq: v1\n*** target\n--- target\n***************\n*** 1 ****\n! old\n--- 1 ----\n! new\n"],
  ["ed", "Index: target\nPrereq: v1\n1c\nnew\n.\n"],
  ["mail", `Subject: change\n\nPrereq: v1\n${replacement}`],
] as const) test(`${name} input preserves prerequisite metadata`, async () => {
  const result = await run("patch", ["-t"], { files: { target: "old\n" }, input });
  assert.equal(result.exitCode, 2, result.stderr);
  assert.equal(await contents(result.fs, "target"), "old\n");
});

test("atomic prerequisite failure preserves earlier staged files", async () => {
  const result = await run("patch", ["--atomic", "-t"], {
    files: { target: "old\n", other: "old\n" },
    input: `${replacement}Prereq: v1\n${replacement.replaceAll("target", "other")}`,
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(await contents(result.fs, "target"), "old\n");
  assert.equal(await contents(result.fs, "other"), "old\n");
});

test("prerequisite matching spans storage blocks without matching a partial word", async () => {
  const prefix = "x".repeat(16377);
  const original = `old\n${prefix} v1\n`;
  const result = await run("patch", ["-t"], { files: { target: original }, input: `Prereq: v1\n${replacement}` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), original.replace("old", "new"));
});

test("atomic default reversal leaves earlier staged files and rejects untouched", async () => {
  const result = await run("patch", ["--atomic"], {
    files: { target: "old\n", other: "new\n" },
    input: replacement + replacement.replaceAll("target", "other"),
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(await contents(result.fs, "target"), "old\n");
  assert.equal(await contents(result.fs, "other"), "new\n");
  assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["other", "target"]);
});

test("sync execution defers prerequisite checks without writing", () => {
  const input = new TextEncoder().encode(`Prereq: v1\n${replacement}`);
  const result = evalSyncPatch(input, ["--batch"], () => new TextEncoder().encode("old\n"), () => {
    assert.fail("sync fast path bypassed the prerequisite");
  });
  assert.equal(result, undefined);
});
