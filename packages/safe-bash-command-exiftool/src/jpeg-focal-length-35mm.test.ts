import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

function jpeg(value: number, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to one SHORT FocalLengthIn35mmFormat in ExifIFD.
  const tiff = new Uint8Array(44), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
  view.setUint32(4, 8, little);
  view.setUint16(8, 1, little);
  view.setUint16(10, 0x8769, little);
  view.setUint16(12, 4, little);
  view.setUint32(14, 1, little);
  view.setUint32(18, 26, little);
  view.setUint16(26, 1, little);
  view.setUint16(28, 0xa405, little);
  view.setUint16(30, 3, little);
  view.setUint32(32, 1, little);
  view.setUint16(36, value, little);
  return new Uint8Array([255, 216, 255, 225, 0, 52, 69, 120, 105, 102, 0, 0, ...tiff, 255, 217]);
}

// ExifTool 13.59 Exif.pm tag 0xa405 PrintConv (2200871d9cef988051d2a99d67df3bda6cbb30a8).
for (const little of [false, true]) {
  test(`FocalLengthIn35mmFormat displays millimetres and preserves numeric controls (${little ? "II" : "MM"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const value of [0, 24, 50, 200]) {
        const input = jpeg(value, little), original = input.slice();
        await writeFuseFile(fs, "/focal35.jpg", input);
        for (const [selection, expected] of [
          [["-FocalLengthIn35mmFormat"], `${value} mm\n`],
          [["-n", "-FocalLengthIn35mmFormat"], `${value}\n`],
          [["-FocalLengthIn35mmFormat#"], `${value}\n`],
        ] as const) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool",
            args: ["-s3", ...selection, "/focal35.jpg"], fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/focal35.jpg"), original);
          assert.deepEqual(input, original);
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("synchronous FocalLengthIn35mmFormat display retains its numeric value", () => {
  const input = jpeg(50, true), original = input.slice();
  assert.equal(evalSyncExiftool(input, ["-s3", "-FocalLengthIn35mmFormat", "-"]), "50 mm\n");
  assert.equal(evalSyncExiftool(input, ["-s3", "-FocalLengthIn35mmFormat#", "-"]), "50\n");
  assert.deepEqual(input, original);
});
