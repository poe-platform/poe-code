import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

const data = new TextEncoder().encode("speaker notes\0\xff");
const attachment = { data, size: data.length, tags: { filename: "guide.txt", mimetype: "text/plain", title: "Speaker notes" } };
const source = parseMkv(readFileSync(new URL("./fixtures/mp4-ast/track-dispositions.mkv", import.meta.url)));
const input = serializeMkv({ ...source, attachments: [attachment] });
// FFmpeg n9.0.2-39-g7adfbe40dc-20261031 verified attachment tags, lengths and payloads.
const outputHashes: Record<string, string> = {
  "0": "2b8e3c74848c7eb07a74ef49bf0e18adfc9326623b9ce78825b28f6d8394553b",
  "0:a,1:t:0": "e0d2e670adaa68991956bb0f3cebca308e1a09f2847c2f909aa1b8fa4250e0bc",
  "0,1:t,-0:t": "2b8e3c74848c7eb07a74ef49bf0e18adfc9326623b9ce78825b28f6d8394553b",
  "0:a,0:t:99?": "abb19b82626f84d4c96a2ee56cb6a579220208d4905629fb80bd41c1c6520cf9",
  "0,-0:t": "839917872aaa44ed72b8bc9cbb8bfe91d0d8c430217f15e997a5b3fff443f043",
  "0:a": "abb19b82626f84d4c96a2ee56cb6a579220208d4905629fb80bd41c1c6520cf9",
  "": "9398dee433c91b1146a3b7ed0fffbc8e39fbcdf2b0bc983f4d5fe185d4549431"
};

for (const [maps, count, tracks] of [
  [["0"], 1, source.tracks.length],
  [["0:t:0"], 1, 0],
  [["0:a", "1:t:0"], 1, 2],
  [["0", "1:t", "-0:t"], 1, source.tracks.length],
  [["0:a", "0:t:99?"], 0, 2],
  [[`0:${source.tracks.length}`], 1, 0],
  [["0", "-0:t"], 0, source.tracks.length],
  [["0:a"], 0, 2],
  [[], 0, 2],
] as const) {
  it(`copies mapped Matroska attachments: ${maps.join(",") || "automatic"}`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mkv", input);
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-i", "/in.mkv", "-i", "/in.mkv", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "/out.mkv"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out.mkv") as Buffer;
    const actual = parseMkv(output);
    assert.equal(actual.tracks.length, tracks);
    if (!maps.length) assert.deepEqual(actual.tracks.map(track => track.type), ["audio", "subtitle"]);
    assert.equal(actual.attachments.length, count);
    if (count) {
      assert.deepEqual(actual.attachments[0]!.tags, attachment.tags);
      assert.deepEqual(Buffer.from(actual.attachments[0]!.data), Buffer.from(data));
    }
    if (tracks) assert.equal(createHash("sha256").update(output).digest("hex"), outputHashes[maps.join(",")]);
  });
}
