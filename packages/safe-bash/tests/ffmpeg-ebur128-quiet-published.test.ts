import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ebur128 quiet frame logging preserves PCM, metadata and the info summary", async () => {
  // FFmpeg 7.0.2 f_ebur128.c keeps measurement, metadata and the final
  // info-level summary outside the AV_LOG_QUIET frame-log guard.
  const input = Buffer.alloc(32001 * 2);
  for (let i = 0; i < 32001; i++) {
    input.writeInt16LE(Math.round((2500 + 1000 * (Math.floor(i / 4000) % 4))
      * Math.sin(i * 0.47) + 900 * Math.cos(i * 1.97)), i * 2);
  }
  let referenceMetadata: string | undefined;
  for (const [level, frameLog, progress, summary] of [
    ["info", "info", 40, true],
    ["info", "verbose", 0, true],
    ["verbose", "verbose", 40, true],
    ["info", "quiet", 0, true],
    ["verbose", "quiet", 0, true],
    ["quiet", "quiet", 0, false]
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    const label = `-v ${level}, framelog=${frameLog}`;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", level, "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
          "-af", `ebur128=metadata=1:framelog=${frameLog},ametadata=print:file=/meta`, "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input, label);
      const metadata = new TextDecoder().decode(await readFuseFile(fs, "/meta"));
      assert.equal(metadata.split("\n").filter(line => line.startsWith("frame:")).length, 40, label);
      for (const key of ["M", "S", "I", "LRA", "LRA.low", "LRA.high"]) {
        assert.equal(metadata.split("\n").filter(line => line.startsWith(`lavfi.r128.${key}=`)).length, 40, label);
      }
      referenceMetadata ??= metadata;
      assert.equal(metadata, referenceMetadata, label);
      assert.equal(stderr.split("\n").filter(line => line.includes("TARGET:")).length, progress, label);
      assert.equal(stderr.includes("Summary:"), summary, label);
      if (summary) {
        assert.ok(stderr.includes("Integrated loudness:"), label);
        assert.ok(stderr.includes("Loudness range:"), label);
      } else assert.equal(stderr, "", label);
    } finally {
      await fs.destroy();
    }
  }
});
