import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/wav-max-size-range.json" with { type: "json" };

const input = Buffer.from(fixture.inputHex, "hex");

for (const sync of [false, true]) {
  for (const explicit of [false, true]) {
    for (const { value, exitCode, pcmBytes } of explicit ? fixture.cases : fixture.cases.slice(-2)) {
      it(`${sync ? "sync" : "async"} ${explicit ? "explicit" : "detected"} WAV max_size ${value} matches recorded range and PCM`, async () => {
        const volume = Volume.fromJSON({ "/in": input });
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []), "-max_size", value,
          "-i", "/in", "-c:a", "copy", "-frames:a", "1", "-f", "wav", "/out"];
        if (sync) {
          const result = evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
          assert.equal(result, exitCode === 0 ? "" : undefined);
        } else {
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
            command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode === 0, exitCode === 0, stderr);
          if (exitCode !== 0) {
            assert.ok(stderr.includes("WAV") && stderr.includes("max_size") && stderr.includes("4194304"), stderr);
          }
        }
        if (exitCode !== 0) {
          assert.equal(volume.existsSync("/out"), false);
          return;
        }
        const output = volume.readFileSync("/out") as Buffer;
        const data = output.indexOf("data") + 4;
        assert.ok(data > 4);
        assert.equal(output.readUInt32LE(data), pcmBytes);
        assert.deepEqual(output.subarray(data + 4), input.subarray(44, 44 + pcmBytes));
      });
    }
  }

  it(`${sync ? "sync" : "async"} raw PCM retains the larger max_size range`, async () => {
    const pcm = input.subarray(44, 1068);
    const volume = Volume.fromJSON({ "/in": pcm });
    const args = ["-f", "s16le", "-ar", "8000", "-ac", "1", "-max_size", "2147483647",
      "-i", "/in", "-c:a", "copy", "-f", "s16le", "/out"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    assert.deepEqual(volume.readFileSync("/out"), pcm);
  });
}
