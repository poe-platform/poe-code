import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "../src/commands/ls/index.js";

test("bundled ls honors its owning budget for explicit files and directory listings", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["a", "b", "z"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  for (const args of [["-C", "/d/a", "/d/b", "/d/z"], ["-C", "/d"]]) {
    for (const rejectAt of [1, 10, Infinity]) {
      const reason = { rejectAt };
      let checks = 0, stdout = "", stderr = "";
      const execute = async () => createLsCommand().execute({
        command: "ls", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { if (++checks === rejectAt) throw reason; },
      });
      if (rejectAt === Infinity) {
        assert.equal((await execute()).exitCode, 0);
        assert.ok(checks > 10);
        assert.equal(stdout, args.length === 2 ? "a  b  z\n" : "/d/a  /d/b  /d/z\n");
      } else {
        await assert.rejects(execute, error => error === reason);
        assert.equal(checks, rejectAt);
        assert.equal(stdout, "");
      }
      assert.equal(stderr, "");
    }
  }
});
