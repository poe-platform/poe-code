import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { serializeFrameChecksum } from "./frame-checksum.js";
import { mpegProgramStreamAst } from "./mpeg-ps.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2: twelve MPEG-2 pictures with an authored timestamp jump.
const input = readFileSync(new URL("./fixtures/mpegps.mpg", import.meta.url));
const expected = readFileSync(new URL("./fixtures/mpegps.framecrc", import.meta.url), "utf8");
const normalize = (text: string) => text.split("\n").filter(line => !line.startsWith("#software:")).join("\n");

for (const explicit of [false, true]) {
  it(`copies MPEG program-stream packets with their native clock (${explicit ? "explicit" : "sniffed"})`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-v", "error", ...(explicit ? ["-f", "mpeg"] : []),
        "-i", "/in", "-c", "copy", "-f", "framecrc", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(normalize(volume.readFileSync("/out", "utf8") as string), normalize(expected));
  });
}

it("synchronously demuxes exact MPEG-2 packets without correcting the authored discontinuity", async () => {
  const budget = new MediaBudgetTracker();
  const doc = mpegProgramStreamAst.parse(input, { budget });
  const track = doc.tracks[0]!;
  assert.equal(track.timescale, 90000);
  assert.equal(track.samples.length, 12);
  assert.equal(track.samples[0]!.pts, 48600);
  assert.equal(track.samples[0]!.dts, 45000);
  assert.equal(track.samples[6]!.pts, 970200);
  assert.equal(track.samples[6]!.dts, 66600);
  const shifted = { ...doc, tracks: [{ ...track, samples: track.samples.map(sample => ({ ...sample,
    pts: sample.pts - 48600, dts: sample.dts - 48600 })) }] };
  const output = await serializeFrameChecksum(shifted, "framecrc", "", "copy", undefined, budget, 2, "copy");
  assert.equal(normalize(new TextDecoder().decode(output)), normalize(expected));
});

it("copies program-stream video through the synchronous command evaluator", () => {
  let output: Uint8Array | undefined;
  assert.equal(evalSyncFfmpeg(["-i", "/in", "-c", "copy", "/out.mkv"], undefined,
    path => path === "/in" ? input : undefined,
    (_path, bytes) => { output = bytes; return true; }), "");
  assert.ok(output);
  const track = parseMkv(output).tracks[0]!;
  assert.equal(track.samples.length, 12);
  assert.equal(track.samples[6]!.pts / track.timescale, 10.24);
});

it("reassembles a sequence start code split between PES packets", () => {
  const first = Buffer.from(input.subarray(0, 45));
  first.writeUInt16BE(12, 31); // Ten timestamp bytes followed by 00 00.
  const tail = input.subarray(45, 2048);
  const header = Buffer.from([0, 0, 1, 0xe0, 0, 0, 15]);
  header.writeUInt16BE(tail.length + 1, 4);
  const split = Buffer.concat([first, header, tail, input.subarray(2048)]);
  assert.deepEqual(mpegProgramStreamAst.parse(split).tracks, mpegProgramStreamAst.parse(input).tracks);
});

it("reads the same packets and timestamps from MPEG-2 pack and PES headers", () => {
  const packets: Buffer[] = [];
  for (let offset = 0; offset < input.length;) {
    const code = input[offset + 3];
    if (code === 0xba) {
      packets.push(Buffer.from([0, 0, 1, 0xba, 0x44, 0, 4, 0, 4, 1, 0x89, 0xc3, 0xf8, 0]));
      offset += 12;
      continue;
    }
    const end = offset + 6 + input.readUInt16BE(offset + 4);
    if (code === 0xe0) {
      const timed = input[offset + 6]! >> 4 === 3;
      const header = Buffer.from([0, 0, 1, 0xe0, 0, 0, 0x80, timed ? 0xc0 : 0, timed ? 10 : 0]);
      const payload = input.subarray(offset + (timed ? 6 : 7), end);
      header.writeUInt16BE(payload.length + 3, 4);
      packets.push(header, payload);
    } else packets.push(input.subarray(offset, end));
    offset = end;
  }
  assert.deepEqual(mpegProgramStreamAst.parse(Buffer.concat(packets)).tracks, mpegProgramStreamAst.parse(input).tracks);
});

it("keeps the destination intact when a packet limit interrupts the async command", async () => {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxSamplesPerTrack: 6 } }), {
    command: "ffmpeg", args: ["-y", "-i", "/in", "-c", "copy", "-f", "framecrc", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxSamplesPerTrack"), stderr);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});

for (const limits of [
  { maxInputBytes: input.length - 1 }, { maxStreams: 0 }, { maxSamplesPerTrack: 11 },
  { maxDurationSeconds: 1 }, { maxMemoryBytes: input.length + 512 },
  { maxMemoryBytes: input.length + 512 + 12 * 32 + 11 * 128 }
]) {
  it(`bounds program-stream ${JSON.stringify(limits)}`, () => {
    assert.throws(() => mpegProgramStreamAst.parse(input, { limits }),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
  });
}

it("checks CPU both while handling PES packets and while scanning pictures", () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("CPU exhausted"); };
  assert.throws(() => mpegProgramStreamAst.parse(input, { budget }), /CPU exhausted/);
  let scanning = false;
  const allocate = budget.allocateMemory.bind(budget);
  budget.allocateMemory = bytes => { allocate(bytes); if (bytes === 128) scanning = true; };
  budget.checkCpu = () => { if (scanning) throw new Error("CPU exhausted scanning pictures"); };
  assert.throws(() => mpegProgramStreamAst.parse(input, { budget }), /CPU exhausted scanning pictures/);
});

for (const [name, bytes] of [
  ["truncated pack", input.subarray(0, 11)],
  ["truncated PES", input.subarray(0, 2047)],
  ["invalid timestamp marker", Buffer.from(input).fill(0, 37, 38)],
  ["unsupported audio stream", Buffer.from(input).fill(0xc0, 30, 31)]
] as const) {
  it(`rejects ${name}`, () => assert.throws(() => mpegProgramStreamAst.parse(bytes)));
}
