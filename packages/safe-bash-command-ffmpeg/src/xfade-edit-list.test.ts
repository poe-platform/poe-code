import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { decodeH264Samples, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/xfade-edit-list.json" with { type: "json" };

const rawOptions = ["-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/joined.raw"];

it("records identical encoded packets with and without input edit lists", () => {
  for (const [path, input] of Object.entries(fixture.inputs)) {
    const edited = parseMp4(Buffer.from(input.edited, "base64"));
    const unedited = parseMp4(Buffer.from(input.unedited, "base64"));
    const track = edited.tracks[0]!;
    assert.equal(edited.timescale, 1000);
    assert.deepEqual(track.editList, [{ segmentDuration: path === "/a.mp4" ? 4000 : 3000,
      mediaTime: 0, mediaRateInteger: 1, mediaRateFraction: 0 }]);
    assert.equal(unedited.tracks[0]!.editList?.length ?? 0, 0);
    assert.deepEqual(track.samples.map(sample => sample.data), unedited.tracks[0]!.samples.map(sample => sample.data));
  }
});

for (const raw of [false, true]) {
  it(`xfade preserves the complete five-second ${raw ? "native raw output" : "README MP4"} after input edits`, async () => {
    const outputs: Buffer[] = [];
    for (const edits of ["edited", "unedited"] as const) {
      const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.inputs)
        .map(([path, input]) => [path, Buffer.from(input[edits], "base64")])));
      const args = raw ? [...fixture.args.slice(0, -1), ...rawOptions] : fixture.args;
      await execute(volume, args);
      const bytes = volume.readFileSync(args.at(-1)!) as Buffer;
      outputs.push(bytes);
      if (raw) {
        assert.equal(bytes.length, fixture.raw.bytes);
        assert.equal(createHash("sha256").update(bytes).digest("hex"), fixture.raw.sha256);
        assert.deepEqual(fixture.raw.tailLumaRows.map((_, index) => [...bytes.subarray((16 + index) * 768, (16 + index) * 768 + 16)]),
          fixture.raw.tailLumaRows);
      } else {
        const doc = parseMp4(bytes);
        const track = doc.tracks[0]!;
        assert.equal(doc.durationSeconds, 5);
        assert.equal(track.samples.length, 20);
        const frames = [...decodeH264Samples(track.samples, track.codecDescriptions, track.width!, track.height!, track.timescale)];
        assert.equal(frames.length, 20);
        assert.equal(frames.at(-1)!.ptsSeconds + frames.at(-1)!.durationSeconds, 5);
        // Decode the serialized output through its presentation edits as well.
        await execute(volume, ["-i", "/joined.mp4", ...rawOptions]);
        assert.equal((volume.readFileSync("/joined.raw") as Buffer).length, fixture.raw.bytes);
      }
    }
    assert.deepEqual(outputs[0], outputs[1]);
  });
}

it("xfade still excludes hidden input preroll before building its new timeline", async () => {
  const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.inputs)
    .map(([path, input]) => [path, Buffer.from(input.edited, "base64")])));
  const second = parseMp4(volume.readFileSync("/b.mp4") as Buffer);
  volume.writeFileSync("/b.mp4", serializeMp4({ ...second, tracks: second.tracks.map(track => ({ ...track,
    editList: [{ segmentDuration: 2500, mediaTime: track.timescale / 2, mediaRateInteger: 1, mediaRateFraction: 0 }]
  })) }));
  await execute(volume, [...fixture.args.slice(0, -1), ...rawOptions]);
  const bytes = volume.readFileSync("/joined.raw") as Buffer;
  assert.equal(bytes.length, 18 * 768, "two hidden input frames must not enter the transition");
  assert.deepEqual([...bytes.subarray(17 * 768, 17 * 768 + 16)], fixture.raw.tailLumaRows.at(-1));
});

async function execute(volume: Volume, args: string[]) {
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
}
