import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;

function fixture(little = true, orientation = 1, width = 17, height = 11): Uint8Array {
  // Independently authored TIFF: IFD0 Orientation and an opaque out-of-line value.
  const exif = new Uint8Array(46), view = new DataView(exif.buffer);
  exif.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little); view.setUint32(4, 8, little);
  view.setUint16(8, 2, little);
  view.setUint16(10, 0x0112, little); view.setUint16(12, 3, little);
  view.setUint32(14, 1, little); view.setUint16(18, orientation, little);
  view.setUint16(22, 0xc001, little); view.setUint16(24, 7, little);
  view.setUint32(26, 8, little); view.setUint32(30, 38, little);
  exif.set([11, 22, 33, 44, 55, 66, 77, 88], 38);
  const header = new Uint8Array(13), dimensions = new DataView(header.buffer);
  dimensions.setUint32(0, width); dimensions.setUint32(4, height);
  header[8] = 8; header[9] = 2;
  const pixels = Uint8Array.from({ length: (width * 3 + 1) * height }, (_, index) => index % (width * 3 + 1) === 0 ? 0 : index % 256);
  return new Uint8Array(Buffer.concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    pngChunk("eXIf", exif), pngChunk("vpAg", new Uint8Array([1, 2, 3])),
    pngChunk("tEXt", new TextEncoder().encode("Title\0Keep")),
    pngChunk("IDAT", deflateSync(pixels)), pngChunk("IEND", new Uint8Array()),
  ]));
}

function chunks(bytes: Uint8Array): { type: string; bytes: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = [];
  for (let offset = 8; offset < bytes.length;) {
    const end = offset + view.getUint32(offset) + 12;
    assert.equal(view.getUint32(end - 4), crc32(bytes.subarray(offset + 4, end - 4)));
    result.push({ type: String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), bytes: bytes.slice(offset, end) });
    offset = end;
  }
  return result;
}

test("PNG writes every numeric EXIF orientation in either byte order without changing pixels or unrelated chunks", () => {
  for (const little of [true, false]) for (const [width, height] of [[17, 11], [11, 17]] as const) {
    for (let orientation = 1; orientation <= 8; orientation++) {
      const input = fixture(little, 9 - orientation, width, height), original = input.slice();
      const output = editPng(input, [{ name: "Orientation", operation: "set", value: String(orientation), numeric: true }], { signal });
      const before = chunks(input), after = chunks(output);
      assert.deepEqual(after.filter(chunk => chunk.type !== "eXIf"), before.filter(chunk => chunk.type !== "eXIf"));
      assert.deepEqual(inflateSync(after.find(chunk => chunk.type === "IDAT")!.bytes.subarray(8, -4)),
        inflateSync(before.find(chunk => chunk.type === "IDAT")!.bytes.subarray(8, -4)));
      const exif = after.find(chunk => chunk.type === "eXIf")!.bytes.subarray(8, -4);
      const view = new DataView(exif.buffer, exif.byteOffset, exif.length), root = view.getUint32(4, little);
      assert.equal(view.getUint16(root + 2, little), 0x0112);
      assert.equal(view.getUint16(root + 4, little), 3);
      assert.equal(view.getUint32(root + 6, little), 1);
      assert.equal(view.getUint16(root + 10, little), orientation);
      assert.deepEqual(exif.subarray(38, 46), new Uint8Array([11, 22, 33, 44, 55, 66, 77, 88]));
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-n", "-Orientation", "-ImageWidth", "-ImageHeight", "a.png"], () => output)!),
        [{ SourceFile: "a.png", Orientation: orientation, ImageWidth: width, ImageHeight: height }]);
      assert.deepEqual(input, original);
    }
  }
});

test("PNG command and SDK orientation writes preserve unrelated metadata and avoid backups when requested", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", fixture(false));
  const sdk = createExiftoolArguments({ files: ["a.png"], overwrite: "replace",
    assignments: [{ name: "Orientation#", operation: "set", value: "3" }] }, { signal });
  for (const [args, expected] of [
    [["-n", "-Orientation=8", "-overwrite_original", "a.png"], "8"], [sdk.args, "3"],
  ] as const) {
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const tags = inspectPng(await readFuseFile(fs, "/a.png"), { signal }).tags;
    assert.equal(tags.find(tag => tag.name === "Orientation")?.value, expected);
    assert.equal(tags.find(tag => tag.name === "Title")?.value, "Keep");
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
});

test("PNG orientation creation, deletion and combined text edits use EXIF without touching colliding text", () => {
  const input = fixture();
  const text = pngChunk("tEXt", new TextEncoder().encode("Orientation\0opaque"));
  const bare = new Uint8Array(Buffer.concat([input.subarray(0, 33), text,
    ...chunks(input).filter(chunk => chunk.type !== "IHDR" && chunk.type !== "eXIf").map(chunk => chunk.bytes)]));
  const output = editPng(bare, [{ name: "orientation", operation: "set", value: "6" }, { name: "Title", operation: "set", value: "New" }], { signal });
  assert.equal(inspectPng(output, { signal }).tags.find(tag => tag.name === "Orientation" && tag.group === "IFD0")?.value, "6");
  assert.deepEqual(chunks(output).find(chunk => chunk.bytes.length === text.length && chunk.type === "tEXt")?.bytes, text);
  assert.equal(inspectPng(output, { signal }).tags.find(tag => tag.name === "Title")?.value, "New");
  const deleted = editPng(output, [{ name: "Orientation", operation: "set", value: "" }], { signal });
  assert.equal(inspectPng(deleted, { signal }).tags.find(tag => tag.name === "Orientation" && tag.group === "IFD0"), undefined);
  assert.deepEqual(editPng(bare, [{ name: "Orientation", operation: "remove", value: "6" }], { signal }), bare);
});

test("PNG refuses ambiguous EXIF writes without publishing a backup or partial text edit", async () => {
  const base = fixture();
  const exif = chunks(base).find(chunk => chunk.type === "eXIf")!.bytes;
  const input = new Uint8Array(Buffer.concat([base.subarray(0, 33), exif, base.subarray(33)]));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", input);
  let stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool",
    args: ["-Title=Changed", "-n", "-Orientation=8", "a.png"], fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /Multiple EXIF directories/);
  assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});

test("PNG orientation validates values and retains resource limits and cancellation", () => {
  const input = fixture();
  for (const value of ["0", "9", "1.5", "bad"]) {
    assert.throws(() => editPng(input, [{ name: "Orientation", operation: "set", value }], { signal }), /Orientation must be/);
  }
  const assignments = [{ name: "Orientation", operation: "set" as const, value: "8" }];
  const resources = new Resources({ signal });
  editPng(input, assignments, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"], ["output", "maxOutputBytes"]] as const) {
    assert.throws(() => editPng(input, assignments, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  const reason = new Error("cancel orientation");
  assert.throws(() => editPng(input, assignments, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
