import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createDuCommand } from "../../src/commands/du/index.js";

test("bundled du honors NUL-terminated exclusion patterns through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  shell.register(createDuCommand());
  try {
    await mkdirFusePath(fs, "/proc/self/fd", { recursive: true });
    await writeFuseFile(fs, "/proc/self/fd/3", new Uint8Array(17));
    await writeFuseFile(fs, "/proc/self/fd/4", new Uint8Array(513));
    for (const nextRecord of ["", "/proc/self/fd/4\n"]) {
      const bytes = Buffer.from(`/proc/self/fd/3\0ignored\n${nextRecord}`);
      await writeFuseFile(fs, "/proc/self/fd/5", bytes);
      for (const source of ["/proc/self/fd/5", "-"]) {
        for (const chunkSize of [1, 8]) {
          for (const nullOutput of [false, true]) {
            const stdin = { async *[Symbol.asyncIterator]() {
              assert.equal(source, "-");
              for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
            } };
            const result = await shell.exec(`du -b -L -c ${nullOutput ? "-0" : ""} -X ${source} /proc/self/fd/3 /proc/self/fd/4`, { stdin });
            assert.equal(result.exitCode, 0);
            assert.equal(result.stderr, "");
            const expected = nextRecord ? "0\ttotal\n" : "513\t/proc/self/fd/4\n513\ttotal\n";
            assert.equal(result.stdout, nullOutput ? expected.replaceAll("\n", "\0") : expected);
          }
        }
      }
    }
  } finally { await shell.dispose(); }
});
