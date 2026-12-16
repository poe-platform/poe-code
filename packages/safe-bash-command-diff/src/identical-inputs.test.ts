import assert from "node:assert/strict";
import test from "node:test";
import { IndexedDocument } from "safe-bash-diff-engine/document";
import { Budget } from "safe-bash-diff-engine/shared";
import { FsError } from "safe-bash-contracts";
import { filesystem, run } from "./helpers.test-support.js";

for (const text of ["", "same", "same\n", "\ufeffsame\n", "binary\0\n", "short\n".repeat(6000)]) {
  test(`identical ordinary inputs skip per-line comparison: ${text.length} bytes`, async t => {
    t.mock.method(IndexedDocument.prototype, "equal", async () => assert.fail("per-line comparison"));
    const fs = await filesystem({ left: text, right: text });
    const read = t.mock.method(fs, "read");
    const result = await run("diff", ["left", "right"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(read.mock.calls.length, text.length ? 2 : 0, "each input is read once");
  });
}

for (const [name, left, right, args, output, code] of [
  ["final byte", "same\na", "same\nb", [], "2c2\n< a\n\\ No newline at end of file\n---\n> b\n\\ No newline at end of file\n", 1],
  ["trailing newline", "same\n", "same", [], "1c1\n< same\n---\n> same\n\\ No newline at end of file\n", 1],
  ["BOM", "\ufeffsame\n", "same\n", [], "1c1\n< \ufeffsame\n---\n> same\n", 1],
  ["binary mismatch", "a\0", "b\0", [], "Binary files left and right differ\n", 1],
  ["report same", "same\n", "same\n", ["-s"], "Files left and right are identical\n", 0],
  ["side by side", "same\n", "same\n", ["-y", "-W20"], "same\tsame\n", 0],
  ["ifdef", "same\n", "same\n", ["-D", "FLAG"], "same\n", 0],
  ["custom", "same\n", "same\n", ["--unchanged-line-format=%L"], "same\n", 0],
  ["ed diagnostic", "same", "same", ["-e"], "", 2],
] as const) test(`identical-input optimization preserves ${name}`, async () => {
  const result = await run("diff", [...args, "left", "right"], { files: { left, right } });
  assert.equal(result.exitCode, code, result.stderr);
  assert.equal(result.stdout, output);
  if (name === "ed diagnostic") assert.match(result.stderr, /No newline at end of file/u);
  else assert.equal(result.stderr, "");
});

for (const args of [["-", "right"], ["-", "-"], ["--from-file=-", "right", "right"]]) {
  test(`equal stdin is consumed once: ${args}`, async t => {
    t.mock.method(IndexedDocument.prototype, "equal", async () => assert.fail("per-line comparison"));
    let pulls = 0;
    const input = (async function* () { pulls++; yield Buffer.from("same\n"); })();
    const result = await run("diff", args, { input, files: { right: "same\n" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(pulls, 1);
  });
}

test("same-path input still validates both reads", async t => {
  const fs = await filesystem({ left: "same\n" });
  const read = fs.read;
  let reads = 0;
  t.mock.method(fs, "read", async (...args: Parameters<typeof read>) => {
    if (++reads === 2) throw new FsError("EIO");
    return read(...args);
  });
  const result = await run("diff", ["left", "left"], { fs });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /EIO/u);
});

test("equal-input byte comparisons retain work limits", async () => {
  const result = await run("diff", ["left", "right"], {
    files: { left: "a\n".repeat(1000), right: "a\n".repeat(1000) }, options: { maxWork: 5000 },
  });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /work limit exceeded/u);
});

test("equal-input byte comparisons retain cancellation checkpoints", async t => {
  const checkpoint = Budget.prototype.checkpoint;
  const load = IndexedDocument.prototype.load;
  const controller = new AbortController(), reason = new Error("cancel equal comparison");
  let loaded = 0;
  t.mock.method(IndexedDocument.prototype, "load", async function (this: IndexedDocument, ...args: Parameters<typeof load>) {
    await load.apply(this, args); loaded++;
  });
  t.mock.method(Budget.prototype, "checkpoint", function (this: Budget) {
    if (loaded === 2) controller.abort(reason);
    return checkpoint.call(this);
  });
  await assert.rejects(run("diff", ["left", "right"], {
    files: { left: "same\n", right: "same\n" }, signal: controller.signal,
  }), error => error === reason);
});

for (const args of [[], ["-i"], ["--strip-trailing-cr"]]) {
  test(`late mismatch preserves matching prefixes and normalization: ${args}`, async () => {
    const prefix = "same\r\n".repeat(2800);
    const result = await run("diff", [...args, "left", "right"], {
      files: { left: prefix + "A\r\nx\n", right: prefix + "a\r\ny\n" },
    });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, args[0] === "-i" ? "2802c2802\n< x\n---\n> y\n"
      : args.length ? "2801,2802c2801,2802\n< A\n< x\n---\n> a\n> y\n"
      : "2801,2802c2801,2802\n< A\r\n< x\n---\n> a\r\n> y\n");
  });
}
