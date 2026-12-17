import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createSha512sumCommand } from "./index.js";

const hash = "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e";

// GNU coreutils digest.c selects one untagged format for each manifest.
for (const [name, records, stdout, stderr, exitCode] of [
  ["reversed preserves leading space and star", [`${hash} first`, `${hash}  second`, `${hash} *second`], "first: OK\n second: OK\n*second: OK\n", "", 0],
  ["standard accepts text and binary markers", [`${hash}  first`, `${hash} *first`], "first: OK\nfirst: OK\n", "", 0],
  ["standard rejects a later reversed record", [`${hash}  first`, `${hash} first`], "first: OK\n", "sha512sum: WARNING: 1 line is improperly formatted\n", 1],
] as const) {
  test(`sha512sum manifest: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const filename of ["first", " second", "*second"]) await writeFuseFile(fs, `/${filename}`, new Uint8Array());
    await writeFuseFile(fs, "/second", new TextEncoder().encode("wrong file"));
    let actualStdout = "", actualStderr = "";
    const result = await createSha512sumCommand().execute({
      command: "sha512sum", args: ["--check", "--strict"], cwd: "/", env: {}, fs,
      stdin: toByteSource(records.join("\n") + "\n"),
      stdout: { async write(bytes) { actualStdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { actualStderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ stdout: actualStdout, stderr: actualStderr, exitCode: result.exitCode }, { stdout, stderr, exitCode });
  });
}
