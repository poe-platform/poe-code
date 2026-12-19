import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm, encodeWav } from "../src/audio-ast.js";

// SoX 14.4.2 biquads.c one-pole recurrence and biquad.c output rounding.
// Feedback retains double precision; only emitted PCM32 samples are rounded.
function expectedSamples(samples: readonly number[], effect: string, hz: number, sampleRate: number) {
  const decay = Math.exp(-2 * Math.PI * hz / sampleRate);
  const gain = effect === "lowpass" ? 1 - decay : (1 + decay) / 2;
  let previousInput = 0, previousOutput = 0;
  return samples.map(sample => {
    const output = gain * sample - (effect === "highpass" ? gain * previousInput : 0)
      + decay * previousOutput;
    previousInput = sample;
    previousOutput = output;
    const rounded = output < 0 ? -Math.floor(-output + 0.5) : Math.floor(output + 0.5);
    return Math.max(-2147483648, Math.min(2147483647, rounded)) || 0;
  });
}

const left = Array.from({ length: 96 }, (_, frame) => frame === 0 ? 536870912 : frame === 31 ? -268435456 : 0);
const right = Array.from({ length: 96 }, (_, frame) => frame === 7 ? -134217728 : frame === 55 ? 67108864 : 0);
const silent = Array<number>(96).fill(0);

for (const effect of ["highpass", "lowpass"]) {
  for (const sampleRate of [8000, 48000]) {
    const fixtures = [
      ...[
        { name: "mono", channels: [left] },
        { name: "distinct stereo", channels: [left, right] },
        { name: "silent second channel", channels: [left, silent] }
      ].flatMap(layout => [false, true].map(stdin => ({
        ...layout, stdin, offset: 0, maxFileBytes: undefined
      }))),
      { name: "below Nyquist", channels: [left], stdin: false, offset: -1, maxFileBytes: undefined },
      { name: "above Nyquist", channels: [left], stdin: false, offset: 1, maxFileBytes: undefined },
      { name: "file limit", channels: [left], stdin: false, offset: 0, maxFileBytes: 1 }
    ];
    for (const fixture of fixtures) {
      test(`published SoX ${effect} -1 at ${sampleRate} Hz: ${fixture.name}, stdin=${fixture.stdin}`, async () => {
        const fs = createMemoryFuseFileSystem();
        const hz = sampleRate / 2 + fixture.offset;
        const input = encodeWav({ sampleRate,
          channels: fixture.channels.map(samples => Float64Array.from(samples, sample => sample / 2 ** 31))
        }, { bitsPerSample: 32 });
        try {
          await writeFuseFile(fs, "/in.wav", input);
          const errors: Uint8Array[] = [];
          const result = await createSoxCommand({
            limits: fixture.maxFileBytes === undefined ? {} : { maxFileBytes: fixture.maxFileBytes }
          }).execute({
            command: "sox", cwd: "/", env: {}, fs,
            args: ["-D", "-t", "wav", fixture.stdin ? "-" : "/in.wav", "-b", "32", "/out.wav",
              effect, "-1", String(hz)],
            signal: new AbortController().signal,
            stdin: (async function* () {
              if (fixture.stdin) for (let offset = 0; offset < input.length; offset += 31)
                yield input.subarray(offset, offset + 31);
            })(),
            stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
            stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          });
          const stderr = Buffer.concat(errors).toString();
          assert.deepEqual(await readFuseFile(fs, "/in.wav"), input);
          if (fixture.offset > 0 || fixture.maxFileBytes !== undefined) {
            assert.equal(result.exitCode, fixture.offset > 0 ? 2 : 1, stderr);
            assert.match(stderr, fixture.offset > 0 ? /Nyquist/ : /file.*limit/i);
            return;
          }
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const output = decodePcm(await readFuseFile(fs, "/out.wav"));
          assert.equal(output.sampleRate, sampleRate);
          assert.deepEqual(
            output.channels.map(channel => Array.from(channel, sample => sample * 2 ** 31)),
            fixture.channels.map(samples => expectedSamples(samples, effect, hz, sampleRate))
          );
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
