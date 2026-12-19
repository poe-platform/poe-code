import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const listing of ["shopt -p", "set +o", "shopt", "set -o", "shopt -po", "shopt -ps", "shopt -pu"]) {
  test(`${listing} writes each snapshot once before the next command`, async t => {
    const { shell, fs, commands } = setup();
    t.after(() => shell.dispose());
    const expected = await shell.exec(listing);
    assert.equal(expected.exitCode, 0, expected.stderr);
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const snapshots: { writes: number; text: string }[] = [];
    commands.register({ name: "check", async execute() {
      snapshots.push({ writes: writes.mock.callCount(), text: new TextDecoder().decode(await readFuseFile(fs, "/out")) });
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`for i in {1..3}; do ${listing}; check; done >out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(snapshots, [1, 2, 3].map(count => ({ writes: count, text: expected.stdout.repeat(count) })));
    assert.equal(writes.mock.callCount(), 3);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), expected.stdout.repeat(3));
  });
}

for (const [listing, stdout, exitCode] of [
  ["shopt -ps", "shopt -s globskipdots\nshopt -s patsub_replacement\nshopt -s sourcepath\n", 0],
  ["shopt -p nullglob sourcepath", "shopt -u nullglob\nshopt -s sourcepath\n", 1],
  ["shopt -q", "", 0],
  ["shopt -q nullglob", "", 1],
  ["shopt -q sourcepath", "", 0],
  ["shopt -su", "", 1],
] as const) {
  test(`${listing} preserves filters, spelling, ordering and status`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const expected = await shell.exec(listing);
    const writes = t.mock.method(fs as Required<Pick<typeof fs, "write">>, "write");
    const result = await shell.exec(`${listing} >out`);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stderr, expected.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), stdout);
    if (!stdout) assert.equal(writes.mock.callCount(), 0);
  });
}

for (const listing of ["shopt -p", "set +o"]) {
  test(`${listing} preserves the admitted prefix at the output limit`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const chunks: Uint8Array[] = [];
    await shell.exec(listing, { stdout: { write: async bytes => { chunks.push(bytes.slice()); } } });
    assert.ok(chunks.length > 1);
    await assert.rejects(shell.exec(`${listing} >out`, { limits: { maxOutputBytes: chunks[0]!.length } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(fs, "/out"), chunks[0]);
  });

  test(`${listing} propagates a short-write failure without replaying output`, async t => {
    const { shell, fs } = setup();
    t.after(() => shell.dispose());
    const expected = await shell.exec(listing);
    const write = fs.write!;
    let calls = 0;
    fs.write = (ino, fh, offset, bytes, options) => {
      if (++calls > 1) throw false;
      return write(ino, fh, offset, bytes.subarray(0, 7), options);
    };
    const result = await shell.exec(`${listing} >out`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "shell: line 1: internal error\n");
    assert.equal(calls, 2);
    assert.deepEqual(await readFuseFile(fs, "/out"), expected.stdoutBytes.subarray(0, 7));
  });
}
