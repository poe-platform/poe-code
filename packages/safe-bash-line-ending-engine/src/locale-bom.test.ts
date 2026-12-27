import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";

// Recorded with dos2unix 7.5.8 and a real zh_CN.GB18030 locale.
// Payload: 雪😀 followed by the source command's line ending.
const cases = [
  {"command": "dos2unix", "name": "le-default", "args": [], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "d1a99439fc360a"},
  {"command": "dos2unix", "name": "le-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "le-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "le-r", "args": ["-r"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "d1a99439fc360a"},
  {"command": "dos2unix", "name": "le-u", "args": ["-u"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "ea963dd800de0a00"},
  {"command": "dos2unix", "name": "be-default", "args": [], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000d000a", "stdoutHex": "d1a99439fc360a"},
  {"command": "dos2unix", "name": "be-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000d000a", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "be-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000d000a", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "be-r", "args": ["-r"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000d000a", "stdoutHex": "d1a99439fc360a"},
  {"command": "dos2unix", "name": "be-u", "args": ["-u"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000d000a", "stdoutHex": "96ead83dde00000a"},
  {"command": "dos2unix", "name": "bytes-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "d1a99439fc360d0a", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "gb-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "84319533d1a99439fc360d0a", "stdoutHex": "84319533d1a99439fc360a"},
  {"command": "dos2unix", "name": "utf8-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "efbbbfe99baaf09f98800d0a", "stdoutHex": "efbbbfe99baaf09f98800a"},
  {"command": "dos2unix", "name": "utf8locale-le-b", "args": ["-b"], "locale": "C.UTF-8", "inputHex": "fffeea963dd800de0d000a00", "stdoutHex": "efbbbfe99baaf09f98800a"},
  {"command": "dos2unix", "name": "utf8locale-bytes-m", "args": ["-m"], "locale": "C.UTF-8", "inputHex": "e99baaf09f98800d0a", "stdoutHex": "efbbbfe99baaf09f98800a"},
  {"command": "unix2dos", "name": "le-default", "args": [], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "le-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "le-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "le-r", "args": ["-r"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "le-u", "args": ["-u"], "locale": "zh_CN.GB18030", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "fffeea963dd800de0d000a00"},
  {"command": "unix2dos", "name": "be-default", "args": [], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000a", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "be-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000a", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "be-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000a", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "be-r", "args": ["-r"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000a", "stdoutHex": "d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "be-u", "args": ["-u"], "locale": "zh_CN.GB18030", "inputHex": "feff96ead83dde00000a", "stdoutHex": "feff96ead83dde00000d000a"},
  {"command": "unix2dos", "name": "bytes-m", "args": ["-m"], "locale": "zh_CN.GB18030", "inputHex": "d1a99439fc360a", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "gb-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "84319533d1a99439fc360a", "stdoutHex": "84319533d1a99439fc360d0a"},
  {"command": "unix2dos", "name": "utf8-b", "args": ["-b"], "locale": "zh_CN.GB18030", "inputHex": "efbbbfe99baaf09f98800a", "stdoutHex": "efbbbfe99baaf09f98800d0a"},
  {"command": "unix2dos", "name": "utf8locale-le-b", "args": ["-b"], "locale": "C.UTF-8", "inputHex": "fffeea963dd800de0a00", "stdoutHex": "efbbbfe99baaf09f98800d0a"},
  {"command": "unix2dos", "name": "utf8locale-bytes-m", "args": ["-m"], "locale": "C.UTF-8", "inputHex": "e99baaf09f98800a", "stdoutHex": "efbbbfe99baaf09f98800d0a"},
] as const;

for (const c of cases) for (const mode of ["stdin", "newfile"]) {
  test(`${c.command} ${c.name} BOM in ${c.locale} via ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(c.inputHex, "hex");
    if (mode === "newfile") await writeFuseFile(fs, "/input", input);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    let reserved = 0, peak = 0;
    const result = await createLineEndingExecutor(c.command, { limits: { chunkSize: 1 } })({
      command: c.command, args: [...c.args, ...(mode === "newfile" ? ["-q", "-n", "input", "output"] : [])],
      fs, cwd: "/", env: { LC_ALL: c.locale }, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { for (const byte of input) yield Uint8Array.of(byte); } },
      stdout: { async write(bytes) { assert.ok(bytes.length <= 1); stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; peak = Math.max(peak, reserved); return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    assert.equal(Buffer.concat(stderr).toString(), "");
    if (mode === "newfile") {
      assert.deepEqual(await readFuseFile(fs, "/input"), new Uint8Array(input));
      assert.equal(Buffer.concat(stdout).length, 0);
    }
    const output = mode === "newfile" ? await readFuseFile(fs, "/output") : Buffer.concat(stdout);
    assert.equal(Buffer.from(output).toString("hex"), c.stdoutHex);
  });
}
