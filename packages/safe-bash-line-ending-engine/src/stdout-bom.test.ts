import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createLineEndingExecutor } from "./command.js";
import { evalSyncLineEndings } from "./sync.js";

// Recorded with dos2unix/unix2dos 7.5.1 and 7.5.8. The manual's -e -O
// example uses dos2unix, which removes BOMs by default; unix2dos keeps them.
const inputs = new Map([["a", Buffer.from("\ufeffa")], ["b", Buffer.from("\ufeffb\n")]]);
for (const [direction, options, expectedHex] of [
  ["unix2dos", ["-e", "-O"], "efbbbf610d0aefbbbf620d0a"],
  ["unix2dos", ["-e", "-O", "-r"], "610d0a620d0a"],
  ["unix2dos", ["-O"], "efbbbf61efbbbf620d0a"],
  ["dos2unix", ["-e", "-O"], "610a620a"],
  ["dos2unix", ["-e", "-O", "-b"], "efbbbf610aefbbbf620a"],
] as const) {
  const args = [...options, ...inputs.keys()];
  const expected = Buffer.from(expectedHex, "hex");

  test(`${direction} ${options.join(" ")} preserves the reference stdout BOM policy`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, bytes] of inputs) await writeFuseFile(fs, `/${name}`, bytes);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createLineEndingExecutor(direction, { limits: { chunkSize: 1, maxOutputBytes: expected.length } })({
      command: direction, args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    const format = direction === "unix2dos" ? "DOS" : "Unix";
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() }, {
      exitCode: 0, stdout: expected,
      stderr: `${direction}: converting file a to ${format} format...\n${direction}: converting file b to ${format} format...\n`,
    });
    for (const [name, bytes] of inputs) assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, inputs.size);
  });

  test(`synchronous ${direction} ${options.join(" ")} preserves the reference stdout BOM policy`, () => {
    assert.deepEqual(evalSyncLineEndings(direction, undefined, args, name => inputs.get(name)), new Uint8Array(expected));
  });
}
