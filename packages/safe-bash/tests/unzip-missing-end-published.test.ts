import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createUnzipCommand } from "../src/commands/unzip/index.js";

test("bundled unzip returns Info-ZIP status 9 for a missing end record", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a.zip", Buffer.from("PK\x03\x04"));
    let stdout = "", stderr = "";
    const result = await createUnzipCommand().execute({
      command: "unzip", args: ["-p", "a.zip"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 9, stdout: "",
      stderr: "[a.zip]\n"
        + "  End-of-central-directory signature not found.  Either this file is not\n"
        + "  a zipfile, or it constitutes one disk of a multi-part archive.  In the\n"
        + "  latter case the central directory and zipfile comment will be found on\n"
        + "  the last disk(s) of this archive.\n",
    });
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["a.zip"]);
  } finally { await fs.destroy(); }
});
