import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 8.0.1 removed pos from af_volume's variables, initialization and
// per-frame state. Keep its rejection distinct from supported timing variables.
// https://github.com/FFmpeg/FFmpeg/blob/n8.0.1/libavfilter/af_volume.c
for (const [channels, frames, frameSize, shift] of [[1, 80, 8, 16], [4, 37, 7, 24]]) {
  for (const [expression, evaluation, supported] of [
    ["eq(pos,0)", "frame", false],
    ["isnan(pos)", "frame", false],
    ["isnan(pos)", "once", false],
    [`eq(pts,startpts+n*${frameSize})*eq(startpts,${shift})*eq(t,pts*tb)*eq(sample_rate,8000)`, "frame", true],
    ["if(isnan(pts),1,volume)", "frame", true],
    ["isnan(pts)", "once", true]
  ] as const) {
    test(`bundled volume ${supported ? "accepts" : "rejects"} ${expression}, eval=${evaluation}, channels=${channels}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.alloc(frames! * channels! * 2);
      for (let i = 0; i < frames! * channels!; i++) input.writeInt16LE(100 + 17 * i, i * 2);
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
          ...(channels === 4 ? ["-channel_layout", "quad"] : []), "-i", "/in",
          "-af", `asetnsamples=n=${frameSize}:p=0,asetpts=PTS+${shift},volume=volume='${expression}':eval=${evaluation}:precision=double`,
          "-f", "s16le", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (supported) {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(`Error when evaluating the volume expression '${expression}'`), stderr);
      }
    });
  }
}
