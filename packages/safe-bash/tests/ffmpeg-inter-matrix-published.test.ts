import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 MPEG-4/AVI outputs, including the omitted-option control.
const fixture = JSON.parse(readFileSync(new URL(
  "./fixtures/ffmpeg-inter-matrix.json", import.meta.url), "utf8")) as {
  inputHex: string;
  cases: { matrix: number | null; bytes: number; sha256: string }[];
};

for (const reference of fixture.cases) {
  test(`bundled ffmpeg inter_matrix=${reference.matrix ?? "omitted"} matches native encoding`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0, peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: {
        reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        }
      },
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "mpeg4",
        ...(reference.matrix === null ? [] : ["-inter_matrix", Array(64).fill(reference.matrix).join(",")]),
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"]
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, reference.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
