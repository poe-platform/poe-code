import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "./sync.js";
import { run } from "./helpers.js";

const input = new TextEncoder().encode("abcd");

test("dd reports unsupported stdout seek and synchronization through the full command", async () => {
  for (const operand of ["seek=2", "conv=fsync", "conv=fdatasync"]) {
    const result = await run(["status=none", "bs=1", operand], input);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes(operand === "seek=2" ? "Illegal seek" : "Operation not supported"));
  }
  const result = await run(["status=none", "bs=1", "seek=0"], input);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdout, input);
  assert.equal(result.stderr, "");
});

test("sync dd declines stdout seeking before accessing files", () => {
  for (const seek of ["seek=2", "oseek=2", "seek=2B"]) {
    for (const pipeline of [false, true]) {
      let reads = 0;
      assert.equal(evalSyncDd(input, ["status=none", "bs=1", seek, "if=/input"],
        () => { reads++; return input; }, undefined, pipeline), undefined);
      assert.equal(reads, 0);
    }
  }
});

test("sync dd declines synchronization before reading or writing files", () => {
  for (const conversion of ["fsync", "fdatasync", "notrunc,fsync"]) {
    for (const output of [[], ["of=/output"], ["of=/dev/null"]]) {
      let reads = 0;
      let writes = 0;
      assert.equal(evalSyncDd(input, ["status=none", `conv=${conversion}`, "if=/input", ...output],
        () => { reads++; return input; },
        () => { writes++; return true; }), undefined);
      assert.equal(reads, 0);
      assert.equal(writes, 0);
    }
  }
});

test("sync dd keeps zero stdout seek and named-file seek", () => {
  assert.equal(evalSyncDd(input, ["status=none", "bs=1", "seek=0"]), "abcd");
  const files = new Map<string, Uint8Array>([["/output", new TextEncoder().encode("12345678")]]);
  assert.equal(evalSyncDd(input, ["status=none", "bs=1", "seek=2", "of=/output", "conv=notrunc"],
    path => files.get(path), (path, bytes) => { files.set(path, bytes); return true; }), "");
  assert.equal(new TextDecoder().decode(files.get("/output")), "12abcd78");
});

for (const [name, value] of [
  ["leading BOM", "\uFEFFA"],
  ["embedded BOM", "A\uFEFFB"],
  ["plain ASCII", "AB"],
]) {
  test(`sync dd preserves UTF-8 bytes for ${name}`, async () => {
    const bytes = new TextEncoder().encode(value);
    const args = ["status=none"];
    const result = evalSyncDd(bytes, args);
    assert.equal(result, value);
    const asynchronous = await run(args, bytes);
    assert.equal(asynchronous.exitCode, 0);
    assert.equal(asynchronous.stderr, "");
    assert.deepEqual(asynchronous.stdout, bytes);
    assert.deepEqual(new TextEncoder().encode(result), asynchronous.stdout);
  });
}
