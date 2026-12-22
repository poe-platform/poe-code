import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { mpegProgramStreamAst } from "./mpeg-ps.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recording; inspect the wire format without native tools.
const input = readFileSync(new URL("./fixtures/mpeg-ps.mp3", import.meta.url));
const reference = JSON.parse(readFileSync(new URL("./fixtures/mpeg-ps.json", import.meta.url), "utf8")) as
  { id: number; header: string }[];
const source = allMediaAsts().find(plugin => plugin.id === "mp3")!.parse(input, { decodeAudio: false });

function timestamp(bytes: Uint8Array) {
  assert.equal(bytes[0]! & 1, 1);
  assert.equal(bytes[2]! & 1, 1);
  assert.equal(bytes[4]! & 1, 1);
  return (bytes[0]! & 14) * 536870912 + bytes[1]! * 4194304 +
    (bytes[2]! & 254) * 16384 + bytes[3]! * 128 + (bytes[4]! >> 1);
}

function inspect(bytes: Buffer) {
  const pts: number[] = [];
  const payload: Buffer[] = [];
  let packs = 0, systems = 0;
  for (let offset = 0; offset < bytes.length;) {
    assert.equal(bytes.readUIntBE(offset, 3), 1, `start code at ${offset}`);
    const id = bytes[offset + 3];
    if (id === 0xba) {
      assert.equal(bytes[offset + 4]! >> 4, 2, "MPEG-1 pack header");
      timestamp(bytes.subarray(offset + 4, offset + 9));
      packs++;
      offset += 12;
      continue;
    }
    const end = offset + 6 + bytes.readUInt16BE(offset + 4);
    assert.ok(end <= bytes.length);
    if (id === 0xbb) systems++;
    else if (id === 0xc0) {
      let start = offset + 6;
      while (bytes[start] === 255) start++;
      if (bytes[start]! >> 4 === 2) {
        pts.push(timestamp(bytes.subarray(start, start + 5)));
        start += 5;
      } else assert.equal(bytes[start++], 15, "PES without timestamp");
      payload.push(bytes.subarray(start, end));
    } else assert.equal(id, 0xbe, "padding stream");
    offset = end;
  }
  assert.ok(packs > 0);
  assert.ok(systems > 0);
  return { pts, payload: Buffer.concat(payload) };
}

async function run(sync: boolean, limits = {}, extra: string[] = []) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  const args = ["-y", "-v", "error", "-f", "mp3", "-i", "/in", "-c", "copy", ...extra, "-f", "mpeg", "/out"];
  let stderr = "";
  const success = sync ? evalSyncFfmpeg(args, undefined,
    path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }) === "" :
    (await executeWithVolume(createFfmpegCommand({ limits }), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume)).exitCode === 0;
  return { success, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const sync of [false, true]) {
  it(`copies MP3 into MPEG program stream with default preload (sync=${sync})`, async () => {
    const result = await run(sync);
    assert.equal(result.success, true, result.stderr);
    assert.equal(result.bytes.readUInt32BE(0), 0x1ba);
    const { pts, payload } = inspect(result.bytes);
    assert.deepEqual(pts, reference.filter(packet => packet.id === 0xc0)
      .map(packet => timestamp(Buffer.from(packet.header, "hex").subarray(6))));
    assert.equal(pts[0], 45000);
    assert.deepEqual(payload, Buffer.concat(source.tracks[0]!.samples.map(sample => sample.data)));
    assert.ok(pts.every((value, i) => i === 0 || value > pts[i - 1]!));
  });
}

it("checks MPEG output bytes before replacing the destination", async () => {
  const result = await run(false, { maxOutputBytes: 2048 });
  assert.equal(result.success, false);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.bytes.toString(), "KEEP");
});

it("checks MPEG allocation and CPU budgets before publication", () => {
  assert.throws(() => mpegProgramStreamAst.serialize(source, {
    audioCodec: "copy", limits: { maxMemoryBytes: 6143 }
  }), /maxMemoryBytes/);
  const budget = new MediaBudgetTracker();
  const reason = new Error("CPU budget expired while muxing");
  budget.checkCpu = () => { if (budget.getStats().currentMemoryBytes) throw reason; };
  assert.throws(() => mpegProgramStreamAst.serialize(source, { audioCodec: "copy", budget }), error => error === reason);
});

for (const length of [1, 1994, 1995, 2010, 2011, 4035, 4036, 6060]) {
  it(`preserves ${length} payload bytes across PES stuffing and sector boundaries`, () => {
    const sample = source.tracks[0]!.samples[0]!;
    const payload = Buffer.alloc(length, 0x56);
    const doc = { ...source, tracks: [{ ...source.tracks[0]!, samples: [{ ...sample, data: payload }] }] };
    const bytes = Buffer.from(mpegProgramStreamAst.serialize(doc, { audioCodec: "copy" }));
    assert.equal(bytes.length % 2048, 0);
    const parsed = inspect(bytes);
    assert.deepEqual(parsed.payload, payload);
    assert.deepEqual(parsed.pts, [45000]);
  });
}

it("rejects unsupported MPEG codecs before replacing the destination", async () => {
  const result = await run(false, {}, ["-c:a", "pcm_s16le"]);
  assert.equal(result.success, false);
  assert.equal(result.bytes.toString(), "KEEP");
});
