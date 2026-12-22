import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const report = "Muxer wav [WAV / WAVE (Waveform Audio)]:\n    Common extensions: wav.\n    Mime type: audio/x-wav.\n    Default audio codec: pcm_s16le.\n";

it("forwards muxer help aliases to the shared formatter in both execution paths", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const flag of ["-h", "-?", "-help", "--help"]) {
      const args = ["-hide_banner", flag, "muxer=wav"];
      assert.equal(evalSyncFfmpeg(args), report);
      let stdout = "", stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, report);
      assert.equal(stderr, "");
    }
  } finally { await fs.destroy(); }
});

it("checks muxer help output size before writing", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: report.length - 1 } }).execute({
      command: "ffmpeg", args: ["-hide_banner", "-h", "muxer=wav"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
  } finally { await fs.destroy(); }
});
