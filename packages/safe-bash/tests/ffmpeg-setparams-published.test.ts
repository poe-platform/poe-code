import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import type { CommandDefinition } from "safe-bash-contracts";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.from(
  "437dc10f67c935ab2bb549e78f41fdc3936d513f3739455b7ba5d9175fb10d73e35de16f07a9550bcb9569472f211d23", "hex"
);

for (const complex of [false, true]) {
  test(`bundled ffmpeg setparams tags colors without changing samples (complex=${complex})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      for (const [filter, space, range] of [
        ["null", "unknown", "unknown"],
        ["setparams=colorspace=bt709,format=color_spaces=bt709", "bt709", "unknown"],
        ["setparams=colorspace=bt709:range=full", "bt709", "pc"],
        ["setparams=colorspace=bt709:range=limited", "bt709", "tv"],
        ["setparams=colorspace=smpte170m:range=full", "smpte170m", "pc"],
        ["setparams=colorspace=smpte170m:range=limited", "smpte170m", "tv"],
        ["setparams=colorspace=bt709:range=full,setparams=colorspace=auto:range=auto", "bt709", "pc"]
      ]) {
        let stderr = "";
        const chain = `${filter},showinfo`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
            "-video_size", "4x4", "-framerate", "1", "-i", "/in",
            ...(complex ? ["-filter_complex", `[0:v]${chain}[out]`, "-map", "[out]"] : ["-vf", chain]),
            "-pix_fmt", "yuv444p", "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, `${filter}: ${stderr}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input, filter);
        const metadata = stderr.split("\n").find(line => line.includes("showinfo") && line.includes("color_range:"));
        assert.ok(metadata?.includes(`color_range:${range} color_space:${space}`), `${filter}: ${stderr}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}

test("bundled ffmpeg retains setparams tags in lossless output", async () => {
  const fs = createMemoryFuseFileSystem();
  const run = async (command: CommandDefinition, args: string[]) => {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: command.name, args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    return stdout;
  };
  try {
    await writeFuseFile(fs, "/in", input);
    await run(createFfmpegCommand(), ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", "4x4", "-framerate", "1", "-i", "/in",
      "-vf", "setparams=colorspace=smpte170m:range=full", "-c:v", "libx264", "-qp", "0", "-preset", "ultrafast", "/out.mkv"]);
    const metadata = JSON.parse(await run(createFfprobeCommand(), ["-v", "error",
      "-show_entries", "stream=color_space,color_range:frame=color_space,color_range", "-of", "json", "/out.mkv"]));
    assert.equal(metadata.streams.length, 1);
    assert.equal(metadata.frames.length, 1);
    for (const item of [...metadata.streams, ...metadata.frames]) {
      assert.equal(item.color_space, "smpte170m");
      assert.equal(item.color_range, "pc");
    }
    await run(createFfmpegCommand(), ["-v", "error", "-i", "/out.mkv", "-f", "rawvideo", "/decoded"]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded")), input);
  } finally {
    await fs.destroy();
  }
});
