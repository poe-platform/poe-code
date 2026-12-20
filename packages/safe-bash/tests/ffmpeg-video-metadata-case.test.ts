import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frames = Array.from({ length: 6 }, (_, n) => Buffer.from(
  Array.from({ length: 48 }, (_, i) =>
    (7 * (i % 4) + 11 * Math.floor(i % 16 / 4) + 19 * n + 47 * Math.floor(i / 16)) % 256)));
const input = Buffer.concat(frames);

// Recorded FFmpeg 7.0.2 semantics: print uses the requested spelling; modify
// replaces the existing case variant. Selection preserves the original spelling.
for (const format of ["gbrp", "yuv444p"]) {
  for (const [name, graph, tags] of [
    ["exact print", "metadata=print:key=Score", frames.map(() => "Score=old")],
    ["mixed-case print", "metadata=print:key=SCORE", frames.map(() => "SCORE=old")],
    ["mixed-case modify", "metadata=modify:key=SCORE:value=new,metadata=print", frames.map(() => "SCORE=new")],
    ["mixed-case select", "metadata=select:key=SCORE:value=old,metadata=print", frames.map(() => "Score=old")],
    ["mixed-case delete", "metadata=delete:key=SCORE,metadata=print", []],
    ["exact modify timeline", "metadata=modify:key=Score:value=new:enable='gte(n,2)',metadata=print",
      frames.map((_, n) => n < 2 ? "Score=old" : "Score=new")],
    ["mixed-case modify timeline", "metadata=modify:key=SCORE:value=new:enable='gte(n,2)',metadata=print",
      frames.map((_, n) => n < 2 ? "Score=old" : "SCORE=new")]
  ] as const) {
    it(`bundled ffmpeg preserves ${format} pixels and timestamps with ${name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        const errors: Uint8Array[] = [];
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf",
            `metadata=add:key=Score:value=old,${graph}`,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        const stderr = Buffer.concat(errors).toString();
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        const records = stderr.split("\n")
          .map(line => line.includes("] ") ? line.slice(line.lastIndexOf("] ") + 2) : line)
          .filter(line => line.startsWith("frame:") || line.startsWith("Score=") || line.startsWith("SCORE="));
        assert.deepEqual(records, tags.flatMap((tag, n) => [
          `frame:${String(n).padEnd(4)} pts:${String(n).padEnd(7)} pts_time:${n / 4}`, tag
        ]));
      } finally {
        await fs.destroy();
      }
    });
  }
}
