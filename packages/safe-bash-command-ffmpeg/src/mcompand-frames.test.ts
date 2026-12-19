import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";
import cases from "./mcompand-frame-cases.json" with { type: "json" };

// Recorded FFmpeg PCM16 bytes, including single-frame controls for each short tail.
for (const fixture of cases) {
  it(`mcompand preserves crossover history across audio frames: ${fixture.name}`, async () => {
    const output = await run(Buffer.from(fixture.inputHex, "hex"), fixture.filter, fixture.channels);
    assert.equal(output.length, fixture.frames * fixture.channels * 2);
    assert.equal(output.toString("hex"), fixture.expected);
  });
}

async function run(input: Buffer, filter: string, channels = 2, graph = false) {
  const fs = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-f", "s16le", "-ar", "48000", "-ac", String(channels), "-i", "/in",
      ...(graph ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
      "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, fs);
  assert.equal(result.exitCode, 0, stderr);
  return fs.readFileSync("/out") as Buffer;
}

it("mcompand uses default 4096-sample raw decoder frames and graph framing", async () => {
  // Silence places the recorded 64+3 samples at the default decoder boundary.
  const silence = Buffer.alloc(4032 * 4);
  const fixture = cases.find(item => item.name === "2ch-67-64")!;
  const input = Buffer.concat([silence, Buffer.from(fixture.inputHex, "hex")]);
  const expected = Buffer.concat([silence, Buffer.from(fixture.expected, "hex")]);
  assert.deepEqual(await run(input, "mcompand"), expected);
  assert.deepEqual(await run(input, "mcompand", 2, true), expected);
  assert.deepEqual(await run(input, "asetnsamples=n=4096:p=0,mcompand", 2, true), expected);
  const single = cases.find(item => item.name === "2ch-67-128")!;
  assert.deepEqual(await run(input, "asetnsamples=n=8192:p=0,mcompand"),
    Buffer.concat([silence, Buffer.from(single.expected, "hex")]));
});

it("mcompand retains aligned stereo and mono controls, including one-sample frames", async () => {
  const fixture = cases[0]!;
  const input = Buffer.from(fixture.inputHex, "hex");
  const expected = Buffer.from(fixture.expected, "hex");
  assert.deepEqual(await run(input.subarray(0, 64 * 4), "asetnsamples=n=32:p=0,mcompand"), expected.subarray(0, 64 * 4));
  const mono = Buffer.alloc(fixture.frames * 2), monoExpected = Buffer.alloc(fixture.frames * 2);
  for (let i = 0; i < fixture.frames; i++) {
    mono.writeInt16LE(input.readInt16LE(i * 4), i * 2);
    monoExpected.writeInt16LE(expected.readInt16LE(i * 4), i * 2);
  }
  for (const size of [1, 64, 128]) {
    assert.deepEqual(await run(mono, `asetnsamples=n=${size}:p=0,mcompand`, 1), monoExpected);
  }
});
