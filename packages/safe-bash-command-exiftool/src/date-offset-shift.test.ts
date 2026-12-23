import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import reference from "./fixtures/date-offset-shift.json" with { type: "json" };

const signal = new AbortController().signal;
const input = Buffer.from(reference.input, "hex");

for (const entry of reference.cases) test(`date shift matches recorded ${entry.args[0]}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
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
    assert.equal(tags.find(tag => tag.name === "DateTimeOriginal")?.value, entry.date);
    assert.equal(tags.find(tag => tag.name === "Artist")?.value, "Keeper");
    assert.equal(tags.find(tag => tag.name === "FocalLength")?.value, "50");
    const scan = Buffer.from([0xff, 0xda]);
    assert.deepEqual(output.subarray(output.indexOf(scan)), input.subarray(input.indexOf(scan)));
    if (entry.backup) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg_original")), input);
    else {
      assert.deepEqual(output, input);
      await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
    }
  } finally { await fs.destroy(); }
});

test("date offset-only edits retain work, memory and output limits", () => {
  for (const operation of ["add", "remove"] as const) {
    for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
      assert.throws(() => editJpeg(input, [{ name: "DateTimeOriginal", operation, value: "-1:30" }], { signal, ...limits }), /budget exceeded/);
    }
  }
});
