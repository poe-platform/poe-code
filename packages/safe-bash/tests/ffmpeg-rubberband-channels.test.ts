import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded stereo inputs: 400 Hz left, 640 Hz right, PCM16 at 16 kHz.
// Native FFmpeg 7 recordings used a different Rubber Band build. Check the
// independent frequency oracle and joint/apart behavior, not build-specific PCM.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-rubberband-channels.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string;
}[];

for (const joint of cases.filter(fixture => fixture.name.includes("channels=together"))) {
  test(`bundled ${joint.name} preserves distinct shifted stereo tones`, async t => {
    const control = cases.find(fixture => fixture.name === joint.name.replace("channels=together", "control"));
    assert.ok(control);
    const outputs: Buffer[] = [];
    for (const fixture of [joint, control]) {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args,
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length / 4, Math.round(input.length / 4 / 1.1), "tempo-adjusted frame count");
      for (const channel of [0, 1]) {
        const power = (frequency: number) => {
          let real = 0, imaginary = 0;
          for (let i = 0; i < output.length / 4; i++) {
            const sample = output.readInt16LE(i * 4 + channel * 2);
            const angle = 2 * Math.PI * frequency * i / 16000;
            real += sample * Math.cos(angle);
            imaginary += sample * Math.sin(angle);
          }
          return real * real + imaginary * imaginary;
        };
        const target = channel === 0 ? 500 : 800;
        let peak = 0, energy = 0;
        for (let frequency = target - 12; frequency <= target + 12; frequency += 2) {
          const candidate = power(frequency);
          if (candidate > energy) { energy = candidate; peak = frequency; }
        }
        assert.ok(Math.abs(peak - target) <= 6, `channel ${channel} peak ${peak} Hz`);
        assert.ok(energy > 100 * power(target / 1.25), `channel ${channel} pitch shift dominates original tone`);
      }
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.equal(outputs[0]!.length, outputs[1]!.length, "channel modes preserve the same duration");
    assert.notDeepEqual(outputs[0], outputs[1], "joint processing changes samples compared with apart processing");
  });
}

for (const stop of ["cancel", "budget"]) test(`bundled joint stereo processing stops on ${stop}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0];
  await writeFuseFile(fs, "/in", Buffer.from(fixture!.inputHex, "hex"));
  const controller = new AbortController();
  const reason = new Error(`stop joint stereo processing: ${stop}`);
  let writes = 0, reserved = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
      "-af", "rubberband=tempo=1.1:pitch=1.25:channels=together", "-f", "s16le", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.ok(bytes.length > 0);
      assert.ok(reserved > 0);
      writes++;
      if (stop === "cancel") controller.abort(reason);
    } },
    stderr: { async write() {} },
    checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
