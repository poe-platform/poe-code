import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCsplitCommand } from "./index.js";

for (const pattern of ["/a/-2", "/a/-1"]) {
  for (const keep of [false, true]) {
    test(`${pattern} rejects a boundary before the first line with keep=${keep}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let writes = 0;
      const write = fs.write!;
      fs.write = (...args) => { writes++; return write(...args); };
      const chunks = ["a\n", "b\n", "c\n"].map(line => new TextEncoder().encode(line));
      let reads = 0;
      let returns = 0;
      let stdout = "";
      let stderr = "";
      const result = await createCsplitCommand().execute({
        command: "csplit", args: [...(keep ? ["-k"] : []), "-", pattern],
        cwd: "/", env: { LC_ALL: "C" }, fs, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { return {
          async next() {
            const value = chunks[reads++];
            return value === undefined ? { done: true as const, value } : { done: false as const, value };
          },
          async return() { returns++; return { done: true as const, value: undefined }; },
        }; } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stderr, `csplit: '${pattern}': line number out of range\n`);
      assert.equal(stdout, "0\n");
      assert.equal(reads, 1);
      assert.equal(returns, 1);
      assert.equal(writes, 0);
      if (keep) assert.equal((await readFuseFile(fs, "/xx00")).length, 0);
      else await assert.rejects(readFuseFile(fs, "/xx00"), { code: "ENOENT" });
      await assert.rejects(readFuseFile(fs, "/xx01"), { code: "ENOENT" });
    });
  }
}

for (const bounded of [false, true]) test(`negative boundary rejection does not wait for a gated second chunk with bounded=${bounded}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requested!: () => void;
  const secondRead = new Promise<undefined>(resolve => { requested = () => resolve(undefined); });
  let reads = 0;
  let stderr = "";
  const execution = createCsplitCommand(bounded ? { limits: { maxInputBytes: 2, maxBufferedBytes: 1024 } } : {}).execute({
    command: "csplit", args: ["-k", "-", "/a/-2"], cwd: "/", env: { LC_ALL: "C" },
    fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { return {
      async next() {
        if (++reads === 1) return { done: false as const, value: Uint8Array.of(97, 10) };
        requested();
        await gate;
        return { done: true as const, value: undefined };
      },
    }; } },
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  try {
    const result = await Promise.race([execution, secondRead]);
    assert.ok(result, "underflow requested the gated second chunk");
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, "csplit: '/a/-2': line number out of range\n");
    assert.equal(reads, 1);
    assert.equal((await readFuseFile(fs, "/xx00")).length, 0);
  } finally {
    release();
    await execution;
  }
});

test("/c/-1 splits at the valid preceding line", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  let stderr = "";
  const result = await createCsplitCommand().execute({
    command: "csplit", args: ["-", "/c/-1"], cwd: "/", env: { LC_ALL: "C" },
    fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      for (const line of ["a\n", "b\n", "c\n"]) yield new TextEncoder().encode(line);
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "2\n4\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx00")), "a\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx01")), "b\nc\n");
});
