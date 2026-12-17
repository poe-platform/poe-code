import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(input: Uint8Array, args: string[] = [], failAt = Infinity) {
  const chunks: Uint8Array[] = [];
  const sizes: number[] = [];
  let stderr = "";
  const result = await createXxdCommand().execute({
    command: "xxd", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      for (let start = 0; start < input.length; start += 8192) yield input.subarray(start, start + 8192);
    })(),
    stdout: { async write(bytes) {
      sizes.push(bytes.length);
      if (sizes.length === failAt) throw new Error("sink failed");
      // Retain the actual sink-owned bytes to detect reuse across writes.
      chunks.push(bytes);
    } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, bytes: Buffer.concat(chunks), sizes, stderr };
}

for (const length of [0, 15, 16, 17, 3856, 3872, 3888, 8191, 8192, 8193, 16400]) {
  test(`default byte batches preserve generic output and writes for ${length} bytes`, async () => {
    const input = Uint8Array.from({ length }, (_, i) => i % 255 + 1);
    for (const args of [[], ["-u"], ["-d"], ["-o", "4294967280"], ["-d", "-o", "99999984"], ["-E"]]) {
      const actual = await run(input, args);
      const generic = await run(input, [...args, "-a"]);
      assert.equal(actual.exitCode, 0, actual.stderr);
      assert.deepEqual(actual.bytes, generic.bytes);
      assert.deepEqual(actual.sizes, generic.sizes);
      assert.equal(actual.sizes[0], length ? actual.bytes.subarray(0, actual.bytes.indexOf(10) + 1).length : undefined);
      assert.equal(actual.sizes.slice(1).every(size => size <= 16460), true);
    }
  });
}

for (const failAt of [1, 2, 3]) {
  test(`default byte batches stop after sink failure on write ${failAt}`, async () => {
    const input = new Uint8Array(16400).fill(65);
    const actual = await run(input, [], failAt);
    const generic = await run(input, ["-a"], failAt);
    assert.notEqual(actual.exitCode, 0);
    assert.notEqual(actual.stderr, "");
    assert.equal(actual.sizes.length, failAt);
    assert.deepEqual(actual.bytes, generic.bytes);
    assert.deepEqual(actual.sizes, generic.sizes);
  });
}
