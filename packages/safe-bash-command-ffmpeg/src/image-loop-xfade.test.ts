import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/image-loop-xfade.json" with { type: "json" };

const loop = ["-loop", "1", "-framerate", "4"];
const graph = ["-filter_complex", "[0:v][1:v]xfade=transition=slideright:duration=0.5:offset=1"];
const firstFrame = Buffer.from(fixture.firstFrame, "base64");

async function run(args: string[], format = "rawvideo", limits: FfmpegCommandsOptions["limits"] = {}) {
  const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.png)
    .map(([path, data]) => [path, Buffer.from(data, "base64")])));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 5000, maxMemoryBytes: 64 * 1024 * 1024,
    maxInputBytes: 2 * 1024 * 1024, maxOutputBytes: 2 * 1024 * 1024, ...limits
  } }), {
    args: ["-v", "error", "-y", ...args, "-fps_mode", "passthrough", "-pix_fmt", "gbrp", "-f", format, "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  return volume.readFileSync("/out") as Buffer;
}

for (const limit of ["-t", "-to"]) {
  for (const finite of [false, true]) {
    const inputs = [...loop, ...(finite ? ["-t", "2"] : []), "-i", "/a.png",
      ...loop, ...(finite ? ["-t", "1.5"] : []), "-i", "/b.png"];
    it(`keeps only four A frames before xfade with output ${limit} 1 and finite inputs ${finite}`, async () => {
      const output = await run([...inputs, ...graph, limit, "1"]);
      assert.deepEqual(output, Buffer.concat(Array<Buffer>(4).fill(firstFrame)));
    });
    it(`retains native PTS before xfade with output ${limit} 1 and finite inputs ${finite}`, async () => {
      const output = (await run([...inputs, ...graph, limit, "1"], "framecrc")).toString();
      assert.ok(output.includes("#tb 0: 1/4"), output);
      assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(value => value.trim())),
      [0, 1, 2, 3].map(pts => ["0", String(pts), String(pts), "1", "768", "0xef66bcac"]));
    });
  }
}

it("keeps the loop alive when a positional xfade starts beyond the output limit", async () => {
  assert.deepEqual(await run([...loop, "-i", "/a.png", ...loop, "-i", "/b.png",
    "-filter_complex", "[0:v][1:v]xfade=slideright:500ms:3[out]", "-map", "[out]", "-t", "1"]),
  Buffer.concat(Array<Buffer>(4).fill(firstFrame)));
});

for (const limits of [{ maxCpuMs: 0 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 3071 },
  { maxFrames: 4 }, { maxDurationSeconds: 1 }]) {
  it(`enforces ${Object.keys(limits)[0]} while supplying looped xfade inputs`, async (t) => {
    if (limits.maxCpuMs !== undefined) {
      let now = 0;
      t.mock.method(Date, "now", () => ++now);
    }
    await assert.rejects(run([...loop, "-i", "/a.png", ...loop, "-i", "/b.png", ...graph, "-t", "1"],
      "rawvideo", limits), /limit|budget/i);
  });
}

it("retains six frames for a single looped still", async () => {
  assert.deepEqual(await run([...loop, "-i", "/a.png", "-t", "1.5"]),
    Buffer.concat(Array<Buffer>(6).fill(firstFrame)));
});

for (const finite of [false, true]) {
  it(`retains the native ten-frame transition with ${finite ? "input durations" : "an output frame limit"}`, async () => {
    const output = await run([...loop, ...(finite ? ["-t", "2"] : []), "-i", "/a.png",
      ...loop, ...(finite ? ["-t", "1.5"] : []), "-i", "/b.png", ...graph,
      ...(finite ? [] : ["-frames:v", "10"])]);
    assert.equal(output.length, 7680);
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "80ffe6123fd8a4586360c077650b9e505055b52ed954237119b0e279068abc48");
  });
}
