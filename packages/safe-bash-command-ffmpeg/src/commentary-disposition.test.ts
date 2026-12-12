import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, parseMp4, parseMp4Boxes, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Expected flags were verified with FFprobe n9.0.2-39-g7adfbe40dc.
it("writes MP4 commentary independently of defaults", async () => {
  const input = parseMkv(readFileSync(new URL("./fixtures/accessibility-audio.mkv", import.meta.url)));
  assert.notDeepEqual(input.tracks[0]!.samples[0]!.data, input.tracks[1]!.samples[0]!.data);
  const bytes = serializeMp4({ ...input, tracks: input.tracks.map((track, index) => ({ ...track, enabled: index === 0, language: index === 0 ? "eng" : "fra" })) });
  for (const [options, expected] of [
    [["-disposition:a:1", "comment"], [[1, 0], [0, 1]]],
    [["-disposition:a:1", "default+comment"], [[1, 0], [1, 1]]],
    [["-disposition:a:1", "comment+default"], [[1, 0], [1, 1]]],
    [["-disposition:a:1", "+comment"], [[1, 0], [0, 1]]],
    [["-disposition:a:1", "default+comment", "-disposition:a:1", "-comment"], [[1, 0], [1, 0]]],
    [["-disposition:a:1", "comment", "-disposition:a:1", "0"], [[1, 0], [0, 0]]]
  ] as const) {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mp4", bytes);
    const args = ["-y", "-i", "/in.mp4", "-map", "0:a", "-c", "copy", ...options, "/out.mp4"];
    assert.equal(evalSyncFfmpeg(args, undefined,
      path => volume.existsSync(path) ? new Uint8Array(volume.readFileSync(path) as Uint8Array) : undefined,
      (path, data) => { volume.writeFileSync(path, data); return true; }), undefined);
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { errors.push(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out.mp4") as Buffer;
    const actual = parseMp4(output);
    const tracks = parseMp4Boxes(output).find(box => box.type === "moov")!.children!.filter(box => box.type === "trak");
    assert.deepEqual(tracks.map((track, index) => {
      const kind = track.children?.find(box => box.type === "udta")?.children?.find(box => box.type === "kind");
      if (kind) assert.equal(Buffer.from(kind.payload).toString(), "\0\0\0\0urn:mpeg:dash:role:2011\0commentary\0");
      return [Number(actual.tracks[index]!.enabled), Number(kind !== undefined)];
    }), expected);
    assert.deepEqual(actual.tracks.map(track => track.language), ["eng", "fra"]);
    assert.deepEqual(actual.tracks.map(track => track.samples.map(sample => sample.data)), input.tracks.map(track => track.samples.map(sample => sample.data)));
  }
});
