import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-aevalsrc-packets.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16: both 13-sample aliases and the 256-sample control.
const cases = reference.map(({ option, args, hex }) => ({ name: option, args, expected: Buffer.from(hex, "hex") }));
for (const option of ["n", "nb_samples"]) {
  cases.push({ name: `${option} stops a one-hour source after one packet`,
    args: ["-v", "error", "-f", "lavfi", "-i", `aevalsrc=sin(n*0.2):d=3600:${option}=13:s=8000`,
      "-frames:a", "1", "-f", "s16le", "/out"], expected: Buffer.from(reference[0]!.hex, "hex") });
}
const mono = Buffer.from(reference[0]!.hex, "hex");
const stereo = Buffer.alloc(mono.length * 2);
for (let i = 0; i < mono.length; i += 2) {
  mono.copy(stereo, i * 2, i, i + 2);
  mono.copy(stereo, i * 2 + 2, i, i + 2);
}
cases.push({ name: "one packet contains exactly 13 samples per channel",
  args: ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=sin(n*0.2)|sin(n*0.2):d=0.032:n=13:s=8000",
    "-frames:a", "1", "-f", "s16le", "/out"], expected: stereo });
for (const inline of [false, true]) {
  cases.push({ name: `retains later packets for ${inline ? "inline" : "output"} filters`,
    args: ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=sin(n*0.2):d=0.032:n=13:s=8000" +
      (inline ? ",asetnsamples=n=26:p=0" : ""), ...(inline ? [] : ["-af", "asetnsamples=n=26:p=0"]),
      "-frames:a", "1", "-f", "s16le", "/out"],
    expected: Buffer.from(reference[2]!.hex, "hex").subarray(0, 52) });
}

for (const { name, args, expected } of cases) {
  test(`bundled aevalsrc packet framing: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: expected.length } }).execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
