import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createExiftoolCommand } from "./command.js";
import { inspectPng } from "./png.js";
import { Resources } from "./resources.js";

// ExifTool 13.59 (2200871d9cef988051d2a99d67df3bda6cbb30a8), recorded output.
const original = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000006000000060103000000da027d0b00000003504c5445ff000019e209370000000249444154789c62a4912b00000009494441546360400000000c00012e2310020000000049454e44ae426082", "hex"));

for (const quiet of [false, true]) test(`multi-input output collision preserves the first copy and originals${quiet ? " in quiet mode" : ""}`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  for (const file of ["a.png", "b.png"]) await writeFuseFile(fs, "/" + file, original);
  const signal = new AbortController().signal;
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({
    command: "exiftool", args: [...(quiet ? ["-q"] : []), "-Artist=Alice", "-o", "multi.png", "a.png", "b.png"],
    fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, quiet ? "" : "    1 image files created\n    0 image files updated\n    1 files weren't updated due to errors\n");
  assert.equal(stderr, "Error: 'multi.png' already exists - b.png\n");
  const copy = await readFuseFile(fs, "/multi.png");
  assert.equal(inspectPng(copy, new Resources({ signal })).tags.find(tag => tag.name === "Artist")?.value, "Alice");
  for (const file of ["a.png", "b.png"]) assert.deepEqual(await readFuseFile(fs, "/" + file), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a.png", "b.png", "multi.png"]);
});
