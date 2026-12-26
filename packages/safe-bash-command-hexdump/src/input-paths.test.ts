import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, shellValueFromBytes } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// hexdump(1): filenames select the input; -s/-n select bytes from that stream.
const excerpt = Buffer.from("00000001  42 43                                             |BC|\n00000003\n").toString("hex");

for (const name of [Buffer.from("é"), Uint8Array.of(255)]) {
  test(`named input preserves path bytes ${Buffer.from(name).toString("hex")}`, async () => {
    const memory = createMemoryFuseFileSystem();
    // The memory provider requires UTF-8; encode its keys to model a byte-capable provider.
    const key = (value: Uint8Array) => Buffer.from(Buffer.from(value).toString("hex"));
    const fs: FuseFileSystem = { ...memory,
      lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
      create: (parent, name, options) => memory.create!(parent, key(name), options),
    };
    await memory.mkdir!(memory.root, key(Buffer.from("café")), 0o755);
    const path = new BytePath(Buffer.concat([Buffer.from("/café/"), name]));
    const input = Uint8Array.of(65, 66, 67, 68);
    await writeFuseFile(fs, path, input);
    for (const operand of [name, path.bytes()]) {
      const argumentValues = createCommandArguments(["-C", "-s1", "-n2", shellValueFromBytes(operand)]);
      assert.deepEqual(await run([], undefined, {}, { fs, cwd: "/café", args: argumentValues.args, argumentValues }), {
        exitCode: 0, stdout: excerpt, stderr: "",
      });
    }
    assert.deepEqual(await readFuseFile(fs, path), input);
    await writeFuseFile(fs, path, Buffer.from('1/1 "%02x"'));
    const argumentValues = createCommandArguments(["-f", shellValueFromBytes(name)]);
    assert.deepEqual(await run([], Buffer.from("AB"), {}, { fs, cwd: "/café", args: argumentValues.args, argumentValues }), {
      exitCode: 0, stdout: Buffer.from("4142").toString("hex"), stderr: "",
    });
  });
}

for (const skip of [0, 1]) for (const type of ["character", "fifo", "socket"] as const) {
  for (const mode of ["read", "denied", "limited"] as const) {
    test(`${type} input respects provider access, byte limits and cleanup: ${mode}, skip=${skip}`, async () => {
      const memory = createMemoryFuseFileSystem();
      const input = Uint8Array.of(65, 66, 67, 68);
      await writeFuseFile(memory, "/input", input);
      const opened: unknown[] = [];
      let reads = 0, releases = 0;
      const fs: FuseFileSystem = { ...memory,
        async lookup(...args) {
          const entry = await memory.lookup(...args);
          return { ...entry, attr: { ...entry.attr, type } };
        },
        async getattr(...args) { return { ...await memory.getattr(...args), type }; },
        async open(ino, options) {
          opened.push(options?.special);
          if (mode === "denied") throw new FsError("EACCES");
          const ordinary = { ...options };
          delete ordinary.special;
          return memory.open(ino, ordinary);
        },
        async openReadRange() { assert.fail("special inputs must be consumed sequentially"); },
        async openSnapshot() { assert.fail("special inputs must not acquire regular snapshots"); },
        async read(...args) { reads++; return memory.read(...args); },
        async release(...args) { releases++; await memory.release(...args); },
        async fileInfo() { return { seekable: false }; },
      };
      const result = await run(["-C", `-s${skip}`, "-n2", "/input"], undefined,
        mode === "limited" ? { limits: { maxInputBytes: 3 } } : {}, { fs });
      const diagnostic = type === "socket" ? "/input: Operation not supported"
        : mode === "denied" ? "/input: Permission denied"
        : skip ? "/input: Illegal seek"
        : mode === "limited" ? "input bytes limit exceeded" : undefined;
      assert.deepEqual(result, diagnostic === undefined
        ? { exitCode: 0, stdout: Buffer.from("00000000  41 42                                             |AB|\n00000002\n").toString("hex"), stderr: "" }
        : { exitCode: 1, stdout: "", stderr: Buffer.from(`hexdump: ${diagnostic}\n`).toString("hex") });
      assert.deepEqual(opened, type === "socket" ? [] : [type]);
      assert.equal(reads, type === "socket" || mode === "denied" || skip ? 0 : 1);
      assert.equal(releases, type === "socket" || mode === "denied" ? 0 : 1);
      assert.deepEqual(await readFuseFile(memory, "/input"), input);
    });
  }
}
