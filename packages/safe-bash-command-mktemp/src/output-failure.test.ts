import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createMktempCommand } from "./index.js";

// GNU coreutils 9.5 removes the created object when printing its name fails:
// https://github.com/coreutils/coreutils/blob/v9.5/src/mktemp.c#L334-L343
for (const directory of [false, true]) for (const quiet of [false, true]) {
  test(`mktemp cleans up after pathname output fails (directory=${directory}, quiet=${quiet})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const values = createCommandArguments([...(directory ? ["-d"] : []), ...(quiet ? ["-q"] : [])]);
    let attempted = "", stderr = "";
    const result = await createMktempCommand().execute({
      command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) {
        attempted = new TextDecoder().decode(bytes);
        assert.equal((await statFusePath(fs, attempted.trim())).type, directory ? "directory" : "file");
        throw new FsError("EPIPE");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.ok(attempted.startsWith("/tmp/tmp.") && attempted.endsWith("\n"), attempted);
    if (quiet) assert.equal(stderr, "");
    else assert.match(stderr, /EPIPE|[Bb]roken pipe/);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}

for (const dryRun of [false, true]) {
  test(`mktemp output cleanup preserves objects it did not create (dryRun=${dryRun})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const values = createCommandArguments([...(dryRun ? ["-u"] : ["-d"]), "/scratch.XXXXXX"]);
    let foreignPath = "", stderr = "";
    const result = await createMktempCommand().execute({
      command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) {
        const path = new TextDecoder().decode(bytes).trim();
        foreignPath = dryRun ? path : `${path}/foreign`;
        await writeFuseFile(fs, foreignPath, new TextEncoder().encode("keep"));
        throw new FsError("EPIPE");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /EPIPE|[Bb]roken pipe/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, foreignPath)), "keep");
  });
}
