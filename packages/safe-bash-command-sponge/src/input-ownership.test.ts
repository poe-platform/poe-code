import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSpongeCommand } from "./index.js";

const inputs = [
  {
    name: "reused chunk buffer",
    async *source() {
      const bytes = Uint8Array.of(65);
      yield bytes;
      bytes[0] = 66;
      yield bytes;
      bytes[0] = 67;
    },
    expected: Uint8Array.of(65, 66),
  },
  {
    name: "single chunk mutated at EOF",
    async *source() {
      const bytes = Uint8Array.of(65);
      yield bytes;
      bytes[0] = 66;
    },
    expected: Uint8Array.of(65),
  },
  {
    name: "independent chunks",
    async *source() {
      yield Uint8Array.of(65);
      yield Uint8Array.of(66);
    },
    expected: Uint8Array.of(65, 66),
  },
  {
    name: "reused binary subarray",
    async *source() {
      const bytes = Uint8Array.of(99, 0, 255, 99);
      yield bytes.subarray(1, 3);
      bytes.set([128, 10], 1);
      yield bytes.subarray(1, 3);
      bytes.fill(42);
    },
    expected: Uint8Array.of(0, 255, 128, 10),
  },
];

for (const input of inputs) {
  for (const args of [[], ["output"]]) {
    test(`sponge preserves ${input.name} for ${args.length ? "a file" : "stdout"}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const original = Uint8Array.of(79, 76, 68);
      await writeFuseFile(fs, "/output", original);
      const output: number[] = [];
      let ended = false;
      const result = await createSpongeCommand({ maxBufferedBytes: input.expected.length }).execute({
        command: "sponge", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          yield* input.source();
          assert.deepEqual(await readFuseFile(fs, "/output"), original);
          ended = true;
        })(),
        stdout: { async write(bytes) { assert.ok(ended); output.push(...bytes); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.ok(ended);
      assert.deepEqual(Uint8Array.from(output), args.length ? new Uint8Array() : input.expected);
      assert.deepEqual(await readFuseFile(fs, "/output"), args.length ? input.expected : original);
    });
  }
}
