import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pcm = Buffer.alloc(1600);
for (let i = 0; i < 800; i++) pcm.writeInt16LE(i - 400, i * 2);

// FFmpeg n7.0.2: pcm.c registers AV_SAMPLE_FMT_S16 for pcm_s16le;
// encode.c rejects other formats, except the equivalent mono planar format.
const cases = [
  { selector: ":a:0", format: "flt", channels: 1, success: false },
  { selector: ":a:0", format: "s16", channels: 1, success: true },
  { selector: ":a:1", format: "flt", channels: 1, success: true },
  { selector: ":v", format: "flt", channels: 1, success: true },
  { selector: ":a:0", format: "s16p", channels: 1, success: true },
  { selector: ":a:0", format: "s16p", channels: 2, success: false }
];

for (const input of ["file", "stream", "sync"]) {
  for (const { selector, format, channels, success } of cases) {
    it(`${input} PCM16 output ${success ? "accepts" : "rejects"} -sample_fmt${selector} ${format} (${channels} channels)`, async () => {
      const volume = Volume.fromJSON({ "/in.raw": pcm });
      const stdout: Uint8Array[] = [];
      let stderr = "";
      const args = ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", String(channels),
        "-i", input === "stream" ? "pipe:0" : "/in.raw", `-sample_fmt${selector}`, format,
        "-f", "s16le", input === "stream" ? "pipe:1" : "/out.raw"];
      if (input === "sync") {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), success ? "" : undefined);
      } else {
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () { yield pcm.subarray(0, 800); yield pcm.subarray(800); })(),
          stdout: { async write(bytes) { stdout.push(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode === 0, success, stderr);
      }
      if (success) {
        assert.equal(stderr, "");
        assert.deepEqual(input === "stream" ? Buffer.concat(stdout) : volume.readFileSync("/out.raw"), pcm);
      } else {
        if (input !== "sync") {
          assert.ok(stderr.includes(format), stderr);
          assert.ok(stderr.includes("pcm_s16le"), stderr);
        }
        assert.equal(Buffer.concat(stdout).length, 0);
        assert.equal(volume.existsSync("/out.raw") ? volume.readFileSync("/out.raw").length : 0, 0);
      }
    });
  }
}

for (const input of ["file", "stream"]) for (const format of ["s16le", "wav"]) {
  for (const failure of ["cancel", "maxCpuMs", "maxMemoryBytes", "maxOutputBytes"] as const) {
    it(`retains ${failure} for ${input} ${format} with a matched sample format`, async () => {
      const volume = Volume.fromJSON({ "/in.raw": pcm, "/out.raw": "KEEP" });
      const controller = new AbortController();
      const reason = new Error("cancel PCM output");
      if (failure === "cancel") controller.abort(reason);
      let stderr = "";
      const stdout: Uint8Array[] = [];
      const execution = executeWithVolume(createFfmpegCommand({
        limits: failure === "cancel" ? {} : { [failure]: failure === "maxCpuMs" ? -1 : 1 }
      }), {
        command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
        args: ["-y", "-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1",
          "-i", input === "stream" ? "pipe:0" : "/in.raw", "-sample_fmt:a:0", "s16",
          "-f", format, input === "stream" ? "pipe:1" : "/out.raw"],
        stdin: (async function* () { yield pcm; })(),
        stdout: { async write(bytes) { stdout.push(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      if (failure === "cancel") await assert.rejects(execution, error => error === reason);
      else if (failure === "maxCpuMs") await assert.rejects(execution, /maxCpuMs/);
      else {
        assert.notEqual((await execution).exitCode, 0);
        assert.ok(stderr.includes(failure), stderr);
      }
      assert.equal(Buffer.concat(stdout).length, 0);
      assert.equal(volume.readFileSync("/out.raw", "utf8"), "KEEP");
    });
  }
}
