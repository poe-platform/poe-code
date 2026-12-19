import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const size of [100, 1000, 3000]) {
  test(`set batches ${size} plain scalar rows into bounded file writes`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const assignments = Array.from({ length: size }, (_, i) => `x${i}=abc`).join(";");
    const source = `${assignments}; set`;
    const expected = await shell.exec(source);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const rows = expected.stdout.split("\n").filter(row => row.startsWith("x"));
    assert.deepEqual(rows, Array.from({ length: size }, (_, i) => `x${i}`).sort().map(name => `${name}=abc`));
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const result = await shell.exec(`{ ${source}; } >out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const actual = await readFuseFile(fs, "/out");
    assert.deepEqual(actual, expected.stdoutBytes);
    assert.equal(writes.mock.callCount(), Math.ceil(actual.length / 16384));
    assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
    t.diagnostic(`${size} scalar rows: ${actual.length} bytes in ${writes.mock.callCount()} writes`);
  });
}

test("set preserves scalar, quoted value, array and function ordering", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = String.raw`a=plain; b='two words'; c=after; d=([2]='é😀' [5]=$'\xff\n'); e=last; f() { say function; }; set`;
  const expected = await shell.exec(source);
  assert.equal(expected.exitCode, 0, expected.stderr);
  const result = await shell.exec(`{ ${source}; say after; } >out`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat([expected.stdoutBytes, Buffer.from("after\n")]));
});

test("set preserves the accepted scalar prefix at the output limit", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = "a=one; b=two; c=three; set";
  const chunks: Uint8Array[] = [];
  const expected = await shell.exec(source, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
  assert.equal(expected.exitCode, 0, expected.stderr);
  const end = chunks.findIndex(bytes => new TextDecoder().decode(bytes) === "b=two\n") + 1;
  assert.ok(end > 0);
  const prefix = Buffer.concat(chunks.slice(0, end));
  await assert.rejects(shell.exec(`{ ${source}; } >out`, { limits: { maxOutputBytes: prefix.length } }),
    error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), prefix);
});

for (const size of [100, 3000]) {
  test(`set stops after a short write and failure with ${size} scalar rows`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `${Array.from({ length: size }, (_, i) => `x${i}=abc`).join(";")}; set`;
    const expected = await shell.exec(source);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const write = fs.write!;
    let calls = 0;
    fs.write = (ino, fh, offset, bytes, options) => {
      if (++calls > 1) throw false;
      return write(ino, fh, offset, bytes.subarray(0, 7), options);
    };
    const result = await shell.exec(`{ ${source}; } >out`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "shell: line 1: internal error\n");
    assert.equal(calls, 2);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, 7));
  });
}
