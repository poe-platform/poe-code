import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { type ByteSource } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// GNU diffutils 3.12 derives the offset width from the original integer limit,
// narrowed only by known regular-file lengths, even for tiny stream inputs.
for (const [limit, width] of [["9007199254740991", 16], ["9007199254740992", 16], ["9223372036854775807", 19]] as const) {
  for (const mode of ["-l", "-lb"]) {
    for (const regular of [false, true]) {
      test(`${mode} -n${limit} retains the offset width: regular=${regular}`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/left", Buffer.from("a"));
        let references = 0, opens = 0, releases = 0, fileReads = 0, fileBytes = 0, stdinReads = 0;
        const fs = { ...memory,
          async lookup(...args: Parameters<typeof memory.lookup>) { const entry = await memory.lookup(...args); references++; return entry; },
          async forget(...args: Parameters<typeof memory.forget>) { references -= args[1]; return memory.forget(...args); },
          async getattr(...args: Parameters<typeof memory.getattr>) {
            const stat = await memory.getattr(...args);
            return regular ? stat : { ...stat, type: "character" as const };
          },
          async fileInfo() { return { seekable: false }; },
          async open(...args: Parameters<typeof memory.open>) { opens++; return memory.open(...args); },
          async release(...args: Parameters<typeof memory.release>) { releases++; return memory.release(...args); },
          async read(...args: Parameters<typeof memory.read>) {
            assert.ok(++fileReads <= 2, "one payload read and one EOF probe");
            assert.ok(args[3] <= 65536, "comparison reads stay bounded");
            const bytes = await memory.read(...args);
            fileBytes += bytes.length;
            return bytes;
          },
        };
        const stdin: ByteSource = { [Symbol.asyncIterator]() { return {
          async next() {
            assert.ok(++stdinReads <= 2, "one payload read and one EOF probe");
            return stdinReads === 1 ? { done: false, value: Buffer.from("b") } : { done: true, value: undefined };
          },
        }; } };
        try {
          assert.deepEqual(await run([mode, `-n${limit}`, "left", "-"], undefined, undefined, { fs, stdin,
            inputBudget: { maxBytes: 2, check(bytes) { assert.ok(bytes <= 2); } },
          }), {
            exitCode: 1,
            stdout: " ".repeat((regular ? 1 : width) - 1) + (mode === "-lb" ? "1 141 a    142 b\n" : "1 141 142\n"),
            stderr: "",
          });
          assert.equal(fileBytes, 1);
          assert.equal(fileReads, 2);
          assert.equal(stdinReads, 2);
          assert.equal(opens, 1);
          assert.equal(releases, opens);
          assert.equal(references, 0);
        } finally { await memory.destroy(); }
      });
    }
  }
}
