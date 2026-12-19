import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editJpeg, inspectJpeg } from "./jpeg.js";
import { createExiftoolArguments } from "./sdk.js";
import { Resources } from "./resources.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
const jpeg = new Uint8Array([255, 216, ...jpegFrameScan]);

// EXIF IFD0 0x010e is ImageDescription; Description belongs to XMP dc:description.
for (const existing of [false, true]) {
  for (const value of ["New", ""]) {
    test(`JPEG refuses Description ${value ? "assignment" : "deletion"} with ImageDescription ${existing ? "present" : "absent"}`, async () => {
      const input = existing ? editJpeg(jpeg, [{ name: "ImageDescription", operation: "set", value: "Original" }], { signal }) : jpeg.slice();
      const original = input.slice();
      const assignments = [{ name: "Description", operation: "set" as const, value }];
      const resources = new Resources({ signal });
      assert.throws(() => editJpeg(input, assignments, resources), { message: "Tag write not yet supported: Description" });
      assert.equal(resources.usage.output, 0);
      assert.deepEqual(input, original);

      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/a.jpg", input);
      let stderr = "";
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: ["-overwrite_original", "-Description=" + value, "a.jpg"], fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("Tag write not yet supported: Description"), stderr);
      const after = await readFuseFile(fs, "/a.jpg");
      assert.deepEqual(after, original, "all metadata and encoded pixels remain byte-exact");
      assert.equal((await readFuseDirectory(fs, "/")).length, 1);
      assert.equal(inspectJpeg(after, { signal }).tags.find(tag => tag.name === "ImageDescription")?.value, existing ? "Original" : undefined);
    });
  }
}

test("SDK and synchronous JPEG writes reject mixed assignments without publishing a backup or partial edit", async () => {
  const { args } = createExiftoolArguments({ files: ["a.jpg"], assignments: [
    { name: "ImageDescription", operation: "set", value: "Original" },
    { name: "Description", operation: "set", value: "New" },
  ] }, { signal });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.jpg", jpeg);
  let stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.ok(stderr.includes("Tag write not yet supported: Description"), stderr);
  assert.deepEqual(await readFuseFile(fs, "/a.jpg"), jpeg);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  const writes: string[] = [];
  assert.equal(evalSyncExiftool(undefined, ["-ImageDescription=Original", "-Description=New", "a.jpg"],
    file => file === "a.jpg" ? jpeg : undefined, file => { writes.push(file); return true; }), undefined);
  assert.deepEqual(writes, []);
});

test("the shared TIFF writer also refuses the unsupported Description alias", () => {
  const input = new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => editTiff(input, [{ name: "Description", operation: "set", value: "New" }], { signal }),
    { message: "Tag write not yet supported: Description" });
});
