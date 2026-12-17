import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createSha256sumCommand } from "./index.js";

const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

// GNU coreutils 9.5 digest.c selects one untagged format for each manifest.
for (const [name, records, stdout, stderr, exitCode] of [
  ["reversed preserves leading space and star", [`${hash} first`, `${hash}  second`, `${hash} *second`], "first: OK\n second: OK\n*second: OK\n", "", 0],
  ["standard accepts text and binary markers", [`${hash}  first`, `${hash} *first`], "first: OK\nfirst: OK\n", "", 0],
  ["standard rejects a later reversed record", [`${hash}  first`, `${hash} first`], "first: OK\n", "sha256sum: WARNING: 1 line is improperly formatted\n", 1],
] as const) {
  test(`sha256sum manifest: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const filename of ["first", " second", "*second"]) await writeFuseFile(fs, `/${filename}`, new Uint8Array());
    await writeFuseFile(fs, "/second", new TextEncoder().encode("wrong file"));
    let actualStdout = "", actualStderr = "";
    const result = await createSha256sumCommand().execute({
      command: "sha256sum", args: ["--check", "--strict"], cwd: "/", env: {}, fs,
      stdin: toByteSource(records.join("\n") + "\n"),
      stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { actualStderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ stdout: actualStdout, stderr: actualStderr, exitCode: result.exitCode }, { stdout, stderr, exitCode });
  });
}
