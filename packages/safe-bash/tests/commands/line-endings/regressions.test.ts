import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../../src/shell/node.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { FsError, toByteSource, type ByteSource } from "../../../src/contracts/index.js";
import { createDos2unixCommand, createUnix2dosCommand } from "../../../src/commands/line-endings/index.js";

for (const create of [createDos2unixCommand, createUnix2dosCommand]) {
  const command = create();
  test(`${command.name} preserves retained sink chunks across repeated scratch-buffer flushes`, async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `record-${i}`);
    const inputEnding = command.name === "dos2unix" ? "\r\n" : "\n";
    const outputEnding = command.name === "dos2unix" ? "\n" : "\r\n";
    const chunks: Uint8Array[] = [];
    const result = await command.execute({
      command: command.name, args: [], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal, stdin: toByteSource(lines.join(inputEnding) + inputEnding),
      stdout: { async write(chunk) { chunks.push(chunk); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.ok(chunks.length > 1);
    assert.ok(Buffer.concat(chunks).equals(Buffer.from(lines.join(outputEnding) + outputEnding)), "retained line-ending output must match every converted byte");
  });
  async function run(stdin: ByteSource, args: string[] = [], fs = createMemoryFuseFileSystem(), events: string[] = []) {
    const result = await command.execute({ command: command.name, args, fs: fs, cwd: "/", env: { LC_ALL: "C.UTF-8" }, signal: new AbortController().signal, stdin,
      stdout: { async write(bytes) { events.push(`out:${Buffer.from(bytes).toString()}`); } },
      stderr: { async write(bytes) { events.push(`err:${Buffer.from(bytes).toString()}`); } } });
    return { ...result, events };
  }
  for (const hex of ["fffe00d8", "feffd800", "fffe00d84100", "ff"]) test(`${command.name} stdin rejects malformed UTF-16/BOM ${hex}`, async () => {
    assert.equal((await run(toByteSource(Buffer.from(hex, "hex")))).exitCode, 1);
  });
  for (const hex of ["fffe00d8", "fffe00d84100"]) test(`${command.name} preserves invalid file and isolates next file ${hex}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const invalid = Buffer.from(hex, "hex");
    await writeFuseFile(fs, "/invalid", invalid);
    await writeFuseFile(fs, "/valid", Buffer.from("fffe61000d000a00", "hex"));
    const result = await run(toByteSource(""), ["/invalid", "-r", "/valid"], fs);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/invalid")), invalid);
    assert.equal(Buffer.from(await readFuseFile(fs, "/valid")).toString(), command.name === "dos2unix" ? "a\n" : "a\r\n");
  });
  test(`${command.name} reports surrogate before CRLF on its original line`, async () => {
    const result = await run(toByteSource(Buffer.from("fffe61000a0000d80d000a00", "hex")));
    assert.equal(result.exitCode, 1);
    assert.ok(result.events.join("").includes("error occurred on line 2."));
  });
  test(`${command.name} flushes output before requesting the next chunk`, async () => {
    const events: string[] = [];
    const stdin = { async *[Symbol.asyncIterator]() {
      yield Buffer.from("abc\n");
      assert.ok(events.some(event => event.startsWith("out:abc")), "producer waits for converted output");
      yield Buffer.from("def\n");
    } };
    assert.equal((await run(stdin, ["-r"], undefined, events)).exitCode, 0);
  });
  test(`${command.name} flushes converted bytes before binary diagnostics`, async () => {
    const result = await run(toByteSource("abc\0"), ["-r"]);
    assert.equal(result.events[0], "out:abc");
    assert.ok(result.events[1]?.includes("Binary symbol"));
  });
  test(`${command.name} keeps converted output on read failure`, async () => {
    const events: string[] = [];
    const error = new FsError("EIO", { syscall: "read", path: "/stdin" });
    const stdin = { async *[Symbol.asyncIterator]() { yield Buffer.from("abc"); throw error; } };
    await assert.rejects(run(stdin, ["-r"], undefined, events), reason => reason === error);
    assert.deepEqual(events, ["out:abc"]);
  });
}

test("Node Shell without options reaches portable validation", () => {
  assert.throws(() => new Shell(), error => error instanceof TypeError && error.message === "Shell requires an explicit filesystem");
});
