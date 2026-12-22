import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseAudio } from "@poe-code/audio-ast";
import { mp3Ast } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const input = readFileSync(new URL("./fixtures/copy-mono.mp3", import.meta.url));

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
          assert.equal(parseAudio(output).tags.artist, "Alice");
          assert.equal(parseAudio(output).tags.comment, "Draft");
        }
        assert.deepEqual(mp3Ast().parse(output).tracks[0]!.samples.map(sample => sample.data),
          mp3Ast().parse(input).tracks[0]!.samples.map(sample => sample.data));
      }
    });
  }
}
