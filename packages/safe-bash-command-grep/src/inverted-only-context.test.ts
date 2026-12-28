import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createGrepCommand } from "./index.js";
import cases from "./inverted-only-context-cases.json" with { type: "json" };

// Recorded GNU grep 3.11 and 3.12 expectations, LC_ALL=C. Native commands
// are never executed here. Group separator termination is tested separately.
for (const fixture of cases) for (const chunkSize of [1, 4096]) {
  test(`inverted only matching context ${fixture.id}, chunks ${chunkSize}: ${fixture.args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input);
    const chunk = Buffer.alloc(chunkSize);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let reserved = 0;
    try {
      const result = await createGrepCommand().execute({
        command: "grep", args: fixture.args, cwd: "/", env: fixture.env, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {
          for (let offset = 0; offset < input.length; offset += chunkSize) {
            const size = Math.min(chunkSize, input.length - offset);
            input.copy(chunk, 0, offset, offset + size);
            yield chunk.subarray(0, size);
          }
        })(),
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, fixture.expected);
    } finally {
      fs.destroy();
      assert.equal(reserved, 0);
    }
  });
}
