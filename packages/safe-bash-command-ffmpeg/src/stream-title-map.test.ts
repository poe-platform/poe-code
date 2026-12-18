import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const [maps, titles, selected] of [
  [["0:m:title:main"], true, [0]],
  [["0:a:m:title:commentary:alternate"], true, [1]],
  [["0:m:TITLE:main"], true, [0]],
  [["0:m:title"], true, [0, 1]],
  [["0:m:title:missing"], true, []],
  [["0:m:title"], false, []],
  [["0:m:title:main"], false, []],
  [["0:v:m:title:main"], true, []],
  [["0:a", "-0:m:title:main"], true, [1]],
  [["0:a:1", "0:m:title:missing?"], true, [1]],
  [["0:m:language:fra"], true, [1]],
  [["0:m:language"], true, [0, 1]]
] as const) {
  it(`maps ${maps.join(" ")} with titles=${titles} and preserves selected packets`, async () => {
    const doc = parseMp4(createSyntheticMp4({ frameCount: 2, includeAudio: true }));
    const audio = doc.tracks.find(track => track.type === "audio")!;
    const tracks = ["main", "commentary:alternate"].map((title, index) => ({
      ...audio, id: index + 1, language: index === 0 ? "eng" : "fra",
      metadata: titles ? { title } : {},
      samples: audio.samples.slice(0, index + 1)
    }));
    const input = serializeMkv({ ...doc, tracks });
    const source = parseMkv(Buffer.from(input)).tracks;
    assert.deepEqual(source.map(track => track.metadata?.title), titles ? ["main", "commentary:alternate"] : [undefined, undefined]);
    assert.notDeepEqual(source[0]!.samples.map(sample => sample.data), source[1]!.samples.map(sample => sample.data));
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mkv", input);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/in.mkv", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "/out.mkv"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (selected.length === 0) {
      assert.equal(result.exitCode, 234);
      assert.ok(stderr.includes("matches no streams"), stderr);
      assert.equal(volume.existsSync("/out.mkv"), false);
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    const actual = parseMkv(volume.readFileSync("/out.mkv") as Buffer).tracks;
    assert.deepEqual(actual.map(track => track.language), selected.map(index => source[index]!.language));
    assert.deepEqual(actual.map(track => track.metadata?.title), selected.map(index => source[index]!.metadata?.title));
    assert.deepEqual(actual.map(track => track.samples.map(sample => sample.data)),
      selected.map(index => source[index]!.samples.map(sample => sample.data)));
  });
}
