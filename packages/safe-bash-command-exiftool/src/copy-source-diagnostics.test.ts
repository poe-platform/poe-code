import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";

// Recorded ExifTool 13.59: a 6x6 red PNG, with an empty or missing copy source.
const target = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000006000000060103000000da027d0b00000003504c5445ff000019e209370000000249444154789c62a4912b00000009494441546360400000000c00012e2310020000000049454e44ae426082", "hex"));

for (const source of ["empty.png", "missing.png"]) test(`tagsFromFile ${source} reports the source and preserves all files`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/b.png", target);
  if (source === "empty.png") await writeFuseFile(fs, "/empty.png", new Uint8Array());
  const before = await readFuseDirectory(fs, "/");
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({
    command: "exiftool", args: ["-tagsFromFile", source, "b.png"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, source === "empty.png" ? {
    exitCode: 0,
    stdout: "    0 image files updated\n    1 image files unchanged\n",
    stderr: "Warning: File is empty - empty.png\nWarning: No writable tags set from empty.png\n",
  } : {
    exitCode: 1, stdout: "", stderr: "File 'missing.png' does not exist for -tagsFromFile option\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/b.png"), target);
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  if (source === "empty.png") assert.deepEqual(await readFuseFile(fs, "/empty.png"), new Uint8Array());
});
