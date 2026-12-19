import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

function jpeg(id: number, apex: number, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to one ExifIFD unsigned rational aperture.
  const tiff = new Uint8Array(52), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, id], [30, 5]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, 1], [36, 44], [44, apex], [48, 1]]) {
    view.setUint32(offset!, value!, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 60, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// Exif.pm 0x9202/0x9205 convert APEX to f-number, then print one decimal.
for (const little of [true, false]) {
  for (const [name, id] of [["ApertureValue", 0x9202], ["MaxApertureValue", 0x9205]] as const) {
    for (const [apex, display, numeric] of [[3, "2.8\n", 2.8284271247461903], [4, "4.0\n", 4]] as const) {
      for (const mode of ["display", "numeric", "tag-number"] as const) {
        test(`${name} APEX ${apex} (${little ? "LE" : "BE"}) ${mode}`, async () => {
          const input = jpeg(id, apex, little), original = input.slice(), fs = createMemoryFuseFileSystem();
          const args = ["-s3", ...(mode === "numeric" ? ["-n"] : []),
            `-${name}${mode === "tag-number" ? "#" : ""}`, "/a.jpg"];
          const checkOutput = (stdout: string) => {
            if (mode === "display") assert.equal(stdout, display);
            else assert.ok(Math.abs(Number(stdout) - numeric) < 1e-12, stdout);
          };
          try {
            await writeFuseFile(fs, "/a.jpg", input);
            const syncOutput = evalSyncExiftool(undefined, args, () => input);
            assert.equal(typeof syncOutput, "string");
            checkOutput(syncOutput!);
            let stdout = "", stderr = "";
            const result = await createExiftoolCommand().execute({ command: "exiftool", args,
              fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            });
            assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: "" });
            checkOutput(stdout);
            assert.deepEqual(input, original);
            assert.deepEqual(await readFuseFile(fs, "/a.jpg"), original);
          } finally { await fs.destroy(); }
        });
      }
    }
  }
}
