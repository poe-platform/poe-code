import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const flag of ["F", "f"]) {
  for (const size of [100, 1000, 3000]) {
    test(`declare -${flag} batches ${size} functions into bounded file writes`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      const names = Array.from({ length: size }, (_, i) => `f${String(i).padStart(4, "0")}`);
      const declarations = names.toReversed().map(name => `${name}(){ :; }`).join("\n");
      const expected = names.map(name => flag === "F" ? `${name}\n` : `${name} () \n{ \n    :\n}\n`).join("");
      const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
      const result = await shell.exec(`${declarations}\ndeclare -${flag} >out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = await readFuseFile(fs, "/out");
      assert.deepEqual(actual, new TextEncoder().encode(expected));
      assert.equal(writes.mock.callCount(), Math.ceil(actual.length / 16384));
      assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
    });
  }

  test(`declare -${flag} preserves explicit order, duplicates and missing-name status`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `a(){ say 'é😀'; }; z(){ :; }; declare -${flag} z missing a z`;
    const expected = await shell.exec(source);
    assert.equal(expected.exitCode, 1);
    assert.equal(expected.stderr, "");
    const result = await shell.exec(`${source} >out`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
    assert.ok(expected.stdout.startsWith(flag === "F" ? "z\na\nz\n" : "z () \n"));
  });

  test(`declare -${flag} preserves the admitted prefix at the output limit`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `a(){ say 'é😀'; }; b(){ :; }; declare -${flag}`;
    const chunks: Uint8Array[] = [];
    const expected = await shell.exec(source, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(chunks.length, 2);
    await assert.rejects(shell.exec(`${source} >out`, { limits: { maxOutputBytes: chunks[0]!.length } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(fs, "/out"), chunks[0]);
  });

  for (const redirect of ["", "| pass"]) {
    test(`declare -${flag} streams entries to ${redirect || "direct stdout"}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const chunks: Uint8Array[] = [];
      const result = await shell.exec(`a(){ :; }; b(){ :; }; declare -${flag} ${redirect}`, {
        stdout: { write: async bytes => { chunks.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(chunks.length, 2);
    });
  }
}

for (const redirect of [">out", ">>out", "3>out 1>&3", "1<>out"]) {
  test(`function definitions flush before subsequent output with ${redirect}`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `f(){ say 'é😀'; }; { declare -f; say after; }`;
    const expected = await shell.exec(source);
    const result = await shell.exec(`${source} ${redirect}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  });
}

for (const size of [5, 1000]) {
  test(`function definitions drain short writes for ${size} entries`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = Array.from({ length: size }, (_, i) => `f${i}(){ :; };`).join(" ") + " declare -f";
    const expected = await shell.exec(source);
    const write = fs.write!;
    fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 7), options);
    const result = await shell.exec(`${source} >out`, { limits: { maxOutputBytes: expected.stdoutBytes.length } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  });

  test(`function definition write failures preserve the accepted prefix for ${size} entries`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = Array.from({ length: size }, (_, i) => `f${i}(){ :; };`).join(" ") + " declare -f";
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

test("function listing cancellation preserves the written chunk without further writes", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = Array.from({ length: 1000 }, (_, i) => `f${i}(){ :; };`).join(" ") + " declare -f";
  const expected = await shell.exec(source);
  const controller = new AbortController();
  const reason = new Error("cancel function listing");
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

test("a large function definition is split into bounded writes without changing UTF-8", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const source = `a(){ :; }; b(){ say '${"é😀".repeat(3000)}'; }; declare -f`;
  const expected = await shell.exec(source);
  assert.equal(expected.exitCode, 0, expected.stderr);
  const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
  const result = await shell.exec(`${source} >out`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  assert.equal(writes.mock.callCount(), 2);
  assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
});

test("function listings keep middleware replacement sinks unbuffered", async t => {
  const { shell, fs } = setup();
  t.after(() => shell.dispose());
  const chunks: Uint8Array[] = [];
  shell.use((context, next) => {
    Object.assign(context, { stdout: { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } } });
    return next();
  });
  const result = await shell.exec("a(){ :; }; b(){ :; }; typeset -F >out");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(chunks.map(bytes => new TextDecoder().decode(bytes)), ["a\n", "b\n"]);
  assert.equal((await readFuseFile(fs, "/out")).length, 0);
});
