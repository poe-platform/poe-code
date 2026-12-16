import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createCsplitCommand, evalSyncCsplit } from "./index.js";

for (const options of [[], ["-k"], ["--keep-files"]]) {
  test(`sync fallback leaves no outputs before a failing second write: ${options}`, () => {
    const files = new Map<string, Uint8Array>();
    const result = evalSyncCsplit(Buffer.from("a\nb\n"), [...options, "-", "2"], undefined, (name, bytes) => {
      if (name === "xx01") return false;
      files.set(name, bytes);
      return true;
    });
    assert.equal(result, undefined);
    assert.equal(files.size, 0, "fallback must not leave output files behind");
  });

  test(`regular command handles a second output failure: ${options}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/xx01");
    let stdout = "";
    let stderr = "";
    const result = await createCsplitCommand().execute({
      command: "csplit", args: [...options, "-", "2"], cwd: "/", env: {}, fs,
      stdin: toByteSource("a\nb\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "2\n");
    assert.ok(stderr.includes("unsafe output file 'xx01'"), stderr);
    assert.equal((await statFusePath(fs, "/xx01")).type, "directory");
    if (options.length) assert.deepEqual(await readFuseFile(fs, "/xx00"), Uint8Array.of(97, 10));
    else await assert.rejects(statFusePath(fs, "/xx00"), error => error instanceof FsError && error.code === "ENOENT");
  });
}

test("sync information requests remain available", () => {
  assert.equal(evalSyncCsplit(undefined, ["--version"]), "csplit (virtual-bash)\n");
  assert.ok(evalSyncCsplit(undefined, ["--help"])?.startsWith("Usage: csplit "));
});
