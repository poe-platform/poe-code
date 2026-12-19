import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 6 * 3 * 64 }, (_, i) =>
  (19 + Math.floor(i / 192) * 23 + Math.floor(i % 192 / 64) * 43 + Math.floor(i % 64 / 8) * 17 + i % 8 * 11) % 256));

async function render(source: string, {
  schedule = "0.25 negate components y", graph = false, options, read, signal = new AbortController().signal
}: { schedule?: string; graph?: boolean; options?: FfmpegCommandsOptions; read?: () => void; signal?: AbortSignal } = {}) {
  const volume = Volume.fromJSON({ "/work/in": input, "/work/events": schedule,
    "/work/my events": schedule, "/work/out": "KEEP" });
  let stderr = "";
  const filter = `sendcmd=${source},negate=components=u`;
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "8x8",
      "-framerate", "4", "-i", "in", ...(graph
        ? ["-filter_complex", `[0:v]${filter}[o]`, "-map", "[o]"] : ["-vf", filter]),
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "out"],
    command: "ffmpeg", cwd: "/work", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, {
    read(path, bytes) { if (path === "/work/events") read?.(); return bytes; }
  }));
  assert.deepEqual(volume.readFileSync("/work/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/work/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 outputs for six 8x8 yuv444p frames at 4 fps.
for (const [time, hash] of [
  [0, "33834e4f519572876e0b503cb23dbdea64fe7f19743246af222ca561ccaad804"],
  [0.25, "5463aa3de9073f2e8cc663383f0138d22b7a54a98aa851053d10a591af9e17bb"],
  [0.75, "293fddf20a9272978cab70bcb4a8dae505b0f364302b75e95e35548476d9d8af"]
] as const) {
  for (const source of ["filename=/work/events", "f=events", "filename='my events'",
    `commands='${time} negate components y'`, `c='${time} negate components y'`]) {
    it(`reads video schedule ${source} at ${time}`, async () => {
      const result = await render(source, { schedule: `${time} negate components y` });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(createHash("sha256").update(result.output).digest("hex"), hash);
    });
  }
}
it("reads relative schedules in a complex video graph", async () => {
  const result = await render("filename=events", { graph: true });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(result.output).digest("hex"),
    "5463aa3de9073f2e8cc663383f0138d22b7a54a98aa851053d10a591af9e17bb");
});

for (const source of ["", "f=events:c=0 negate components y", "commands=0 negate components y:filename=events",
  "f=absent", "filename=events"]) {
  it(`rejects missing, conflicting or empty schedules: ${source}`, async () => {
    let reads = 0;
    const result = await render(source, { schedule: "", read: () => { reads++; } });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.toString(), "KEEP");
    if (source.includes(":")) assert.equal(reads, 0, "reject conflicting sources before reading");
  });
}
for (const limit of ["maxInputBytes", "maxMemoryBytes"] as const) {
  it(`admits schedule files under ${limit} before parsing`, async () => {
    const result = await render("f=events", { schedule: " ".repeat(65536),
      options: { limits: { [limit]: 16384 } } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}
it("preserves cancellation while reading a video schedule", async () => {
  const controller = new AbortController();
  const reason = new Error("schedule read cancelled");
  await assert.rejects(render("f=events", { signal: controller.signal, read: () => controller.abort(reason) }),
    error => error === reason);
});
