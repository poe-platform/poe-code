import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { editTiff, inspectTiff } from "./tiff.js";
import reference from "./fixtures/focal-length-removal.json" with { type: "json" };

const signal = new AbortController().signal;
const input = Buffer.from(reference.input, "hex");

for (const entry of reference.cases) test(`FocalLength conditional removal matches recorded ${entry.args[0]}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", input);
  let stdout = "", stderr = "", retained = 0;
  const result = await createExiftoolCommand().execute({
    command: "exiftool", args: entry.args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
  });
  assert.equal(retained, 0);
  assert.deepEqual({ code: result.exitCode, stdout, stderr }, { code: entry.code, stdout: entry.stdout, stderr: entry.stderr });
  const output = Buffer.from(await readFuseFile(fs, "/image.jpg"));
  const tags = inspectJpeg(output, { signal }).tags;
  assert.equal(tags.find(tag => tag.name === "FocalLength")?.value, entry.removed ? undefined : "50");
  assert.equal(tags.find(tag => tag.name === "Artist")?.value, "Keeper");
  const scan = Buffer.from([0xff, 0xda]);
  assert.deepEqual(output.subarray(output.indexOf(scan)), input.subarray(input.indexOf(scan)));
  if (entry.removed) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg_original")), input);
  else {
    assert.deepEqual(output, input);
    await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
  }
});

test("TIFF uses the same print conversion and preserves numeric-only comparisons", () => {
  const start = input.indexOf(Buffer.from("Exif\0\0")) + 6;
  const tiff = input.subarray(start, 20 + 2 + input.readUInt16BE(22));
  for (const numeric of [false, true]) {
    const output = editTiff(tiff, [{ name: "FocalLength", operation: "remove", value: "50 mm", numeric }], { signal });
    const tags = inspectTiff(output, { signal }).tags;
    assert.equal(tags.find(tag => tag.name === "FocalLength")?.value, numeric ? "50" : undefined);
    assert.equal(tags.find(tag => tag.name === "Artist")?.value, "Keeper");
  }
});

test("FocalLength conditional removal remains bounded", () => {
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    assert.throws(() => editJpeg(input, [{ name: "FocalLength", operation: "remove", value: "50 mm" }], { signal, ...limits }), /budget exceeded/);
  }
});
