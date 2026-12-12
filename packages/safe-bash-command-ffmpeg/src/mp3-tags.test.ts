import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseAudio } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const input = readFileSync(new URL("./fixtures/copy-mono.mp3", import.meta.url));
// Output containers verified with FFmpeg n9.0.2-39-g7adfbe40dc-20261031, sync and async.
const outputHashes: Record<string, string> = {
  "4:0": "a03a38d83cc78433725af1e923afd5970dca66bda1450bd358b1d1edbc05550b",
  "4:1": "fb885e77e7fc7b150efd99fa19df7c6067c6834abeb63a0d8ce68d2627ec1c6a",
  "0:0": "1ee58d36775796ce84eae69fa2279ce37cd344a6015ad52062a848f46e7d667c",
  "0:1": "eebbc0d53ccbd0ed90c899c32285a9124b6f562f8105db594b53881925e165d0",
  "3:0": "96989187d6c249b142d66368629f30289d0a78e7deaa60ce205713f62f92718a",
  "3:1": "d3ca35dfb1c276f5f264962237f86ef6f9fd92a6ebaeb39fc3c0d29caddca0cf"
};

for (const version of [undefined, "0", "3", "4", "2", "bogus"]) {
  for (const trailer of ["0", "1"]) {
    it(`MP3 tags: version ${version ?? "default"}, ID3v1 ${trailer}`, async () => {
      const valid = version !== "2" && version !== "bogus";
      for (const sync of [true, false]) {
        const volume = Volume.fromJSON({ "/in.mp3": input });
        const args = ["-v", "error", "-i", "/in.mp3", "-c", "copy",
          "-metadata", "title=Meeting", "-metadata", "artist=Alice", "-metadata", "comment=Draft",
          ...(version === undefined ? [] : ["-id3v2_version", version]), "-write_id3v1", trailer, "/out.mp3"];
        let stderr = "";
        if (sync) {
          const result = evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
          assert.equal(result, valid ? "" : undefined);
        } else {
          const result = await executeWithVolume(createFfmpegCommand(), {
            args, cwd: "/", env: {}, signal: new AbortController().signal,

            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume);
          assert.equal(result.exitCode === 0, valid, stderr);
        }
        assert.equal(volume.existsSync("/out.mp3"), valid);
        if (!valid) continue;
        const output = volume.readFileSync("/out.mp3") as Buffer;
        assert.equal(output.subarray(0, 3).toString() === "ID3", version !== "0");
        if (version !== "0") assert.equal(output[3], Number(version ?? "4"));
        assert.equal(output.subarray(-128, -125).toString() === "TAG", trailer === "1");
        if (version !== "0" || trailer === "1") {
          assert.equal(parseAudio(output).tags.title, "Meeting");
          assert.equal(parseAudio(output).tags.comment, "Draft");
        }
        // Native packet hashes and decoded PCM matched the original input;
        // with ID3v2 enabled, trailing ID3v1 bytes also matched FFmpeg.
        // The v2-disabled form retains our existing title/comment behavior.
        assert.equal(createHash("sha256").update(output).digest("hex"), outputHashes[`${version ?? "4"}:${trailer}`]);
      }
    });
  }
}
