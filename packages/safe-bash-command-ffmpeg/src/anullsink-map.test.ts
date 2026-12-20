import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from("00c000e0000000200040001000f0003000c000e0000000200040001000f0003000c000e0000000200040001000f0003000c000e0000000200040001000f00030", "hex");

for (const maps of [[], ["-map", "0:a"]]) {
  it(`keeps ordinary audio output alongside a sink-only graph: ${maps.join(" ") || "automatic"}`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-filter_complex", "[0:a]anullsink", ...maps, "-f", "s16le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
  });
}

for (const [graph, map, diagnostic] of [
  ["[missing]anullsink", "0:a", "Invalid audio filter input"],
  ["[0:a]anullsink[out]", "0:a", "output label count"],
  ["[0:a]volume=invalid,anullsink", "0:a", "volume"],
  ["[0:a]anullsink", "[missing]", "Unknown audio filter output"],
  ["[0:a]anullsink", "1:a", "Invalid input file index"],
  ["[0:a]asplit[a][b];[a]anullsink", "0:a", "unconnected output"]
] as const) {
  it(`validates sink-only graphs and ordinary maps before replacing output: ${graph}, ${map}`, async () => {
    const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-filter_complex", graph, "-map", map, "-f", "s16le", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(diagnostic), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("evaluates filters feeding a sink without changing the ordinary mapped audio", async () => {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "info", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-filter_complex", "[0:a]volume=0[muted];[muted]ashowinfo,anullsink", "-map", "0:a", "-f", "s16le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("[ashowinfo]"), stderr);
  assert.ok(stderr.includes("nb_samples:32"), stderr);
  assert.deepEqual(volume.readFileSync("/out"), input);
});
