import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, parseMp4Boxes } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const input = readFileSync(new URL("./fixtures/mp4-ast/packet-positions-faststart.mp4", import.meta.url));
const packets = parseMp4(input).tracks.map(track => track.samples.map(sample => new Uint8Array(sample.data)));

for (const [flags, fragmented, empty, faststart] of [
  [[], false, false, false],
  [["-empty_moov-frag_keyframe"], false, false, false],
  [["+empty_moov+frag_keyframe", "-empty_moov-frag_keyframe"], false, false, false],
  [["+empty_moov+frag_keyframe-empty_moov-frag_keyframe"], false, false, false],
  [["+empty_moov+frag_keyframe", "faststart"], false, false, true],
  [["+frag_every_frame+empty_moov", "-frag_every_frame-empty_moov"], false, false, false],
  [["+dash", "-dash"], false, false, false],
  [["+dash+global_sidx", "faststart"], false, false, true],
  [["+empty_moov+frag_keyframe"], true, true, false],
  [["-empty_moov-frag_keyframe+empty_moov"], true, true, false],
  [["+empty_moov+frag_every_frame", "-empty_moov"], true, false, false],
  [["+empty_moov+frag_every_frame", "-frag_every_frame"], true, true, false],
] as const) {
  for (const sync of [false, true]) {
    it(`copies packets with final MOV flags ${JSON.stringify(flags)} (sync=${sync})`, async () => {
      const volume = Volume.fromJSON({ "/in.mp4": input });
      const args = ["-y", "-i", "/in.mp4", "-c", "copy", ...flags.flatMap(flag => ["-movflags", flag]), "/out.mp4"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const bytes = new Uint8Array(volume.readFileSync("/out.mp4") as Buffer);
      const boxes = parseMp4Boxes(bytes);
      const firstFragment = boxes.find(box => box.type === "moof");
      assert.equal(firstFragment !== undefined, fragmented);
      if (flags.at(-1) === "-frag_every_frame") {
        assert.equal(boxes.filter(box => box.type === "moof").length, 1);
      }
      if (firstFragment) {
        assert.equal(parseMp4(bytes.subarray(0, firstFragment.offset)).tracks[0]!.samples.length === 0, empty);
      } else {
        assert.equal(boxes.findIndex(box => box.type === "moov") < boxes.findIndex(box => box.type === "mdat"), faststart);
      }
      assert.deepEqual(parseMp4(bytes).tracks.map(track => track.samples.map(sample => new Uint8Array(sample.data))), packets);
    });
  }
}

for (const sync of [false, true]) {
  it(`keeps explicit fragment duration when MOV flags are cleared (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": input });
    const args = ["-y", "-i", "/in.mp4", "-c", "copy", "-frag_duration", "200000", "-movflags", "+empty_moov+frag_keyframe", "-movflags", "-empty_moov-frag_keyframe", "/out.mp4"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = new Uint8Array(volume.readFileSync("/out.mp4") as Buffer);
    const fragment = parseMp4Boxes(bytes).find(box => box.type === "moof");
    assert.ok(fragment);
    assert.equal(parseMp4(bytes.subarray(0, fragment.offset)).tracks[0]!.samples.length, 1);
    assert.deepEqual(parseMp4(bytes).tracks.map(track => track.samples.map(sample => new Uint8Array(sample.data))), packets);
  });
}
