import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/wav-ignore-length-boolean.json" with { type: "json" };

const input = Buffer.from(fixture.inputHex, "hex");
const cases = [...fixture.cases, { value: "1", pcmBytes: 2048 }, { value: "0", pcmBytes: 1024 }];

for (const sync of [false, true]) {
  for (const { value, pcmBytes } of cases) {
    it(`${sync ? "sync" : "async"} WAV copy matches recorded -ignore_length ${value}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      const args = ["-v", "error", "-f", "wav", "-ignore_length", value, "-i", "/in", "-c:a", "copy", "-f", "wav", "/out"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          name => volume.existsSync(name) ? volume.readFileSync(name) as Buffer : undefined,
          (name, bytes) => { volume.writeFileSync(name, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
      }
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.toString("ascii", 0, 4), "RIFF");
      const data = output.indexOf("data") + 4;
      assert.ok(data > 4);
      assert.equal(output.readUInt32LE(data), pcmBytes);
      assert.deepEqual(output.subarray(data + 4, data + 4 + pcmBytes), input.subarray(44, 44 + pcmBytes));
    });
  }
  for (const args of [
    ...["2", "-1", "bad", "", " true", "false "].map(value => ["-ignore_length", value, "-i", "/in", "-c:a", "copy", "/out.wav"]),
    ["-ignore_length"],
    ["-i", "/in", "-ignore_length", "yes", "-c:a", "copy", "/out.wav"]
  ]) {
    it(`${sync ? "sync" : "async"} rejects invalid options ${JSON.stringify(args)}`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          name => volume.existsSync(name) ? volume.readFileSync(name) as Buffer : undefined,
          (name, bytes) => { volume.writeFileSync(name, bytes); return true; }), undefined);
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 1);
        assert.ok(stderr.includes("-ignore_length requires"), stderr);
      }
      assert.equal(volume.existsSync("/out.wav"), false);
    });
  }
}

for (const limit of ["cancellation", "maxCpuMs", "maxMemoryBytes"] as const) {
  it(`WAV boolean input preserves ${limit} without replacing output`, async () => {
    const volume = Volume.fromJSON({ "/in": input, "/out.wav": "KEEP" });
    const controller = new AbortController();
    const reason = new Error("cancel WAV copy");
    if (limit === "cancellation") controller.abort(reason);
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({
      limits: { ...fixture.limits, ...(limit === "maxCpuMs" ? { maxCpuMs: -1 } : limit === "maxMemoryBytes" ? { maxMemoryBytes: 1 } : {}) }
    }), {
      command: "ffmpeg", args: ["-y", "-ignore_length", "yes", "-i", "/in", "-c:a", "copy", "/out.wav"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (limit === "cancellation") await assert.rejects(execution, error => error === reason);
    else if (limit === "maxCpuMs") await assert.rejects(execution, { name: "MediaLimitExceededError", limitName: limit });
    else {
      assert.equal((await execution).exitCode, 1);
      assert.ok(stderr.includes(limit), stderr);
    }
    assert.equal(volume.readFileSync("/out.wav", "utf8"), "KEEP");
  });
}
