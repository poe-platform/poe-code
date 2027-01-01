import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const listing of ["declare -p rows", "declare", "typeset", "set", "export -p"]) {
  for (const size of [10, 1000]) {
    test(`${listing} batches ${size} entries into bounded file writes`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      const value = "abcdefghijklmnopqrstuvwxyz0123456789";
      const declarations = listing === "export -p"
        ? "export " + Array.from({ length: size }, (_, i) => `v${i}=${value}`).join(" ")
        : "rows=(" + Array.from({ length: size }, () => value).join(" ") + ")";
      const source = `${declarations}; ${listing}`;
      const expected = await shell.exec(source);
      assert.equal(expected.exitCode, 0, expected.stderr);
      const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
      const result = await shell.exec(`${declarations}; { ${listing}; } >out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = await readFuseFile(fs, "/out");
      assert.deepEqual(actual, expected.stdoutBytes);
      assert.ok(writes.mock.callCount() <= Math.ceil(actual.length / 16000),
        `${actual.length} bytes used ${writes.mock.callCount()} writes`);
      assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
    });
  }
}

for (const listing of ["declare -p rows", "declare", "typeset", "set", "export -p", "readonly -p", "typeset -p rows"]) {
  test(`${listing} preserves the accepted prefix at the output limit`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `rows=(one 'two words' three); export rows; readonly rows; ${listing}`;
    const chunks: Uint8Array[] = [];
    const expected = await shell.exec(source, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    assert.equal(expected.exitCode, 0, expected.stderr);
    const limit = chunks[0]!.length + chunks[1]!.length;
    await assert.rejects(shell.exec(`${source} >out`, { limits: { maxOutputBytes: limit } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks.slice(0, 2)));
  });
}

for (const redirect of [">out", ">>out", "3>out 1>&3", "1<>out"]) {
  test(`declaration quoting and final flush survive ${redirect}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const declarations = String.raw`rows=([3]='two words' [7]=$'\xff\n' [9]='"$\'); declare -A map=(["a b"]=$'\t' [empty]=''); scalar='é😀'`;
    const listing = "declare -p rows map scalar; say after";
    const expected = await shell.exec(`${declarations}; ${listing}`);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const result = await shell.exec(`${declarations}; { ${listing}; } ${redirect}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  });
}

test("declaration diagnostics keep their order when stderr shares the file", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = "a=one; b=two; declare -p a missing b";
  const chunks: Uint8Array[] = [];
  const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
  const expected = await shell.exec(source, { stdout: sink, stderr: sink });
  assert.equal(expected.exitCode, 1);
  const result = await shell.exec(`${source} >out 2>&1`);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks));
});

for (const size of [5, 1000]) {
  test(`declaration output drains short writes for ${size} entries`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `rows=({1..${size}}); declare -p rows`;
    const expected = await shell.exec(source);
    const write = fs.write!;
    fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 7), options);
    const result = await shell.exec(`${source} >out`, { limits: { maxOutputBytes: expected.stdoutBytes.length } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  });
}

for (const size of [5, 2000]) {
  test(`declaration file failure keeps the accepted prefix for ${size} entries`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `rows=({1..${size}}); declare -p rows`;
    const expected = await shell.exec(source);
    const write = fs.write!;
    let calls = 0;
    fs.write = (ino, fh, offset, bytes, options) => {
      if (++calls > 1) throw false;
      return write(ino, fh, offset, bytes.subarray(0, 7), options);
    };
    const result = await shell.exec(`${source} >out`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "shell: line 1: internal error\n");
    assert.equal(calls, 2);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, 7));
  });
}

test("oversized quotation flushes the preceding declaration prefix", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = `a='${"x".repeat(100)}'; declare -p a`;
  await assert.rejects(shell.exec(`${source} >out`, { limits: { maxOutputBytes: 50 } }),
    error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "declare -- a=");
});

test("local listings flush before subsequent output in the same function", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("f() { local rows=(one two); local -p rows; say after; }; f >out");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), 'declare -a rows=([0]="one" [1]="two")\nafter\n');
});

test("declaration cancellation keeps the written chunk and stops further writes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = "rows=({1..2000}); declare -p rows";
  const expected = await shell.exec(source);
  const controller = new AbortController();
  const reason = new Error("cancel declaration output");
  const write = fs.write!;
  let calls = 0;
  fs.write = async (...args) => {
    calls++;
    const count = await write(...args);
    controller.abort(reason);
    return count;
  };
  await assert.rejects(shell.exec(`${source} >out`, { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, 16384));
});
