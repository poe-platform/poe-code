import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { movAst, createSyntheticMp4, type MediaDocument, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(maps: string[], limits?: MediaResourceLimits, picturesOnly = false, pictureDisposition = "attached_pic") {
  const volume = Volume.fromJSON({
    "/in.mov": Buffer.from(createSyntheticMp4({ width: 2, height: 2, fps: 1, frameCount: 1, includeAudio: false })),
    "/out.mov": "unchanged",
  });
  let output: MediaDocument | undefined;
  const ast = movAst();
  const asts = [{
    ...ast,
    serialize(doc: MediaDocument, options?: Parameters<typeof ast.serialize>[1]) {
      output = doc;
      return ast.serialize(doc, options);
    },
    parse(bytes: Uint8Array, options?: Parameters<typeof ast.parse>[1]) {
      const doc = ast.parse(bytes, options);
      const video = doc.tracks.find(track => track.type === "video")!;
      return { ...doc, tracks: [
        { ...video, id: 1, language: "eng", disposition: { [pictureDisposition]: 1 } },
        { ...video, id: 2, language: "fra", disposition: { attached_pic: Number(picturesOnly) } },
      ] };
    },
  }];
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ asts, ...(limits ? { limits } : {}) }), {
    command: "ffmpeg", args: ["-y", "-i", "/in.mov", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "/out.mov"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  }, volume);
  return { ...result, stderr, volume, output };
}

for (const [maps, languages] of [
  [["0:V"], ["fra"]],
  [["0:v"], ["eng", "fra"]],
  [["0:V:0"], ["fra"]],
  [["0:V?"], ["fra"]],
  [["0:V:0?"], ["fra"]],
  [["0:V:1?", "0:v:0"], ["eng"]],
  [["0:v", "-0:V"], ["eng"]],
] as const) {
  it(`maps video pictures with ${maps.join(" ")}`, async () => {
    const result = await run([...maps]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output?.tracks.map(track => track.language), languages);
  });
}

for (const [map, picturesOnly] of [["0:V:1", false], ["0:V", true]] as const) {
  it(`rejects unmatched ${map} before writing output (pictures only: ${picturesOnly})`, async () => {
    const result = await run([map], undefined, picturesOnly);
    assert.equal(result.exitCode, 234, result.stderr);
    assert.match(result.stderr, /matches no streams/);
    assert.equal(result.volume.readFileSync("/out.mov", "utf8"), "unchanged");
  });
}

it("ignores an optional unmatched V map before an explicit picture map", async () => {
  const result = await run(["0:V?", "0:v:0"], undefined, true);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output?.tracks.map(track => track.language), ["eng"]);
});

for (const limits of [{ maxStreams: 0 }, { maxOutputBytes: 1 }]) {
  it(`preserves mapping limits ${JSON.stringify(limits)}`, async () => {
    const result = await run(["0:V"], limits);
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.volume.readFileSync("/out.mov", "utf8"), "unchanged");
  });
}

it("excludes timed thumbnails before applying the video ordinal", async () => {
  const result = await run(["0:V:0"], undefined, false, "timed_thumbnails");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output?.tracks.map(track => track.language), ["fra"]);
});
