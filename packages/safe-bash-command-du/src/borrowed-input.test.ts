import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { CommandRegistry, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDuCommand, createDuCommands, duCommands } from "./index.js";

const factories = [
  createDuCommand,
  () => createDuCommands()[0]!,
  () => {
    const commands = new CommandRegistry();
    duCommands().setup({ commands, use() {}, registerFileSystem() {} });
    return commands.get("du")!;
  },
];

for (const [mode, args, input, expected] of [
  ["operands", ["-bc", "--files0-from=-"], "a\0b\0", "3\ta\n5\tb\n8\ttotal\n"],
  ["exclusions", ["-b", "-X", "-", "a", "b"], "a\n", "5\tb\n"],
] as const) {
  for (const storage of ["reused Buffer", "reused Uint8Array", "stable Buffer"] as const) {
    for (const chunkSize of [1, 2, 3, 7, 64]) {
      test(`${mode} retain ${storage} bytes across reads with chunk size ${chunkSize}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const a = Buffer.from("aaa"), b = Buffer.from("bbbbb");
        try {
          await writeFuseFile(fs, "/a", a);
          await writeFuseFile(fs, "/b", b);
          for (const factory of factories) {
            const command = factory(), bytes = Buffer.from(input);
            const scratch = storage === "reused Uint8Array" ? new Uint8Array(chunkSize) : Buffer.alloc(chunkSize);
            const retained: { chunk: Uint8Array; expected: Uint8Array }[] = [];
            const stdin = { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                for (const { chunk, expected } of retained) assert.deepEqual(chunk, expected, "caller bytes changed");
                scratch.fill(0);
                const part = bytes.subarray(offset, offset + chunkSize);
                scratch.set(part);
                const chunk = storage === "stable Buffer" ? Buffer.from(part) : scratch.subarray(0, part.length);
                if (storage !== "stable Buffer") retained.length = 0;
                retained.push({ chunk, expected: storage === "reused Uint8Array" ? new Uint8Array(chunk) : Buffer.from(chunk) });
                yield chunk;
              }
              for (const { chunk, expected } of retained) assert.deepEqual(chunk, expected, "caller bytes changed at EOF");
              // Even a single input chunk must survive the final iterator advance.
              scratch.fill(0);
            } };
            let live = 0;
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const context: CommandContext = {
              command: "du", args, cwd: "/", env: { LC_ALL: "C" }, fs, stdin,
              signal: new AbortController().signal,
              stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
              stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
              memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } },
            };
            assert.deepEqual(await command.execute(context), { exitCode: 0 });
            assert.equal(Buffer.concat(stdout).toString(), expected);
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.equal(live, 0);
            assert.deepEqual(bytes, Buffer.from(input));
            stdout.length = 0;
            assert.deepEqual(await command.execute({ ...context, args: ["-bc", "a", "b"], stdin: toByteSource("") }), { exitCode: 0 });
            assert.equal(Buffer.concat(stdout).toString(), "3\ta\n5\tb\n8\ttotal\n");
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.equal(live, 0);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), a);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), b);
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}
