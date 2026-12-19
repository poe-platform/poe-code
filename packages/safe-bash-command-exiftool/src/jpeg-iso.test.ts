import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

function jpeg(values: readonly number[], little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to SHORT ISO (0x8827) in ExifIFD.
  // One or two values fit inline; longer lists use an offset.
  const tiff = new Uint8Array(44 + (values.length > 2 ? values.length * 2 : 0));
  const view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0x8827], [30, 3]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, values.length]]) {
    view.setUint32(offset!, value!, little);
  }
  if (values.length > 2) view.setUint32(36, 44, little);
  for (const [index, value] of values.entries()) {
    view.setUint16((values.length > 2 ? 44 : 36) + index * 2, value, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, tiff.length + 8, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59 Exif.pm tag 0x8827 PrintConv (2200871d9cef988051d2a99d67df3bda6cbb30a8).
for (const little of [false, true]) {
  test(`ISO display separates values with commas and preserves numeric controls (${little ? "II" : "MM"})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [values, display, numeric] of [
        [[100, 200], "100, 200\n", "100 200\n"],
        [[100, 200, 400], "100, 200, 400\n", "100 200 400\n"],
        [[100], "100\n", "100\n"],
        [[0], "0\n", "0\n"],
        [[65535], "65535\n", "65535\n"],
      ] as const) {
        const input = jpeg(values, little), original = input.slice();
        await writeFuseFile(fs, "/iso.jpg", input);
        for (const [selection, expected] of [
          [["-ISO"], display],
          [["-n", "-ISO"], numeric],
          [["-ISO#"], numeric],
          [["-ImageWidth", "-ImageHeight"], "64\n32\n"],
        ] as const) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool",
            args: ["-s3", ...selection, "/iso.jpg"], fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/iso.jpg"), original);
          assert.deepEqual(input, original);
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("synchronous ISO uses the shared display conversion", () => {
  const input = jpeg([100, 200], true), original = input.slice();
  assert.equal(evalSyncExiftool(input, ["-s3", "-ISO", "-"]), "100, 200\n");
  assert.equal(evalSyncExiftool(input, ["-s3", "-ISO#", "-"]), "100 200\n");
  assert.deepEqual(input, original);
});
