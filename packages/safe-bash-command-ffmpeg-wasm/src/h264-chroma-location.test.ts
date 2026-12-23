import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Native FFmpeg 7.0.2: output chroma options override input signaling, never pixels.
for (const location of [undefined, "left", "center", "topleft", "top", "bottomleft", "bottom", "unspecified"]) {
  test(`H.264 preserves ${location ?? "inherited center"} chroma location and lossless planes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const pixels = Buffer.from(Array.from({ length: 96 }, (_, i) => 16 + i * 17 % 220));
    const input = Buffer.concat([Buffer.from("YUV4MPEG2 W8 H8 F4:1 Ip A1:1 C420jpeg\nFRAME\n"), pixels]);
    await writeFuseFile(fs, "/in.y4m", input);
    let stdout = "", stderr = "";
    const context = {
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const encoded = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-i", "/in.y4m", "-fps_mode", "passthrough", "-pix_fmt", "yuv420p",
        "-c:v", "libx264", "-qp", "0", "-bf", "0",
        ...(location ? ["-chroma_sample_location:v:0", location] : []), "/out.mp4"] });
    assert.equal(encoded.exitCode, 0, stderr);
    const probed = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream=chroma_location", "-of", "json", "/out.mp4"] });
    assert.equal(probed.exitCode, 0, stderr);
    assert.equal(JSON.parse(stdout).streams[0].chroma_location, location === "unspecified" ? "left" : location ?? "center");
    const decoded = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "error", "-i", "/out.mp4", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/pixels"] });
    assert.equal(decoded.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/pixels")), pixels);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.y4m")), input);
  });
}

test("chroma options match the output stream and reset for the next output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.y4m", Buffer.concat([
    Buffer.from("YUV4MPEG2 W8 H8 F4:1 Ip A1:1 C420jpeg\nFRAME\n"), Buffer.alloc(96, 128)
  ]));
  let stdout = "", stderr = "";
  const context = {
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
    args: ["-v", "error", "-i", "/in.y4m", "-c:v", "libx264", "-qp", "0", "-bf", "0",
      "-chroma_sample_location", "left", "-chroma_sample_location:v:0", "bottom",
      "-chroma_sample_location:v:1", "topleft", "/first.mp4",
      "-c:v", "libx264", "-qp", "0", "-bf", "0", "/second.mp4"] });
  assert.equal(result.exitCode, 0, stderr);
  for (const [file, location] of [["/first.mp4", "bottom"], ["/second.mp4", "center"]]) {
    stdout = "";
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream=chroma_location", "-of", "json", file!] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.equal(JSON.parse(stdout).streams[0].chroma_location, location);
  }
});
