import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 5.1.4 output, also checked against the n7.0.2 zero-side model.
// Equal stereo channels make gain changes exact, including buffered blocks and EOF.
const cases: { name: string; filter: string; inputHex: string; expectedHex: string }[] =
  JSON.parse(readFileSync(new URL("./crossfeed-input-gain-cases.json", import.meta.url), "utf8"));

for (const { name, filter, inputHex, expectedHex } of cases) {
  it(`timed crossfeed input gain: ${name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(inputHex, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", filter, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expectedHex, "hex"));
  });
}

for (const blockSize of [0, 8, 16]) {
  it(`crossfeed retains side history across input gain changes (block ${blockSize})`, async () => {
    const input = Buffer.alloc(53 * 4);
    const scaled = Buffer.alloc(input.length);
    for (let sample = 0; sample < 53; sample++) {
      for (let channel = 0; channel < 2; channel++) {
        const value = ((sample * (channel + 3)) % 17 - 8) * 256;
        input.writeInt16LE(value, sample * 4 + channel * 2);
        scaled.writeInt16LE(value * (sample >= 16 && sample < 32 ? 0.5 : 1), sample * 4 + channel * 2);
      }
    }
    const volume = Volume.fromJSON({ "/input": input, "/scaled": scaled });
    for (const source of ["input", "scaled"]) {
      // Rejected and mistargeted commands must preserve the last valid gain.
      const commands = source === "input"
        ? "asendcmd=c='0.001 crossfeed@other level_in 0;0.002 crossfeed@c level_in 0.5;" +
          "0.003 crossfeed@c level_in -1;0.003 crossfeed@c level_in 2;" +
          "0.003 crossfeed@c level_in NaN;0.003 crossfeed@c level_in invalid;0.004 crossfeed@c level_in 1',"
        : "";
      const filter = `asetnsamples=n=8:p=0,${commands}crossfeed@c=level_in=1:block_size=${blockSize}`;
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", `/${source}`,
          ...(blockSize === 0 ? ["-filter_complex", `[0:a]${filter}[a]`, "-map", "[a]"] : ["-af", filter]),
          "-f", "s16le", `/${source}.out`],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    assert.deepEqual(volume.readFileSync("/input.out"), volume.readFileSync("/scaled.out"));
  });
}
