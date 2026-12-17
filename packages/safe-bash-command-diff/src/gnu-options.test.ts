import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { flags } from "./diff-options.js";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// Recorded with GNU diffutils 3.10, LC_ALL=C. Never invoke native tools in tests.
for (const buffered of [false, true]) {
  for (const [args, left, right, stdout, exitCode] of [
    [["-t", "--tabsize=4"], "a\tX\n", "b\tY\n", "1c1\n< a   X\n---\n> b   Y\n", 1],
    [["-E", "--tabsize", "4"], "a\tX\n", "a   X\n", "", 0],
    [["-y", "-W31", "--tabsize=4"], "a\tX\n", "b\tY\n", "a\tX\t\t  |\tb\tY\n", 1],
    [["--line-format=%L", "-t", "--tabs=4"], "a\tX\n", "b\tY\n", "a   X\nb   Y\n", 1],
    [["-u", "--suppress-blank-empty"], "\nx\n", "\ny\n", "--- old\n+++ new\n@@ -1,2 +1,2 @@\n\n-x\n+y\n", 1],
    [["-c", "--suppress-blank-empty"], "\n", "x\n", "*** old\n--- new\n***************\n*** 1 ****\n!\n--- 1 ----\n! x\n", 1],
    [["-T", "--suppress-blank-empty"], "\n", "x\n", "1c1\n<\n---\n>\tx\n", 1],
    [["--speed-large-files", "--horizon-lines=2", "-H"], "a\n", "b\n", "1c1\n< a\n---\n> b\n", 1],
    [["--speed", "--horizon", "0", "--brief"], "a\n", "b\n", "Files old and new differ\n", 1],
    [["--unif=0"], "a\n", "b\n", "--- old\n+++ new\n@@ -1 +1 @@\n-a\n+b\n", 1],
    [["-t"], "a\tX\n", "b\tY\n", "1c1\n< a       X\n---\n> b       Y\n", 1],
  ] as const) {
    test(`GNU options ${args} (buffered=${buffered})`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "-Lold", "-Lnew", "left", "right"], {
        buffered, files: { left, right },
      });
      try {
        assert.equal(result.exitCode, exitCode, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, stdout);
        for (const [name, text] of [["left", left], ["right", right]]) {
          assert.deepEqual(await readFuseFile(result.fs, `/work/${name}`), new TextEncoder().encode(text));
        }
      } finally { await result.fs.destroy(); }
    });
  }
  test(`tab expansion keeps the output budget (buffered=${buffered})`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-t", "--tabsize=1000000000", "left", "right"], {
      buffered, files: { left: "\ta\n", right: "\tb\n" }, options: { maxOutputBytes: 100 },
    });
    try {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /output byte limit exceeded/u);
    } finally { await result.fs.destroy(); }
  });
}

test("long options resolve unique prefixes, prefer exact names and preserve original arguments", () => {
  const options = flags(["--exclude=*.log", "--suppress-b", "left", "right"]);
  assert.deepEqual(options.excludes, [{ pattern: "*.log", ignoreCase: false }]);
  assert.deepEqual(options.optionArgs, ["--exclude=*.log", "--suppress-b"]);
  assert.deepEqual(flags(["--exclude=*.log", "left", "right"]).excludes, options.excludes);
  assert.deepEqual(flags(["--", "--tabs", "--speed"]).files, ["--tabs", "--speed"]);
});

for (const option of ["--suppress", "--ignore", "--tabsize=0", "--tabsize=-1", "--tabsize=1.5", "--tabsize=4x", "--horizon-lines=-1", "--speed-large-files=1", "--suppress-blank-empty=1"]) {
  test(`invalid GNU option ${option} fails before reading inputs`, async () => {
    const result = await run("diff", [option, "missing-left", "missing-right"]);
    try {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(option === "--suppress" || option === "--ignore" ? "ambiguous" : "invalid") || result.stderr.includes("argument") || result.stderr.includes("unsupported option"), result.stderr);
    } finally { await result.fs.destroy(); }
  });
}

test("tab comparison retains work limits without allocating the expanded line", async () => {
  const result = await run("diff", ["-E", "--tabsize=1000000000", "left", "right"], {
    files: { left: "\ta\n", right: " b\n" }, options: { maxWork: 1000 },
  });
  try {
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /work limit exceeded/u);
  } finally { await result.fs.destroy(); }
});

test("synchronous equality uses the requested tab stops", () => {
  assert.equal(evalSyncDiff(undefined, ["-E", "--tabs=4", "left", "right"], name => new TextEncoder().encode(name === "left" ? "a\tX\n" : "a   X\n")), "");
});
