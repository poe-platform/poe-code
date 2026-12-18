import assert from "node:assert/strict";
import test from "node:test";
import { flags } from "./diff-options.js";
import { run } from "./helpers.test-support.js";

test("color selectors retain their arguments and enable only always", () => {
  for (const option of ["--color=none", "--color=never", "--color=auto", "--color", "--color=always"]) {
    const options = flags([option, "left", "right"]);
    assert.equal(options.color, option === "--color=always");
    assert.deepEqual(options.optionArgs, [option]);
  }
  for (const mode of ["", "invalid", "NONE"]) {
    assert.throws(() => flags([`--color=${mode}`, "left", "right"]), { message: `invalid color: ${mode}` });
  }
});

const plain = "--- old\n+++ new\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n";
const args = ["-I", "NEVER_MATCH", "-u", "-Lold", "-Lnew", "left", "right"];
const files = { left: "same\nold\n", right: "same\nnew\n" };

for (const buffered of [false, true]) {
  for (const equal of [false, true]) {
    test(`none and never produce identical plain output (buffered=${buffered}, equal=${equal})`, async () => {
      for (const mode of ["none", "never", "auto"]) {
        const result = await run("diff", [`--color=${mode}`, ...args], {
          buffered, files: equal ? { left: files.left, right: files.left } : files,
          options: { maxOutputBytes: Buffer.byteLength(plain) },
        });
        try {
          assert.equal(result.exitCode, equal ? 0 : 1, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, equal ? "" : plain);
          assert.equal(result.stdout.includes("\u001b"), false);
        } finally { await result.fs.destroy(); }
      }
    });
  }

  test(`always retains color bytes and charges them to the output limit (buffered=${buffered})`, async () => {
    const result = await run("diff", ["--color=always", ...args], { buffered, files });
    try {
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "\u001b[1m--- old\u001b[0m\n\u001b[1m+++ new\u001b[0m\n\u001b[36m@@ -1,2 +1,2 @@\u001b[0m\n same\n\u001b[31m-old\u001b[0m\n\u001b[32m+new\u001b[0m\n");
    } finally { await result.fs.destroy(); }
    const limited = await run("diff", ["--color=always", ...args], {
      buffered, files, options: { maxOutputBytes: Buffer.byteLength(plain) },
    });
    try {
      assert.equal(limited.exitCode, 2);
      assert.equal(limited.stdout, "");
      assert.ok(limited.stderr.includes("output byte limit exceeded"), limited.stderr);
    } finally { await limited.fs.destroy(); }
  });
}

test("invalid color fails before reading missing inputs", async () => {
  const result = await run("diff", ["--color=invalid", "missing-left", "missing-right"]);
  try {
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "diff: invalid color: invalid\n");
  } finally { await result.fs.destroy(); }
});
