import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import cases from "./context-separator-cases.json" with { type: "json" };

// Recorded GNU grep 3.11 bytes in the C locale. Group separators end in LF,
// independently of -z record terminators and -Z filename separators.
for (const row of cases) for (const chunkSize of [1, 4096]) {
  test(`grep context separators ${JSON.stringify(row.args)}, chunk ${chunkSize}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const stdout: Buffer[] = [], stderr: Buffer[] = [];
      const input = Buffer.from(row.input);
      const chunk = Buffer.alloc(chunkSize);
      const values = createCommandArguments(row.args);
      let reserved = 0;
      const result = await createGrepCommand().execute({
        command: "grep", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TERM: "xterm" }, fs,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += chunkSize) {
            const length = input.copy(chunk, 0, offset, offset + chunkSize);
            yield chunk.subarray(0, length);
          }
        })(),
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
        signal: new AbortController().signal,
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.equal(reserved, 0);
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(stderr), Buffer.alloc(0));
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(row.stdout));
    } finally {
      await fs.destroy();
    }
  });
}
