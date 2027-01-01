import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du trims exclusion-file whitespace through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(duCommands());
  try {
    await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
    await writeFuseFile(fs, "/proc/self/fd/3", new Uint8Array(17));
    await writeFuseFile(fs, "/proc/self/fd/4", new Uint8Array(513));
    for (const suffix of ["\r\n", " \t"]) {
      const input = Buffer.from(`/proc/self/fd/3${suffix}`), original = Buffer.from(input);
      await writeFuseFile(fs, "/proc/self/fd/5", input);
      for (const source of ["/proc/self/fd/5", "-"]) {
        for (const nullOutput of [false, true]) {
          const stdin = { async *[Symbol.asyncIterator]() {
            assert.equal(source, "-");
            for (let offset = 0; offset < input.length; offset++) yield input.subarray(offset, offset + 1);
          } };
          const result = await shell.exec(`du -b -L -c ${nullOutput ? "-0" : ""} -X ${source} /proc/self/fd/3 /proc/self/fd/4`, { stdin });
          const expected = "513\t/proc/self/fd/4\n513\ttotal\n";
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, nullOutput ? expected.replaceAll("\n", "\0") : expected);
          assert.deepEqual(input, original);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/proc/self/fd/5")), original);
          assert.deepEqual(await readFuseFile(fs, "/proc/self/fd/3"), new Uint8Array(17));
          assert.deepEqual(await readFuseFile(fs, "/proc/self/fd/4"), new Uint8Array(513));
        }
      }
    }
  } finally { await shell.dispose(); }
});
