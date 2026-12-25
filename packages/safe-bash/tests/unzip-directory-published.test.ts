import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createUnzipCommand } from "../src/commands/unzip/index.js";

// Recorded Info-ZIP 6.00: two deflated members, no comments or extra fields.
test("bundled unzip reports the retained central directory without extracting", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive.zip", Buffer.from("UEsDBBQAAAAIAAAAIVBjGQ7jHwAAAB0AAAAJAAAAbm90ZXMudHh0C8nMq1RILE3JzFdIzEtRyMxNTE9VSCrNS8lJ1eMCAFBLAwQUAAAACAAAACFQ4s2hkUgAAABNAAAACQAAAGltYWdlLnBuZ+sM8HPn5ZLiYmBg4PX0cAkC0kwgzAEi/16ZVQykRDxdHEMq5iT/OH/gAMMhnv///6czMMi9Z/mz+MSW70B5Bk9XP5d1TglNAFBLAQIUAxQAAAAIAAAAIVBjGQ7jHwAAAB0AAAAJAAAAAAAAAAAAAACkgQAAAABub3Rlcy50eHRQSwECFAMUAAAACAAAACFQ4s2hkUgAAABNAAAACQAAAAAAAAAAAAAApIFGAAAAaW1hZ2UucG5nUEsFBgAAAAACAAIAbgAAALUAAAAAAA==", "base64"));
    let stdout = "", stderr = "";
    const result = await createUnzipCommand().execute({
      command: "unzip", args: ["-Zv", "archive.zip"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.ok(stdout.includes("There is no zipfile comment."));
    assert.ok(stdout.includes("Actual end-cent-dir record offset:           291 (0000000000000123h)"));
    assert.ok(stdout.includes("The central directory is 110 (000000000000006Eh) bytes long"));
    assert.ok(stdout.includes("is 181 (00000000000000B5h)."));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["archive.zip"]);
  } finally { await fs.destroy(); }
});

test("bundled unzip warns about corrected offsets without contaminating member output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const original = Buffer.from("UEsDBBQAAAAAAFePmF0gMDo2BgAAAAYAAAABAAAAYWhlbGxvClBLAQIUAxQAAAAAAFePmF0gMDo2BgAAAAYAAAABAAAAAAAAAAAAAACAAQAAAABhUEsFBgAAAAABAAEALwAAACUAAAAAAA==", "base64");
    await writeFuseFile(fs, "/input.zip", Buffer.concat([Buffer.from("PREFIX"), original]));
    let stdout = "", stderr = "";
    const result = await createUnzipCommand().execute({
      command: "unzip", args: ["-p", "input.zip"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1, stdout: "hello\n",
      stderr: "warning [input.zip]:  6 extra bytes at beginning or within zipfile\n  (attempting to process anyway)\n",
    });
  } finally { await fs.destroy(); }
});
