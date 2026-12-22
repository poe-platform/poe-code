import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";

// Native FFmpeg: two sine inputs (440/880 Hz, duration=0.05), -map 0:a -map 1:a
// -c:a aac -program program_num=101:st=0 -program program_num=202:st=1 -f mpegts.
// Expected files: ffmpeg -i adts-copy.mpegts -map 0:N -c copy -f adts adts-copy-N.aac.
const input = readFileSync(new URL("./fixtures/adts-copy.mpegts", import.meta.url));

for (const [maps, ordinal] of [
  [["0:a:p:101"], 0], [["0:a:p:202"], 1], [["0:a:p:202:0"], 1],
  [["0:p:202:a:0"], 1], [["0:a:p:202:a:0"], 1],
  [["0:a:p:202:p:202"], 1], [["0:a:p:202:i:257"], 1],
  [["0:a:p:202:u"], 1],
  [["0", "-0:a:p:101"], 1], [["0", "-0:a:p:202:0"], 0],
  [["0:a:p:999?", "0:a:p:202"], 1],
  [["0:a:p:202:1?", "0:a:p:101"], 0],
  [["0:a:p:202", "-0:a:p:999?"], 1],
  [["0:a:p:999"], -1], [["0:a:p:202:1"], -1],
  [["0:v:p:202"], -1], [["0:a:p:202:v"], -1],
  [["0:a:p:202:p:101"], -1], [["0:a:p:202:i:256"], -1],
  [["-0:a:p:202"], -1]
] as const) {
  it(`composes program and type maps with ${maps.join(" ")}`, async () => {
    const volume = Volume.fromJSON({ "/in.ts": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-i", "/in.ts", ...maps.flatMap(map => ["-map", map]),
        "-c", "copy", "-f", "adts", "/out.aac"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (ordinal === -1) {
      assert.equal(result.exitCode, 234, stderr);
      assert.match(stderr, /matches no streams/);
      assert.equal(volume.existsSync("/out.aac"), false);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out.aac"),
        readFileSync(new URL(`./fixtures/adts-copy-${ordinal}.aac`, import.meta.url)));
    }
  });
}

it("keeps composed maps in output order and scopes negative maps to their input", async () => {
  const volume = Volume.fromJSON({ "/in.ts": input });
  for (const [maps, output] of [
    [["1:a:p:202", "0:a:p:101", "0:a:p:202", "-0:a:p:202"], "/program.mp4"],
    [["1:1", "0:0"], "/ordinal.mp4"]
  ] as const) {
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-i", "/in.ts", "-i", "/in.ts",
        ...maps.flatMap(map => ["-map", map]), "-c", "copy", output],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
  }
  assert.deepEqual(volume.readFileSync("/program.mp4"), volume.readFileSync("/ordinal.mp4"));
});
