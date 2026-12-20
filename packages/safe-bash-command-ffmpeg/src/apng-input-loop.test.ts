import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32 } from "node:zlib";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// Independent PNG fixture: four 8x6 gray frames, delays 1/4, 2/4, 3/4, 1/4,
// three plays. FFmpeg 7.0.2 recorded the first-repeat indices below.
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAAAAADbboAnAAAACGFjVEwAAAAEAAAAA+XEN2oAAAAaZmNUTAAAAAAAAAAIAAAABgAAAAAAAAAAAAEABAAAFaOPHQAAAEFJREFUeJwBNgDJ/wAADRonNEFOWwAdKjdEUV5reAA6R1RhbnuIlQBXZHF+i5ilsgB0gY6bqLXCzwCRnqu4xdLf7LodFiH/qATSAAAAGmZjVEwAAAABAAAACAAAAAYAAAAAAAAAAAACAAQAAMlwHxkAAABFZmRBVAAAAAJ4nAE2AMn/ACUyP0xZZnOAAEJPXGl2g5CdAF9seYaToK26AHyJlqOwvcrXAJmms8DN2uf0ALbD0N3q9wQRcnwbEbUAzbEAAAAaZmNUTAAAAAMAAAAIAAAABgAAAAAAAAAAAAMABAAAGYblQAAAAEVmZEFUAAAABHicATYAyf8ASldkcX6LmKUAZ3SBjpuotcIAhJGeq7jF0t8Aoa67yNXi7/wAvsvY5fL/DBkA2+j1Ag8cKTYM2x0Bh7G+2gAAABpmY1RMAAAABQAAAAgAAAAGAAAAAAAAAAAAAQAEAACOjMRaAAAARWZkQVQAAAAGeJwBNgDJ/wBvfImWo7C9ygCMmaazwM3a5wCptsPQ3er3BADG0+Dt+gcUIQDj8P0KFyQxPgAADRonNEFOWzQrGfH+c40pAAAAAElFTkSuQmCC", "base64");

for (const [plays, ignore, indices] of [
  [3, "0", [0, 1, 1, 2, 2, 2, 3, 0, 1]],
  [3, "1", [0, 1, 1, 2, 2, 2, 3]],
  [3, undefined, [0, 1, 1, 2, 2, 2, 3]],
  [1, "0", [0, 1, 1, 2, 2, 2, 3]],
  [0, "0", [0, 1, 1, 2, 2, 2, 3, 0, 1]]
] as const) {
  it(`bounds APNG first replay and preserves pixels: plays=${plays}, ignore_loop=${ignore}`, async () => {
    const bytes = Buffer.from(input);
    bytes.writeUInt32BE(plays, 45);
    bytes.writeUInt32BE(crc32(bytes.subarray(37, 49)), 49);
    const files = new Map<string, Uint8Array>([["/in", bytes]]);
    const errors: Uint8Array[] = [];
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", "-f", "apng", ...(ignore === undefined ? [] : ["-ignore_loop", ignore]),
        "-i", "/in", "-vf", "fps=4:round=near", "-frames:v", "9", "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const expected = Uint8Array.from(indices.flatMap(frame => Array.from({ length: 48 }, (_, i) =>
      (13 * (i % 8) + 29 * Math.floor(i / 8) + 37 * frame) % 256)));
    assert.equal(files.get("/out")?.length, expected.length);
    assert.deepEqual(files.get("/out"), expected);
  });
}

for (const bounded of [false, true]) {
  it(`rejects APNG replay without sufficient limits: bounded=${bounded}`, async () => {
    const bytes = Buffer.from(input);
    bytes.writeUInt32BE(0, 45);
    bytes.writeUInt32BE(crc32(bytes.subarray(37, 49)), 49);
    const files = new Map<string, Uint8Array>([["/in", bytes]]);
    const errors: Uint8Array[] = [];
    const result = await executeWithFiles(createFfmpegCommand({ limits: { maxConcatInputs: 1 } }), {
      command: "ffmpeg", args: ["-v", "error", "-ignore_loop", "0", "-i", "/in",
        ...(bounded ? ["-frames:v", "9"] : []), "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(Buffer.concat(errors).toString().includes(bounded ? "maxConcatInputs" : "finite frame count or duration"));
    assert.equal(files.has("/out"), false);
  });
}
