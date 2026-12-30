import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { createZcmpCommand } from "./dist/index.js";

// Recorded GNU gzip 1.12: explicit inputs open before single-file suffix validation.
for (const flags of [[], ["-s"], ["--silent"], ["--quiet"], ["-s", "-n0"]]) {
  for (const name of ["missing", "dangling", "missing.gz", "plain"]) {
    test(`single input opening precedes suffix handling: ${[...flags, name].join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem(), cleanups = [];
      let stdout = "", stderr = "", reads = 0, stages = 0;
      const limited = { ...fs,
        read(...args) { reads++; return fs.read(...args); },
        createAnonymous(...args) { stages++; return fs.createAnonymous(...args); },
      };
      try {
        await writeFuseFile(fs, "/plain", new TextEncoder().encode("hit\n"));
        await symlinkFusePath(fs, "absent", "/dangling");
        const result = await createZcmpCommand().execute({
          command: "zcmp", args: [...flags, name], fs: limited, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          registerCleanup(fn) { cleanups.push(fn); },
        });
        assert.equal(result.exitCode, 2);
        assert.equal(stdout, "");
        assert.equal(reads, 0, "opening explicit inputs must not read payloads");
        assert.equal(stages, 0, "opening explicit inputs must not stage payloads");
        if (name === "plain") assert.match(stderr, /unknown compressed file extension/);
        else {
          assert.match(stderr, /ENOENT/);
          assert.ok(stderr.includes(name), stderr);
        }
      } finally {
        for (const cleanup of cleanups) await cleanup();
        await fs.destroy();
      }
    });
  }
}
