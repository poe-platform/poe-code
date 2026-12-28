import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRevCommand } from "./index.js";

// Recorded util-linux 2.42 behavior: directory reads are fatal; open failures
// such as missing files allow later operands. No native executable is needed.
for (const locale of ["C", "C.UTF-8"]) {
  for (const zero of [false, true]) {
    for (const operands of [
      ["a", "directory", "b"],
      ["directory", "a"],
      ["a", "directory"],
      ["a", "missing", "b"],
    ]) {
      test(`rev read failure: ${locale}, zero=${zero}, ${operands.join(" ")}`, async () => {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/a", new TextEncoder().encode("ABC\n"));
        await mkdirFusePath(fs, "/directory");
        await writeFuseFile(fs, "/b", new TextEncoder().encode("DEF\n"));
        const values = createCommandArguments([...(zero ? ["-0"] : []), ...operands]);
        let stdout = "", stderr = "";
        const result = await createRevCommand().execute({
          command: "rev", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: locale }, fs,
          stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const missing = operands.includes("missing");
        const expected = operands[0] === "directory" ? "" : zero ? "\nCBA" : "CBA\n";
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, expected + (missing ? zero ? "\nFED" : "FED\n" : ""));
        if (missing) assert.match(stderr, /ENOENT:.*missing/);
        else assert.equal(stderr, "rev: fgetwc() failed: Is a directory\n");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a")), "ABC\n");
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/b")), "DEF\n");
      });
    }
  }
}
