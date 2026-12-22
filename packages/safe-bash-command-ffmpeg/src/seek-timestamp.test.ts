import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const setting of ["0", "1"]) {
  for (const distinctFrames of [false, true]) {
    it(`seeks zero-origin rawvideo with -seek_timestamp ${setting}, distinct frames: ${distinctFrames}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      // FFmpeg 7.0.2-static records two identical 96-byte frames and one output frame.
      // Distinct frames additionally prove that -ss selects the second frame.
      const input = Uint8Array.from({ length: 192 }, (_, i) => distinctFrames ? i : i % 96);
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand({ limits: {
        maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000
      } }).execute({
        command: "ffmpeg",
        ...createCommandArguments(["-y", "-seek_timestamp", setting, "-ss", "0.5", "-f", "rawvideo",
          "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in",
          "-frames:v", "1", "-f", "rawvideo", "/out"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/out"), input.subarray(96));
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    });
  }

  it(`accepts -seek_timestamp ${setting} in synchronous zero-origin PCM seeking`, () => {
    const input = Buffer.from("524946462c00000057415645666d74201000000001000200401f0000007d00000400100064617461080000000080ff7fffff0100", "hex");
    let output: Uint8Array | undefined;
    assert.equal(evalSyncFfmpeg(["-y", "-seek_timestamp", setting, "-ss", "0.000125",
      "-i", "/in.wav", "-f", "s16le", "/out"], undefined,
    () => input, (_path, bytes) => { output = bytes; return true; }), "");
    assert.deepEqual(output, new Uint8Array(input.subarray(48)));
  });
}

for (const flags of [["-seek_timestamp", "2"], ["-seek_timestamp", "invalid"], ["-seek_timestamp"]]) {
  it(`rejects invalid ${flags.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", ...createCommandArguments([...flags, "-i", "/in", "-f", "rawvideo", "/out"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("-seek_timestamp requires 0 or 1 before an input"), stderr);
  });
}

it("rejects seek_timestamp as an output option", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", ...createCommandArguments(["-i", "/in", "-seek_timestamp", "1", "-f", "rawvideo", "/out"]),
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 234, stderr);
  assert.ok(stderr.includes("cannot be applied to an output file"), stderr);
});
