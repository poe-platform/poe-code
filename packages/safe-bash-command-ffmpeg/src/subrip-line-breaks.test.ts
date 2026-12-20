import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const input = "1\n00:00:00,250 --> 00:00:01,125\nFirst line\nsecond row\n\n2\n00:00:01,750 --> 00:00:03,500\nLast\n";
// Recorded FFmpeg n7.0.2 output: CRLF inside dialogue, LF around packets.
const expected = "1\n00:00:00,250 --> 00:00:01,125\nFirst line\r\nsecond row\n\n2\n00:00:01,750 --> 00:00:03,500\nLast\n\n";

for (const sync of [false, true]) {
  for (const ending of ["\n", "\r\n"]) {
    for (const codec of [undefined, "subrip", "srt", "copy"]) {
      it(`${sync ? "sync" : "async"} ${codec ?? "default"} SubRip preserves packet separators with ${JSON.stringify(ending)} input`, async () => {
        const volume = Volume.fromJSON({ "/in": input.replaceAll("\n", ending) });
        const args = ["-v", "error", "-y", "-f", "srt", "-i", "/in",
          ...(codec ? ["-c:s", codec] : []), "-f", "srt", "/out"];
        if (sync) {
          assert.equal(evalSyncFfmpeg(args, undefined,
            path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
        } else {
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
        }
        assert.equal(volume.readFileSync("/out", "utf8"), codec === "copy" ? input + "\n" : expected);
      });
    }
  }
}

for (const maxOutputBytes of [expected.length - 1, expected.length]) {
  it(`counts encoded cue CR bytes in the ${maxOutputBytes}-byte output limit`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
      args: ["-v", "error", "-f", "srt", "-i", "/in", "-c:s", "subrip", "-f", "srt", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (maxOutputBytes < expected.length) {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes("maxOutputBytes"), stderr);
      assert.equal(volume.existsSync("/out"), false);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), expected);
    }
  });
}
