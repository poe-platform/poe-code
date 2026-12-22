import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output: canvas size does not change SubRip cues.
const input = "1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n2\n00:00:01,500 --> 00:00:03,000\nSecond\n\n3\n00:00:03,500 --> 00:00:04,500\nThird\n";
const expected = `${input}\n`;

async function run(options: string[], sync: boolean, command = createFfmpegCommand()) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  const args = ["-y", "-v", "error", ...options, "-f", "srt", "/out"];
  let stderr = "";
  const result = sync ? evalSyncFfmpeg(args, undefined,
    path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; })
    : await executeWithVolume(command, {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
  assert.equal(volume.readFileSync("/in", "utf8"), input);
  return { result, stderr, output: volume.readFileSync("/out", "utf8") };
}

for (const sync of [false, true]) {
  for (const options of [
    ["-canvas_size", "160x90"],
    ["-canvas_size", "qcif"],
    ["-canvas_size:s:0", "320x180"],
    ["-canvas_size:s:1", "invalid"],
    ["-canvas_size:v", "invalid"],
    ["-canvas_size", "invalid", "-canvas_size:s", "160x90"],
    ["-canvas_size", "160x90", "-f", "srt", "-i", "/in"]
  ]) {
    it(`accepts SubRip canvas options ${options.join(" ")} (sync=${sync})`, async () => {
      const { result, stderr, output } = await run([...options, "-f", "srt", "-i", "/in"], sync);
      assert.deepEqual(result, sync ? "" : { exitCode: 0 }, stderr);
      assert.equal(output, expected);
    });
  }
  for (const options of [
    ["-canvas_size", "0x90", "-f", "srt", "-i", "/in"],
    ["-canvas_size", "invalid", "-f", "srt", "-i", "/in", "-c:s", "copy"],
    ["-canvas_size:invalid", "160x90", "-f", "srt", "-i", "/in"],
    ["-f", "srt", "-i", "/in", "-canvas_size", "160x90"]
  ]) {
    it(`rejects invalid canvas options before writing ${options.join(" ")} (sync=${sync})`, async () => {
      const { result, stderr, output } = await run(options, sync);
      assert.deepEqual(result, sync ? undefined : { exitCode: 234 }, stderr);
      assert.equal(output, "KEEP");
      if (!sync) assert.match(stderr, /canvas|stream specifier/);
    });
  }
}

it("keeps input byte limits with a subtitle canvas option", async () => {
  const { result, stderr, output } = await run(["-canvas_size", "160x90", "-f", "srt", "-i", "/in"], false,
    createFfmpegCommand({ limits: { maxInputBytes: 1 } }));
  assert.deepEqual(result, { exitCode: 1 }, stderr);
  assert.match(stderr, /EFBIG/);
  assert.equal(output, "KEEP");
});
