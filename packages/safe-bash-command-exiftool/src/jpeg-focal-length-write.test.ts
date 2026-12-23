import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg, inspectJpeg } from "./index.js";
import { editTiff, inspectTiff } from "./tiff.js";
import recording from "./fixtures/focal-length-write.json" with { type: "json" };

const input = new Uint8Array(Buffer.from(recording.input, "hex"));
const options = { signal: new AbortController().signal };

for (const recorded of recording.cases) {
  test(`JPEG focal length assignment: ${recorded.args[0]}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/image.jpg", input);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: recorded.args, fs, cwd: "/", env: {}, signal: options.signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, recorded.code, stderr);
      assert.equal(stdout, recorded.stdout);
      assert.equal(stderr, recorded.stderr);
      const output = await readFuseFile(fs, "/image.jpg");
      if (recorded.unchanged) {
        assert.deepEqual(output, input);
        assert.equal(await fs.exists("/image.jpg_original"), false);
      } else assert.deepEqual(await readFuseFile(fs, "/image.jpg_original"), input);
      const tags = new Map(inspectJpeg(output, options).tags.map(tag => [tag.name, tag.value]));
      for (const [name, value] of Object.entries(recorded.tags)) assert.equal(tags.get(name), String(value), name);
      // All bytes after the original EXIF APP1 segment, including the scan, survive.
      const tail = input.subarray(22 + new DataView(input.buffer).getUint16(22));
      assert.deepEqual(output.slice(-tail.length), tail);
    } finally { await fs.destroy(); }
  });
}

test("FocalLength display conversion is shared by JPEG and TIFF SDK writes", () => {
  const tiff = input.subarray(30, 22 + new DataView(input.buffer).getUint16(22));
  for (const [bytes, edit, inspect] of [[input, editJpeg, inspectJpeg], [tiff, editTiff, inspectTiff]] as const) {
    const output = edit(bytes, [{ name: "FocalLength", value: "35.0 mm", operation: "set" }], options);
    assert.equal(inspect(output, options).tags.find(tag => tag.name === "FocalLength")?.value, "35");
    for (const assignment of [
      { name: "FocalLength", value: "35 mm", operation: "set", numeric: true },
      { name: "FocalLength", value: "2 mm", operation: "add" },
    ] as const) assert.throws(() => edit(bytes, [assignment], options));
  }
});

test("FocalLength units stay disabled in numeric CLI modes and shifts", async () => {
  for (const args of [
    ["-n", "-FocalLength=35 mm"],
    ["-api", "PrintConv=0", "-FocalLength=35 mm"], ["-FocalLength+=2 mm"],
  ]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/image.jpg", input);
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: [...args, "image.jpg"], fs, cwd: "/", env: {}, signal: options.signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
      await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  }
});

test("FocalLength unit conversion retains resource limits", () => {
  const assignments = [{ name: "FocalLength", value: "35 mm", operation: "set" as const }];
  for (const limit of ["maxInputBytes", "maxRetainedBytes", "maxOutputBytes", "maxWork"] as const) {
    assert.throws(() => editJpeg(input, assignments, { ...options, [limit]: 1 }), /budget exceeded/);
  }
});
