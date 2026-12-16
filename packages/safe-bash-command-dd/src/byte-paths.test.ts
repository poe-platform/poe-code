import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { bytes, run } from "./helpers.js";

test("dd retains exact non-UTF-8 input and output paths", async () => {
  const memory = createMemoryFuseFileSystem();
  // Model a byte-capable provider; the memory provider itself requires UTF-8.
  const key = (name: Uint8Array) => bytes(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  for (const name of [bytes("é"), Uint8Array.of(255)]) {
    const input = new BytePath(Uint8Array.of(47, ...name));
    const output = new BytePath(Uint8Array.of(47, ...name, 111));
    await writeFuseFile(fs, input, Uint8Array.of(97, 255));
    const argumentValues = createCommandArguments([
      shellValueFromBytes(Uint8Array.of(...bytes("if="), ...name)),
      shellValueFromBytes(Uint8Array.of(...bytes("of="), ...name, 111)),
      "conv=ucase", "status=none",
    ]);
    assert.deepEqual(await run(argumentValues.args, undefined, { fs, argumentValues }),
      { exitCode: 0, stdout: bytes(""), stderr: "" });
    assert.deepEqual(await readFuseFile(fs, output), Uint8Array.of(65, 255));
    assert.deepEqual(await readFuseFile(fs, input), Uint8Array.of(97, 255));
  }
  const argumentValues = createCommandArguments([shellValueFromBytes(Uint8Array.of(...bytes("if="), 255)), "status=none"]);
  assert.deepEqual(await run(argumentValues.args, undefined, { fs, argumentValues }, { maxArgumentBytes: 15 }),
    { exitCode: 0, stdout: Uint8Array.of(97, 255), stderr: "" });
  assert.deepEqual(await run(argumentValues.args, undefined, { fs, argumentValues }, { maxArgumentBytes: 14 }),
    { exitCode: 1, stdout: bytes(""), stderr: "dd: argument limit exceeded\n" });
});

test("dd reports raw operand bytes and refuses NUL before opening files", async () => {
  for (const [raw, stderr] of [
    [Uint8Array.of(255), "dd: unrecognized operand ''$'\\377'\nTry 'dd --help' for more information.\n"],
    [Uint8Array.of(...bytes("of="), 255, 0), "dd: NUL is not supported in arguments\n"],
  ] as const) {
    const argumentValues = createCommandArguments([shellValueFromBytes(raw)]);
    const result = await run(argumentValues.args, undefined, { argumentValues }, {
      openFile: async () => { throw new Error("must not open files"); },
    });
    assert.deepEqual(result, { exitCode: 1, stdout: bytes(""), stderr });
  }
});
