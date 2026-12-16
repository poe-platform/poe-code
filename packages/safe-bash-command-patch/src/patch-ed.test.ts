import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { contents, run, storageBudget } from "./helpers.test.js";

// Recorded GNU patch 2.7.6 behavior; no native tools run in this suite.
for (const args of [[], ["-e"], ["--ed"], ["-R"]]) {
  test(`ed replacement ${args.join(" ") || "autodetection"}`, async () => {
    const result = await run("patch", [...args, "target"], {
      files: { target: "one\ntwo\nthree\n" }, input: "2c\nTWO\n.\n",
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(await contents(result.fs, "target"), "one\nTWO\nthree\n");
    assert.deepEqual((await readFuseDirectory(result.fs, "/work")).map(e => new TextDecoder().decode(e.name)), ["target"]);
  });
}

for (const [name, before, input, after] of [
  ["descending edits", "one\ntwo\nthree\nfour\n", "4d\n2,3c\nTWO\n.\n0a\nzero\n.\n", "zero\none\nTWO\n"],
  ["literal dot and continuation", "one\ntwo\nthree\n", "2c\n..\n.\ns/.//\na\nMORE\n.\n", "one\n.\nMORE\nthree\n"],
  ["empty file", "", "0a\nnew\n.\n", "new\n"],
  ["deletion keeps empty file", "one\n", "1d\n", ""],
] as const) test(`ed ${name}`, async () => {
  const result = await run("patch", ["target"], { files: { target: before }, input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(await contents(result.fs, "target"), after);
});

test("ed Index header selects a target and output preserves its source", async () => {
  const result = await run("patch", ["-o", "result"], {
    files: { target: "old\n" }, input: "Index: target\n1c\nnew\n.\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), "old\n");
  assert.equal(await contents(result.fs, "result"), "new\n");
});

for (const input of ["0c\nnew\n.\n", "2,1d\n", "4d\n", "1c\nnew\n", "1c\nnew\n.\n!touch other\n"]) {
  test(`ed invalid or unsafe script does not publish ${JSON.stringify(input)}`, async () => {
    const result = await run("patch", ["--atomic", "-e", "target"], { files: { target: "old\n" }, input });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(await contents(result.fs, "target"), "old\n");
  });
}

for (const options of [{ maxHunks: 1 }, { maxWork: 3 }, { maxLines: 3 }, { maxOutputBytes: 2 }]) {
  test(`ed preserves resource limit ${JSON.stringify(options)}`, async () => {
    const result = await run("patch", ["target"], {
      files: { target: "old\nold\n" }, input: "2c\nnew\n.\n1c\nnew\n.\n", options,
    });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(await contents(result.fs, "target"), "old\nold\n");
  });
}

test("ed uses bounded storage for long replacement lines", async t => {
  storageBudget(t, 2);
  const text = "é".repeat(20000);
  const result = await run("patch", ["target"], { files: { target: "old\n" }, input: `1c\n${text}\n.\n` });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await contents(result.fs, "target"), `${text}\n`);
});

for (const suffix of ["", "modern"]) test(`context ${suffix || "old-style"} ranges`, async () => {
  const result = await run("patch", ["-c", "target"], {
    files: { target: "same\nold\n" },
    input: `*** target\n--- target\n***************\n*** 1,2${suffix ? " ****" : ""}\n  same\n! old\n--- 1,2${suffix ? " ----" : ""}\n  same\n! new\n`,
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "patching file target\n");
  assert.equal(result.stderr, "");
  assert.equal(await contents(result.fs, "target"), "same\nnew\n");
});
