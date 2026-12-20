import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { flacAst } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const bits of [16, 24]) {
  it(`encodes filtered ${bits}-bit FLAC with explicit raw precision`, async () => {
    const width = bits / 8;
    const pcm = Buffer.alloc(65 * 2 * width);
    for (let i = 0; i < 65; i++) for (let c = 0; c < 2; c++)
      pcm.writeIntLE(2 * ((i * 997 + c * 17111) % 2 ** (bits - 2) - 2 ** (bits - 3)), (i * 2 + c) * width, width);
    const expected = Buffer.alloc(62 * 2 * width);
    for (let i = 0; i < 62; i++) for (let c = 0; c < 2; c++)
      expected.writeIntLE(Math.floor(pcm.readIntLE(((64 - i) * 2 + c) * width, width) / 2), (i * 2 + c) * width, width);
    const volume = Volume.fromJSON({ "/in": pcm });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", `s${bits}le`, "-ar", "8000", "-ac", "2", "-i", "/in",
        "-af", "atrim=start_sample=3,areverse,volume=0.5:precision=double", "-c:a", "flac",
        "-sample_fmt", bits === 16 ? "s16" : "s32", "-bits_per_raw_sample", String(bits),
        "-metadata", "title=Próba 音", "-metadata", "artist=Żółw", "-f", "flac", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    const info = output.readBigUInt64BE(18);
    assert.equal(Number(info >> 44n), 8000);
    assert.equal(Number(info >> 41n & 7n) + 1, 2);
    assert.equal(Number(info >> 36n & 31n) + 1, bits);
    assert.equal(Number(info & 0xfffffffffn), 62);
    assert.deepEqual(output.subarray(26, 42), createHash("md5").update(expected).digest());
    const doc = flacAst().parse(output);
    assert.equal(doc.metadata.title, "Próba 音");
    assert.equal(doc.metadata.artist, "Żółw");
    const audio = doc.tracks[0]!.decodedAudio!;
    for (let i = 0; i < 62; i++) for (let c = 0; c < 2; c++)
      assert.equal(audio.channelData[c]![i], expected.readIntLE((i * 2 + c) * width, width) / 2 ** (bits - 1));
  });
}

// FFmpeg 7.0.2 flacenc.c selects 16 bits for s16 and 24 for s32 at normal
// compliance, independently of the signed-int raw precision request.
for (const sync of [false, true]) {
  it(`preserves FLAC precision negotiation (${sync ? "sync" : "async"})`, async () => {
    for (const format of [undefined, "s16", "s32"]) {
      let omitted: Buffer | undefined;
      for (const raw of [undefined, "16", "24", "0", "1", "32", "-1", "2147483647", "-2147483648"]) {
        const volume = Volume.fromJSON({ "/in": Buffer.from([1, 128, 255, 127, 3, 0, 253, 255]) });
        const args = ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-c:a", "flac",
          ...(format ? ["-sample_fmt", format] : []), ...(raw === undefined ? [] : ["-bits_per_raw_sample:a:0", raw]), "/out.flac"];
        if (sync) {
          assert.equal(evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "", args.join(" "));
        } else {
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
        }
        const output = volume.readFileSync("/out.flac") as Buffer;
        assert.equal(Number(output.readBigUInt64BE(18) >> 36n & 31n) + 1, format === "s32" ? 24 : 16);
        if (omitted) assert.deepEqual(output, omitted);
        else omitted = output;
      }
    }
  });

  it(`rejects invalid raw precision without writing output (${sync ? "sync" : "async"})`, async () => {
    for (const raw of ["", "abc", "16bits", "16.5", "NaN", "Infinity", "2147483648", "-2147483649", undefined]) {
      const volume = Volume.fromJSON({ "/in": Buffer.alloc(8) });
      const args = ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "/out.flac",
        "-bits_per_raw_sample", ...(raw === undefined ? [] : [raw])];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), undefined);
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes("bits_per_raw_sample"), stderr);
      }
      assert.equal(volume.existsSync("/out.flac"), false);
    }
  });
}
