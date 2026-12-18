import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createGzipCommand } from "../src/commands/gzip/index.js";

for (const flag of ["-dc", "-t"]) test(`bundled gzip ${flag} reads symlinks without replacing files`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const member = Buffer.from("1f8b0800000000000003cb48cdc9c9e7020020303a3606000000", "hex");
  await writeFuseFile(fs, "/target", member);
  await symlinkFusePath(fs, "target", "/link");
  let stdout = "", stderr = "";
  const result = await createGzipCommand().execute({
    command: "gzip", args: [flag, "/link"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, flag === "-t" ? "" : "hello\n");
  assert.equal(stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/target")), member);
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
});
