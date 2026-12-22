import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, parseMp4 } from "@poe-code/mp4-ast";
import fixture from "./fixtures/matroska-stream-id.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const { name, maps, exitCode, streams } of fixture.cases) {
  it(`matches native stream IDs for ${name}`, async () => {
    const matroska = name.startsWith("mkv/");
    const input = Buffer.from(matroska ? fixture.inputs.mkv : fixture.inputs.mov, "hex");
    const source = (matroska ? parseMkv(input) : parseMp4(input)).tracks;
    assert.deepEqual(source.map(track => track.id), matroska ? [1, 2, 3, 4] : [7, 11]);
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-i", "/in", ...maps.flatMap(map => ["-map", map]),
        "-c", "copy", "-f", "matroska", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, exitCode, stderr);
    if (exitCode) {
      assert.ok(stderr.includes("matches no streams"), stderr);
      assert.equal(volume.existsSync("/out"), false);
      return;
    }
    const actual = parseMkv(volume.readFileSync("/out") as Buffer).tracks;
    assert.deepEqual(actual.map(track => ({
      type: track.type, codec: track.codecDescriptions[0]!.codecName, language: track.language
    })), streams);
    for (const track of actual) {
      const original = source.find(candidate => candidate.type === track.type && candidate.language === track.language)!;
      assert.deepEqual(track.samples.map(sample => sample.data), original.samples.map(sample => sample.data));
    }
  });
}
