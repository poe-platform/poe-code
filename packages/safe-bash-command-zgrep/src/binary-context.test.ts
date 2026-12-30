import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { gzipSync } from "node:zlib";
import { createZgrepCommand } from "./index.js";

// Recorded GNU grep 3.11, LC_ALL=C: supply the second chunk only after
// --line-buffered has written hit\n. NUL terminates the owed context record.
for (const compressed of [false, true]) {
  for (const option of ["-A1", "-C1"]) {
    for (const [tail, expected] of [
      ["last\0", "hit\nlast\n"],
      ["last\0after\n", "hit\nlast\n"],
      ["last\0after\nnext\n", "hit\nlast\n"],
      ["last\n", "hit\nlast\n"],
      ["\0", "hit\n\n"],
    ] as const) test(`zgrep ${option} keeps late binary context ${JSON.stringify(tail)}, compressed=${compressed}`, { timeout: 5000 }, async () => {
      const fs = createMemoryFuseFileSystem();
      const signal = AbortSignal.timeout(3000);
      let stdout = "", stderr = "", closed = false;
      let release!: () => void;
      const firstOutput = new Promise<void>((resolve, reject) => {
        release = resolve;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      const stdin = (async function* () {
        try {
          yield compressed ? gzipSync("hit\n") : Buffer.from("hit\n");
          await firstOutput;
          assert.equal(stdout, "hit\n");
          yield compressed ? gzipSync(tail) : Buffer.from(tail);
        } finally { closed = true; }
      })();
      try {
        const result = await createZgrepCommand().execute({
          command: "zgrep", args: ["--line-buffered", option, "hit", "-"], cwd: "/", env: { LC_ALL: "C" }, fs, stdin, signal,
          stdout: { async write(bytes) {
            stdout += Buffer.from(bytes).toString();
            if (stdout === "hit\n") release();
          } },
          stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
        });
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr, closed }, { exitCode: 0, stdout: expected, stderr: "", closed: true });
      } finally {
        await stdin.return();
        await fs.destroy();
      }
    });
  }
}
