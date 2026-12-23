import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { readJpegApp } from "./jpeg-app.js";
import { Resources, ResourceLimitError } from "./resources.js";
import fixture from "./fixtures/photoshop-resolution.json" with { type: "json" };

for (const item of fixture.cases) {
  test(`Photoshop resolution: ${item.args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, hex] of Object.entries(fixture.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: item.args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      if (item.args.includes("-j")) assert.deepEqual(JSON.parse(stdout), JSON.parse(item.stdout));
      else assert.equal(stdout, item.stdout);
      for (const [name, hex] of Object.entries(fixture.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await fs.destroy(); }
  });
}

test("synchronous Photoshop selectors preserve numeric units and input bytes", () => {
  const input = Buffer.from(fixture.files["input.jpg"], "hex"), original = Buffer.from(input);
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-Photoshop:XResolution", "-Photoshop:YResolution", "-DisplayedUnitsX#", "-DisplayedUnitsY#", "input.jpg"], () => input), "144.5\n72\n1\n2\n");
  assert.deepEqual(input, original);
});

test("Photoshop metadata reads skip a large JPEG pixel stream and preserve FileSize", async () => {
  const input = Buffer.from(fixture.files["input.jpg"], "hex");
  const sos = input.indexOf(Buffer.from([255, 218]));
  const end = sos + 2 + input.readUInt16BE(sos + 2);
  const image = Buffer.concat([input.subarray(0, end), Buffer.alloc(1024 * 1024), Buffer.from([255, 217])]);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.jpg", image);
    const read = fs.read.bind(fs);
    fs.read = async (ino, fh, offset, size, options) => {
      assert.ok(Number(offset) + size <= end || Number(offset) >= image.length - 2, "must not acquire entropy bytes");
      return read(ino, fh, offset, Math.min(size, 7), options);
    };
    let stdout = "";
    const result = await createExiftoolCommand({ limits: { maxRetainedBytes: 256 * 1024, maxWork: 256 * 1024 } }).execute({
      command: "exiftool", args: ["-j", "-n", "-XResolution", "-FileSize", "input.jpg"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.jpg", XResolution: 144.5, FileSize: image.length }]);
  } finally { await fs.destroy(); }
});

for (const size of [0, 4, 15]) {
  test(`Photoshop resolution rejects a ${size}-byte resource before adding tags`, () => {
    const payload = Uint8Array.from([...Buffer.from("Photoshop 3.0\0"), 56, 66, 73, 77, 3, 237, 0, 0, 0, 0, 0, size, ...new Uint8Array(size)]);
    assert.throws(() => readJpegApp([{ marker: 237, start: 2, payload }], new Resources({ signal: new AbortController().signal }),
      () => assert.fail("no partial resolution tags")), /Truncated Photoshop resolution info/);
  });
}

for (const limits of [{ maxWork: 100 }, { maxRetainedBytes: 1023 }, { maxDecodedBytes: 255 }]) {
  test(`Photoshop resolution admits resources before decoding: ${JSON.stringify(limits)}`, () => {
    const payload = Uint8Array.from([...Buffer.from("Photoshop 3.0\0"), 56, 66, 73, 77, 3, 237, 0, 0, 0, 0, 0, 16, ...new Uint8Array(16)]);
    assert.throws(() => readJpegApp([{ marker: 237, start: 2, payload }], new Resources({ signal: new AbortController().signal, ...limits }),
      () => assert.fail("no tags before admission")), ResourceLimitError);
  });
}

test("Photoshop resolution uses unsigned 16.16 values and rounds only displayed precision", () => {
  const input = Buffer.from(fixture.files["input.jpg"], "hex");
  const offset = input.indexOf(Buffer.from("3842494d03ed", "hex")) + 14;
  input.writeUInt32BE(0xffff8000, offset);
  input.writeUInt32BE(72 * 65536 + 8193, offset + 8);
  // ExifTool 13.59 Photoshop::Resolution uses int32u / 65536, then rounds PrintConv to two decimals.
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-XResolution", "-YResolution", "input.jpg"], () => input), "65535.5\n72.13\n");
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-n", "-XResolution", "-YResolution", "input.jpg"], () => input), "65535.5\n72.12501525878906\n");
});
