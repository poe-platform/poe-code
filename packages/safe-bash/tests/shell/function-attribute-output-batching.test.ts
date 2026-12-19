import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const [command, attribute] of [["export", "x"], ["readonly", "r"]]) {
  for (const size of [100, 1000]) {
    test(`${command} -f batches ${size} function bodies and attributes into bounded file writes`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      const names = Array.from({ length: size }, (_, i) => `fn${i}`).sort();
      const declarations = names.toReversed().map(name => `${name}(){ :; }`).join("\n");
      const expected = names.map(name => `${name} () \n{ \n    :\n}\ndeclare -f${attribute} ${name}\n`).join("");
      const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
      const result = await shell.exec(`${declarations}\n${command} -f ${names.toReversed().join(" ")}\n${command} -f >out`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      const actual = await readFuseFile(fs, "/out");
      assert.deepEqual(actual, new TextEncoder().encode(expected));
      assert.equal(writes.mock.callCount(), Math.ceil(actual.length / 16384));
      assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
      t.diagnostic(`${size} functions: ${actual.length} bytes in ${writes.mock.callCount()} writes`);
    });
  }

  test(`${command} -f flushes UTF-8 bodies and attribute tails before the next command`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `a(){ :; }; b(){ say '${"é😀".repeat(3000)}'; }; ${command} -f b a; { ${command} -fp; say after; }`;
    const expected = await shell.exec(source);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const result = await shell.exec(`${source} 3>out 1>&3`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
    assert.equal(writes.mock.callCount(), 3);
    assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
  });

  test(`${command} -f preserves per-fragment output admission and streaming`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `a(){ say 'é😀'; }; b(){ :; }; ${command} -f b a; ${command} -f`;
    const chunks: Uint8Array[] = [];
    const expected = await shell.exec(source, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(chunks.length, 4);
    for (const length of [chunks[0]!.length, chunks[0]!.length + chunks[1]!.length]) {
      await assert.rejects(shell.exec(`${source} >out`, { limits: { maxOutputBytes: length } }),
        error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, length));
    }
    chunks.length = 0;
    const piped = await shell.exec(`${source} | pass`, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    assert.equal(piped.exitCode, 0, piped.stderr);
    assert.equal(chunks.length, 4);
  });

  for (const size of [5, 1000]) {
    test(`${command} -f propagates failed ${size === 5 ? "final flushes" : "full chunks"} without retrying accepted bytes`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      const names = Array.from({ length: size }, (_, i) => `f${i}`);
      const source = names.map(name => `${name}(){ :; };`).join(" ") + ` ${command} -f ${names.join(" ")}; ${command} -f`;
      const expected = await shell.exec(source);
      assert.equal(expected.exitCode, 0, expected.stderr);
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

  test(`${command} -f stops after cancellation during a file write`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `a(){ say '${"é😀".repeat(3000)}'; }; ${command} -f a; ${command} -f`;
    const expected = await shell.exec(source);
    const controller = new AbortController();
    const reason = new Error("cancel function attributes");
    const write = fs.write!;
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write", async (...args: Parameters<typeof write>) => {
      const count = await write(...args);
      controller.abort(reason);
      return count;
    });
    await assert.rejects(shell.exec(`${source} >out`, { signal: controller.signal }), error => error === reason);
    assert.equal(writes.mock.callCount(), 1);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, 16384));
  });
}
