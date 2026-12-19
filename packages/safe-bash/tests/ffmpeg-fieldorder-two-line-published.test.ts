import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg n7 output: split retains a shared sibling; zero-area
// swaprect forces writable input. With two rows, fieldorder's row step is zero.
const cases = [
  { writable: false, hex: "0a0b0a0b000014155a5b5a5b00006465", crc: ["0x014d0053", "0x0a5d0233"] },
  { writable: true, hex: "0a0b0a0b141514155a5b5a5b64656465", crc: ["0x01dc007c", "0x0d1c02fc"] }
];

for (const { writable, hex, crc } of cases) for (const target of ["tff", "bff"]) {
  test(`bundled fieldorder preserves two-row ${writable ? "writable" : "shared"} input to ${target}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from("0a0b14155a5b6465", "hex");
    const filter = `${writable ? "swaprect=0:0:0:0:0:0," : ""}setfield=${target === "tff" ? "bff" : "tff"},fieldorder=${target}`;
    try {
      await writeFuseFile(fs, "/in", input);
      for (const format of ["rawvideo", "framecrc"]) {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
            "-framerate", "5", "-i", "/in", "-filter_complex",
            `[0:v]split=2[a][b];[a]${filter}[c];[c][b]hstack=inputs=2[out]`,
            "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", format, "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        if (format === "rawvideo") {
          assert.equal(output.toString("hex"), hex);
        } else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes("#tb 0: 1/5"));
          assert.ok(lines.includes("#dimensions 0: 4x2"));
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(value => value.trim())), [
            ["0", "0", "0", "1", "8", crc[0]],
            ["0", "1", "1", "1", "8", crc[1]]
          ]);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
