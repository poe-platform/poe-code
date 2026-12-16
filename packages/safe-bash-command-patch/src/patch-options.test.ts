import assert from "node:assert/strict";
import test from "node:test";
import { contents, replacement, run } from "./helpers.test.js";

// GNU patch's documented information options exit before reading or applying input.
for (const arg of ["--help", "--hel", "--version", "-v", "-sv"]) {
  test(`direct patch information: ${arg}`, async () => {
    const actual = await run("patch", [arg], {
      files: { target: "old\n" },
      input: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
    });
    assert.equal(actual.exitCode, 0);
    assert.equal(actual.stderr, "");
    if (arg.startsWith("--hel")) {
      assert.ok(actual.stdout.startsWith("Usage: patch "));
      assert.ok(actual.stdout.includes("--strip"));
    } else assert.equal(actual.stdout, "patch (safe-bash virtual implementation)\n");
    assert.equal(await contents(actual.fs, "target"), "old\n");
  });
}

for (const args of [["--strip=0", "--quiet"], ["--str=0", "--qui"], ["--str", "0", "--sil"]]) {
  test(`direct patch long options: ${args.join(" ")}`, async () => {
    const actual = await run("patch", args, { files: { target: "old\n" }, input: replacement });
    assert.equal(actual.exitCode, 0);
    assert.equal(actual.stdout, "");
    assert.equal(actual.stderr, "");
    assert.equal(await contents(actual.fs, "target"), "new\n");
  });
}

for (const args of [["--ver"], ["--versi"], ["--help=yes"], ["--unknown", "--help"]]) {
  test(`invalid options do not apply input: ${args.join(" ")}`, async () => {
    const actual = await run("patch", args, { files: { target: "old\n" }, input: replacement });
    assert.equal(actual.exitCode, 2);
    assert.equal(actual.stdout, "");
    assert.ok(actual.stderr.startsWith("patch: "));
    assert.equal(await contents(actual.fs, "target"), "old\n");
  });
}

test("information spelling used as an option value or literal target is not information", async () => {
  for (const args of [["--input", "--help", "target"], ["--", "--help"]]) {
    const actual = await run("patch", args, { files: { target: "old\n", "--help": "old\n" }, input: replacement });
    assert.ok(!actual.stdout.startsWith("Usage:"));
  }
});

test("information respects the output limit", async () => {
  const actual = await run("patch", ["--help"], { options: { maxOutputBytes: 1 } });
  assert.equal(actual.exitCode, 2);
  assert.equal(actual.stdout, "");
  assert.equal(actual.stderr, "patch: output byte limit exceeded\n");
});
