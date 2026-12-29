import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { linkFusePath, mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createZlessCommand } from "./index.js";

// GNU zless / less 590 register each named file once, before decoding.
for (const [files, expected] of [
  [["a", "a"], "A\n"],
  [["a", "b", "a"], "A\nB\n"],
  [["a", "./a", "dir/../a", "/a"], "A\n"],
  [["a", "twin", "a"], "A\nA\n"],
  [["a", "-", "a", "-", "b"], "A\nS\nB\n"],
  [["a", "latest"], "A\n"],
  [["latest", "b", "a"], "A\nB\n"],
  [["other", "chain", "a"], "A\n"],
  [["logs/a", "real/a"], "A\n"],
  [["a", "hard"], "A\nA\n"],
] satisfies [string[], string][]) {
  for (const maxDecodedBytes of [Infinity, expected.length]) {
    for (const flags of [[], ["-N"]]) {
      test(`zless registers ${[...flags, ...files].join(" ")} within ${maxDecodedBytes} decoded bytes`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const inputs = { a: gzipSync("A\n"), b: gzipSync("B\n"), twin: gzipSync("A\n") };
        for (const [file, bytes] of Object.entries(inputs)) await writeFuseFile(fs, "/" + file, bytes);
        await mkdirFusePath(fs, "/real");
        await writeFuseFile(fs, "/real/a", inputs.a);
        for (const [link, target] of Object.entries({ latest: "a", other: "a", chain: "latest", logs: "real" })) {
          await symlinkFusePath(fs, target, "/" + link);
        }
        await linkFusePath(fs, "/a", "/hard");
        const stdin = toByteSource(gzipSync("S\n"));
        const iterations = t.mock.method(stdin, Symbol.asyncIterator);
        let stdout = "", stderr = "", liveBytes = 0;
        const result = await createZlessCommand({ maxDecodedBytes }).execute({
          command: "zless", args: [...flags, ...files], cwd: "/", env: {}, fs,
          signal: new AbortController().signal, stdin,
          memoryBudget: { reserve(bytes) { liveBytes += bytes; return () => { liveBytes -= bytes; }; } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, {
          exitCode: 0, stdout: flags.length ? expected.replace(/[^\n]+/gu, "     1  $&") : expected, stderr: "",
        });
        assert.equal(iterations.mock.callCount(), files.includes("-") ? 1 : 0);
        assert.equal(liveBytes, 0);
        for (const [file, bytes] of Object.entries(inputs)) assert.deepEqual(await readFuseFile(fs, "/" + file), new Uint8Array(bytes));
      });
    }
  }
}
