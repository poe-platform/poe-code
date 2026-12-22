import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: rawvideo stays 8-bit; FFV1 uses the selected precision.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-bits-per-raw-sample.json.gz", import.meta.url))).toString()) as {
  raw: { inputHex: string; cases: { args: string[]; output: string }[] };
  ffv1: { inputHex: string; cases: {
    args: string[];
    stream: { codec_name: string; width: number; height: number; pix_fmt: string; bits_per_raw_sample: string };
    decodedBytes: number; decodedSha256: string;
  }[] };
};

for (const family of ["raw", "ffv1"] as const) {
  for (const reference of fixture[family].cases) {
    const option = reference.args.indexOf("-bits_per_raw_sample");
    const bits = option < 0 ? "omitted" : reference.args[option + 1];
    test(`bundled ffmpeg ${family} bits_per_raw_sample=${bits} matches native`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture[family].inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", stdout = "", checks = 0, reserved = 0;
      const context = {
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
      };
      const result = await createFfmpegCommand().execute({ ...context, args: reference.args });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "");
      if ("output" in reference) {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), reference.output);
      } else {
        stderr = "";
        const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
          args: ["-show_entries", "stream=codec_name,width,height,pix_fmt,bits_per_raw_sample", "-of", "json", "/out"] });
        assert.equal(probe.exitCode, 0, stderr);
        assert.deepEqual(JSON.parse(stdout).streams, [reference.stream]);
        const decoded = await createFfmpegCommand().execute({ ...context,
          args: ["-v", "error", "-i", "/out", "-pix_fmt", "gray16le", "-f", "rawvideo", "/decoded"] });
        assert.equal(decoded.exitCode, 0, stderr);
        const pixels = await readFuseFile(fs, "/decoded");
        assert.equal(pixels.length, reference.decodedBytes);
        assert.equal(createHash("sha256").update(pixels).digest("hex"), reference.decodedSha256);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 0);
      assert.equal(reserved, 0);
    });
  }
}
