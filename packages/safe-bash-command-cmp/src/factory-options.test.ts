import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCmpCommand } from "./index.js";

for (const scenario of [
  { name: "zero", initial: 4, mutation: 0, verbose: false, maxChunkBytes: 4 },
  { name: "larger verbose block", initial: 4, mutation: 8, verbose: true, maxChunkBytes: 4 },
  { name: "infinite block", initial: 4, mutation: Infinity, verbose: false, maxChunkBytes: 4 },
  { name: "omitted override", initial: undefined, mutation: 8, verbose: true, maxChunkBytes: 4 },
  { name: "independent producer limit", initial: 4, mutation: 8, verbose: true, maxChunkBytes: 1 },
]) {
  test(`factory retains its comparison profile after mutation to ${scenario.name}`, async () => {
    const options: { comparisonBlockBytes?: number; limits: { maxChunkBytes: number } } = {
      limits: { maxChunkBytes: scenario.maxChunkBytes },
    };
    if (scenario.initial !== undefined) options.comparisonBlockBytes = scenario.initial;
    const command = createCmpCommand(options);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", Buffer.from("aaaaa"));
    await writeFuseFile(fs, "/right", Buffer.from("baaaa"));
    const execute = async () => {
      const reads: number[] = [], allocations: number[] = [];
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const OriginalUint8Array = Uint8Array;
      globalThis.Uint8Array = new Proxy(OriginalUint8Array, {
        construct(target, args) {
          if (typeof args[0] === "number") allocations.push(args[0]);
          return Reflect.construct(target, args);
        },
      });
      try {
        const result = await command.execute({
          command: "cmp", args: [...(scenario.verbose ? ["-l"] : []), "left", "right"],
          cwd: "/", env: { LC_ALL: "C" }, signal: new AbortController().signal,
          stdin: toByteSource(new Uint8Array()),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          fs: {
            ...fs,
            async getattr(...args: Parameters<typeof fs.getattr>) {
              return { ...await fs.getattr(...args), ioBlockSize: scenario.initial === undefined ? 4n : 8n };
            },
            async read(...args: Parameters<typeof fs.read>) {
              reads.push(args[3]);
              return fs.read(...args);
            },
          },
        });
        return {
          exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(), reads, allocations,
        };
      } finally {
        globalThis.Uint8Array = OriginalUint8Array;
      }
    };
    const original = await execute();
    assert.equal(original.exitCode, scenario.verbose ? 0 : 1);
    assert.equal(original.stdout, scenario.verbose ? "1 141 142\n" : "left right differ: char 1, line 1\n");
    assert.equal(original.stderr, "");
    assert.ok(original.reads.length > 0);
    assert.ok(original.reads.every(size => size > 0 && size <= scenario.maxChunkBytes));
    assert.ok(original.allocations.includes(4));

    options.comparisonBlockBytes = scenario.mutation;
    const mutated = await execute();
    assert.ok(mutated.allocations.every(Number.isSafeInteger), "invalid sizes must never reach the allocator");
    assert.deepEqual(mutated, original, "status, output, read sizing and allocations must retain the creation profile");
  });
}
