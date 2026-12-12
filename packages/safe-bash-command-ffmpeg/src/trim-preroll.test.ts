import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2: transcodes store/display 3 frames; input stream copy stores 5,
// retaining 2 reference packets hidden by the edit list, and displays 3.
for (const side of ["input", "output"] as const) {
  for (const codec of [undefined, "libx264", "copy"] as const) {
    if (side === "output" && codec === "copy") continue;
    it(`${side} trim with ${codec ?? "default encoder"} matches native packet and display counts`, async () => {
      const volume = Volume.fromJSON({});
      const execute = async (args: string[]) => {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args: ["-v", "error", ...args], cwd: "/", env: {},
          signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
      };
      await execute(["-f", "lavfi", "-i", "color=c=yellow:s=32x24:r=10:d=1.0", "-an", "/full.mp4"]);
      const cut = ["-ss", "0.2", "-t", "0.3"];
      const args = [...(side === "input" ? cut : []), "-i", "/full.mp4",
        ...(side === "output" ? cut : []), ...(codec ? ["-c:v", codec] : []),
        "-metadata", "title=Trimmed Clip", "/trimmed.mp4"];
      // Compressed transcoding must fall back to the cooperative decoder.
      const sync = evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
      assert.equal(sync, codec === "copy" ? "" : undefined);
      if (volume.existsSync("/trimmed.mp4")) volume.unlinkSync("/trimmed.mp4");
      await execute(args);
      const bytes = volume.readFileSync("/trimmed.mp4") as Buffer;
      const doc = parseMp4(bytes);
      const track = doc.tracks[0]!;
      assert.equal(track.samples.length, codec === "copy" ? 5 : 3);
      assert.equal(doc.durationSeconds, 0.3);
      assert.equal(doc.metadata.title, "Trimmed Clip");
      const probe = probeMp4(bytes);
      assert.equal(probe.streams?.[0]?.nb_frames, codec === "copy" ? "5" : "3");
      await execute(["-i", "/trimmed.mp4", "-vf", "null", "-f", "framemd5", "/frames.md5"]);
      const frames = volume.readFileSync("/frames.md5", "utf8").toString().split("\n")
        .filter(line => line.length > 0 && !line.startsWith("#"));
      assert.equal(frames.length, 3);
    });
  }
}
