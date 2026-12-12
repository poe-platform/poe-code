import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAudio } from "@poe-code/audio-ast";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

const audio = readFileSync(new URL("./fixtures/metadata-16.flac", import.meta.url));
const art = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEklEQVR4nGP8w4AdsOAQH6QSANBkARqrv8JBAAAAAElFTkSuQmCC", "base64");

for (const attached of [true, false]) {
  it(`FLAC ${attached ? "attaches marked" : "omits unmarked"} mapped PNG streams`, async () => {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.flac", audio);
    volume.writeFileSync("/cover.png", art);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error", "-i", "/in.flac", "-i", "/cover.png", "-map", "0:a", "-map", "1:v", "-c", "copy",
        ...(attached ? ["-disposition:v:0", "attached_pic"] : []), "/out.flac"],
      cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out.flac") as Buffer;
    const parsed = parseAudio(output);
    assert.equal(parsed.pictures.length, attached ? 1 : 0);
    if (attached) assert.deepEqual(Buffer.from(parsed.pictures[0]!.data), art);
    assert.deepEqual(parsed.nodes.find(node => node.type === "FRAMES")!.data,
      parseAudio(audio).nodes.find(node => node.type === "FRAMES")!.data);
    // FFmpeg n9.0.2-39-g7adfbe40dc-20261031 identified the marked PNG as an 8x8
    // attached picture and decoded audio/art identically to their originals.
    assert.equal(createHash("sha256").update(output).digest("hex"), attached
      ? "7c645ce35652383ea7301a1e9170c458a4dc99335e7c9b2c3b6a71586e64904e"
      : "f2c69693e64abb4bcca2d458db75574d2a165535670ae2d3e11635e20b055d44");
  });
}
