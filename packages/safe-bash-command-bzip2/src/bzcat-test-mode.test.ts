import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBzcatCommand } from "./index.js";
import { chunks, run } from "./helpers.js";

for (const flag of ["-t", "--test"]) {
  test(`bzcat ${flag} rejects named files before touching input or the filesystem`, async () => {
    const encoded = await run("bzip2", ["-c"], chunks(Buffer.from("hello\n")));
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/a.bz2", encoded.stdout);
    let reads = 0;
    const fs = new Proxy(memory, {
      get(target, property, receiver) {
        reads++;
        return Reflect.get(target, property, receiver);
      },
    });
    async function* stdin() {
      reads++;
      yield encoded.stdout;
    }
    for (const operands of [["/a.bz2"], ["/missing.bz2"], ["-", "/a.bz2"]]) {
      const result = await run("bzcat", [flag, ...operands], stdin(), { fs });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "bzcat: -c and -t cannot be used together.\n");
      assert.equal(result.stdout.length, 0);
      assert.equal(reads, 0);
    }
  });
}

test("bzcat stdin testing keeps a cumulative decoded limit across members", async () => {
  const input = Buffer.from("hello\n");
  const encoded = await run("bzip2", ["-c"], chunks(input));
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  for (const count of [1, 2]) {
    const stderr: Uint8Array[] = [];
    const result = await createBzcatCommand({ maxDecodedBytes: input.length }).execute({
      command: "bzcat", args: ["-t"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: chunks(...Array.from({ length: count }, () => encoded.stdout)),
      signal: new AbortController().signal,
      stdout: { async write() { assert.fail("test mode must not emit decoded bytes"); } },
      stderr: { async write(bytes) { stderr.push(bytes); } },
    });
    assert.equal(result.exitCode, count === 1 ? 0 : 1, Buffer.concat(stderr).toString());
    if (count === 2) assert.match(Buffer.concat(stderr).toString(), /decoded.*limit/i);
  }
});
