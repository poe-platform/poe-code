import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";

// dos2unix 7.5.8 common.c preserves stat's whole seconds, discarding nanoseconds.
// Negative fractions therefore belong to the preceding second, just as in POSIX stat.
for (const direction of ["dos2unix", "unix2dos"] as const) {
  for (const mode of ["old", "new", "follow", "replace"] as const) {
    for (const [timestamp, expected] of [
      [-1_500_000_000n, -2_000_000_000n], [-1n, -1_000_000_000n],
      [-2_000_000_000n, -2_000_000_000n], [0n, 0n],
      [1_500_000_000n, 1_000_000_000n], [2_000_000_000n, 2_000_000_000n],
    ] as const) {
      test(`${direction} -k preserves whole seconds: ${mode}, ${timestamp}ns`, async context => {
        const fs = createMemoryFuseFileSystem();
        context.after(() => fs.destroy());
        const input = "a\nb\r\nc\r";
        const output = direction === "unix2dos" ? "a\r\nb\r\nc\r" : "a\nb\nc\r";
        await writeFuseFile(fs, "/input", Buffer.from(input), { mode: 0o764 });
        // Distinct dates also catch accidentally using the same field for both.
        await setattrFusePath(fs, "/input", { atimeNs: timestamp, mtimeNs: timestamp - 3_000_000_000n });
        if (mode === "follow" || mode === "replace") await symlinkFusePath(fs, "input", "/link");
        const args = mode === "old" ? ["input"] : mode === "new" ? ["-n", "input", "output"]
          : [mode === "follow" ? "-F" : "-R", "link"];
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        let reserved = 0;
        const result = await createLineEndingExecutor(direction, {})({
          command: direction, args: ["-q", "-k", ...args], fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        });
        assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
          exitCode: 0, stdout: "", stderr: "",
        });
        assert.equal(reserved, 0);
        const path = mode === "new" ? "/output" : mode === "replace" ? "/link" : "/input";
        const stat = await statFusePath(fs, path);
        assert.equal(stat.atimeNs, expected);
        assert.equal(stat.mtimeNs, expected - 3_000_000_000n);
        assert.equal(stat.mode! & 0o777, mode === "new" ? 0o744 : 0o764);
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), output);
        if (mode === "new" || mode === "replace") {
          assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
          assert.equal((await statFusePath(fs, "/input")).mtimeNs, timestamp - 3_000_000_000n);
        }
        if (mode === "follow") assert.equal(await readlinkFusePath(fs, "/link"), "input");
        if (mode === "replace") assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "file");
      });
    }
  }
}
