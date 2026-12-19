import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { fixture } from "../tests/fixtures.js";
import { pngChunk } from "./png.js";

async function invocation(args: readonly string[], maxOutputBytes: number, bytes = fixture()) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  return { fs, stdout, stderr, run: async () => createExiftoolCommand({ limits: { maxOutputBytes } }).execute({
    command: "exiftool", args: createCommandArguments(args).args, fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
  }) };
}

test("three-byte ImageWidth output fits exactly and refuses two bytes before writing", async () => {
  const base = fixture();
  const header = base.slice(16, 29);
  new DataView(header.buffer).setUint32(0, 16);
  const png = new Uint8Array([...base.subarray(0, 8), ...pngChunk("IHDR", header), ...base.subarray(33)]);
  for (const limit of [2, 3]) {
    const call = await invocation(["-s", "-s", "-s", "-ImageWidth", "in.png"], limit, png);
    if (limit === 2) await assert.rejects(call.run(), /output/);
    else assert.equal((await call.run()).exitCode, 0);
    assert.equal(Buffer.concat(call.stdout).toString(), limit === 2 ? "" : "16\n");
    assert.equal(call.stderr.length, 0);
  }
});

test("plain text quotas count UTF-8 after control replacement and trailing-space trimming", async () => {
  for (const [value, expected] of [["café水😀", "café水😀\n"], ["16  ", "16\n"], ["a\0\t\n\x7f \0 ", "a...\n"]] as const) {
    const base = fixture();
    const text = pngChunk("iTXt", new TextEncoder().encode("Title\0\0\0\0\0" + value));
    const png = new Uint8Array([...base.subarray(0, 33), ...text, ...base.subarray(33)]);
    const bytes = Buffer.byteLength(expected);
    for (const limit of [bytes - 1, bytes]) {
      const call = await invocation(["-s3", "-Title", "in.png"], limit, png);
      if (limit < bytes) await assert.rejects(call.run(), /output/);
      else assert.equal((await call.run()).exitCode, 0);
      assert.equal(Buffer.concat(call.stdout).toString(), limit < bytes ? "" : expected);
      assert.equal(call.stderr.length, 0);
    }
  }
});

test("text quotas include labels and remain cumulative without retracting earlier tags", async () => {
  for (const [args, expected, partial] of [
    [["-s3", "-a", "-Title"], "first\nsecond\n", "first\n"],
    [["-s2", "-Title"], "Title: second\n", ""],
    [["-G1", "-s", "-Title"], "[PNG]           Title                           : second\n", ""],
  ] as const) {
    const bytes = Buffer.byteLength(expected);
    for (const limit of [bytes - 1, bytes]) {
      const call = await invocation([...args, "in.png"], limit, fixture("first", "second"));
      if (limit < bytes) await assert.rejects(call.run(), /output/);
      else assert.equal((await call.run()).exitCode, 0);
      assert.equal(Buffer.concat(call.stdout).toString(), limit < bytes ? partial : expected);
    }
  }
});

test("update summary adds only its emitted bytes to edited-file and backup accounting", async () => {
  const png = fixture("old");
  const control = await invocation(["-q", "-Title=new", "in.png"], Infinity, png);
  assert.equal((await control.run()).exitCode, 0);
  const edited = await readFuseFile(control.fs, "/in.png");
  const summary = "    1 image files updated\n";
  const bytes = png.length + edited.length + Buffer.byteLength(summary);
  for (const limit of [bytes - 1, bytes]) {
    const call = await invocation(["-Title=new", "in.png"], limit, png);
    if (limit < bytes) await assert.rejects(call.run(), /output/);
    else assert.equal((await call.run()).exitCode, 0);
    assert.equal(Buffer.concat(call.stdout).toString(), limit < bytes ? "" : summary);
    assert.equal(call.stderr.length, 0);
    assert.deepEqual(await readFuseFile(call.fs, "/in.png"), edited);
    assert.deepEqual(await readFuseFile(call.fs, "/in.png_original"), png);
  }
});
