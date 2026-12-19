import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

const fixtures = [
  { name: "empty", channels: [[]] },
  { name: "silent", channels: [[0, 0], [0, 0]] },
  { name: "positive", channels: [[1000, 500, 1, 0]] },
  { name: "negative", channels: [[-1000, -500, -1, 0]] },
  { name: "balanced", channels: [[1000, -1000, 500, -500]] },
  { name: "asymmetric stereo", channels: [[1000, -500, 250, -125], [500, -750, 125, -250]] },
  { name: "negative-dominant stereo", channels: [[500, -1000, 250, -125], [250, -750, 125, -500]] },
  { name: "one active channel", channels: [[0, 0, 0, 0], [1000, -1000, 500, -500]] }
];
const targets = [undefined, 0, -3, -6.020599913279624, -120, 3];

// SoX 14.4.2 gain.c:start_drain uses both signed extrema, initialized to +/-1,
// and dB_to_linear; sox.h:SOX_ROUND_CLIP_COUNT rounds halves away from zero.
// This source-derived oracle needs no native executable or sample tolerance.
function normalized(channels: number[][], db = 0): number[][] {
  const samples = channels.flat();
  const gain = Math.min(2147483647 / Math.max(1, ...samples), -2147483648 / Math.min(-1, ...samples))
    * Math.exp(db * Math.LN10 * .05);
  return channels.map(channel => channel.map(sample => {
    const value = sample * gain;
    return Math.max(-2147483648, Math.min(2147483647, Math.trunc(value + (value < 0 ? -.5 : .5)))) || 0;
  }));
}

async function run(channels: number[][], effects: string[], stdin = false) {
  const fs = createMemoryFuseFileSystem();
  const input = encodeWav({
    sampleRate: 8000,
    channels: channels.map(channel => Float64Array.from(channel, sample => sample / 2 ** 31))
  }, { bitsPerSample: 32 });
  let reserved = 0;
  let peakMemory = 0;
  try {
    await writeFuseFile(fs, "/in.wav", input);
    const errors: Uint8Array[] = [];
    const result = await createSoxCommand().execute({
      command: "sox",
      args: ["-t", "wav", stdin ? "-" : "/in.wav", "-b", "32", "-e", "signed-integer", "/out.wav", ...effects],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {
        if (stdin) for (let offset = 0; offset < input.length; offset += 13)
          yield input.subarray(offset, offset + 13);
      })(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakMemory = Math.max(peakMemory, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    const stderr = Buffer.concat(errors).toString();
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(peakMemory > 0, "WASM memory is admitted through the shared budget");
    assert.equal(reserved, 0, "memory reservations are released");
    assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
    const pcm = decodePcm(await readFuseFile(fs, "/out.wav"));
    assert.equal(pcm.sampleRate, 8000);
    return { channels: pcm.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)), stderr };
  } finally {
    await fs.destroy();
  }
}

for (const fixture of fixtures) {
  test(`bundled SoX norm respects signed peaks: ${fixture.name}`, async () => {
    for (const db of targets) {
      const actual = await run(fixture.channels, ["norm", ...(db === undefined ? [] : [String(db)])]);
      assert.deepEqual(actual.channels, normalized(fixture.channels, db), `norm ${db ?? "(default)"}`);
      if (db === undefined || db <= 0) assert.equal(actual.stderr, "");
    }
  });
}

for (const effects of [["norm"], ["gain", "-n"]]) {
  for (const stdin of [false, true]) {
    test(`bundled SoX ${effects.join(" ")} preserves exact PCM32 endpoints (stdin=${stdin})`, async () => {
      const actual = await run([[1000, -1000, 500, -500], [500, -750, 125, -250]], effects, stdin);
      assert.deepEqual(actual, {
        channels: [[2147483647, -2147483647, 1073741824, -1073741824],
          [1073741824, -1610612735, 268435456, -536870912]],
        stderr: ""
      });
      const attenuated = await run([[-1000, 500, -250, 125]], [...effects, "-6.020599913279624"], stdin);
      assert.deepEqual(attenuated, { channels: [[-1073741824, 536870912, -268435456, 134217728]], stderr: "" });
    });
  }
}

for (const before of [false, true]) {
  test(`bundled SoX measures peaks ${before ? "before" : "after"} channel selection`, async () => {
    const channels = [[4000, -2000, 1000, -500], [1000, -1000, 500, -500]];
    const effects = before ? ["norm", "-3", "remix", "2"] : ["remix", "2", "norm", "-3"];
    const actual = await run(channels, effects);
    assert.deepEqual(actual, {
      channels: before ? [normalized(channels, -3)[1]!] : normalized([channels[1]!], -3),
      stderr: ""
    });
  });
}
