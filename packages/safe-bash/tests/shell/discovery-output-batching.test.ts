import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

const names = Array.from({ length: 1000 }, (_, i) => `item${i}`).join(" ");
const seed = `hash -p /job ${names}`;

for (const listing of [`command -v ${names}`, `type ${names}`, "hash -l", "hash", `hash -t ${names}`]) {
  test(`${listing.split(" ").slice(0, 2).join(" ")} coalesces 1000 entries into bounded file writes`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const expected = await shell.exec(`${seed}; ${listing}`);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const result = await shell.exec(`${seed}; ${listing} >out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const actual = await readFuseFile(fs, "/out");
    assert.deepEqual(actual, expected.stdoutBytes);
    assert.ok(writes.mock.callCount() <= Math.ceil(actual.length / 16384),
      `${actual.length} bytes used ${writes.mock.callCount()} writes`);
    assert.ok(writes.mock.calls.every(call => call.arguments[3].length <= 16384));
  });
}

for (const listing of ["command -V one missing two", "type one missing two", "hash -t one missing two"]) {
  test(`${listing} keeps diagnostics in order`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `hash -p /job one two; ${listing}`;
    const chunks: Uint8Array[] = [];
    const sink = { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } };
    const expected = await shell.exec(source, { stdout: sink, stderr: sink });
    const result = await shell.exec(`${source} >out 2>&1`);
    assert.equal(result.exitCode, expected.exitCode);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.concat(chunks));
  });
}

for (const listing of ["command -v one two", "hash -l"]) {
  for (const redirect of [">out", ">>out", "3>out 1>&3", "1<>out"]) {
    test(`${listing} preserves quoting and ordering with ${redirect}`, async t => {
      const { shell, fs } = setup();
      t.after(() => shell.dispose());
      const source = `hash -p "/two words/é'😀" one two "a'b"; { ${listing}; say after; }`;
      const expected = await shell.exec(source);
      const result = await shell.exec(`${source} ${redirect}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
    });
  }

  test(`${listing} preserves its admitted prefix at the output limit`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `hash -p /job one two; ${listing}`;
    const chunks: Uint8Array[] = [];
    await shell.exec(source, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    await assert.rejects(shell.exec(`${source} >out`, { limits: { maxOutputBytes: chunks[0]!.length } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(fs, "/out"), chunks[0]);
  });

  test(`${listing} streams individual results through pipes`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const chunks: Uint8Array[] = [];
    const result = await shell.exec(`hash -p /job one two; ${listing} | pass`, {
      stdout: { write: async bytes => { chunks.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(chunks.length, 2);
  });
}

for (const listing of [`type ${names}`, "hash -l"]) {
  test(`${listing.split(" ")[0]} cancellation stops after the written chunk`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `hash -p /longer/job ${names}; ${listing}`;
    const expected = await shell.exec(source);
    const controller = new AbortController();
    const reason = new Error("cancel listing");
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

  test(`${listing.split(" ")[0]} propagates a short-write failure without retrying`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `hash -p /longer/job ${names}; ${listing}`;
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

for (const listing of ["command -v one two", "hash -l"]) {
  test(`${listing} drains short file writes`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const source = `hash -p /job one two; ${listing}`;
    const expected = await shell.exec(source);
    const write = fs.write!;
    fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 3), options);
    const result = await shell.exec(`${source} >out`, { limits: { maxOutputBytes: expected.stdoutBytes.length } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes);
  });

  test(`${listing} keeps middleware replacement sinks unbuffered`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const chunks: Uint8Array[] = [];
    shell.use((context, next) => {
      Object.assign(context, { stdout: { write: async (bytes: Uint8Array) => { chunks.push(bytes.slice()); } } });
      return next();
    });
    const result = await shell.exec(`hash -p /job one two; ${listing} >out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(chunks.length, 2);
    assert.equal((await readFuseFile(fs, "/out")).length, 0);
  });
}
