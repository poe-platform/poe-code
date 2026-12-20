import { readFileSync } from "node:fs";
import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, type MediaCommandsOptions } from "./media.js";

// Recorded FFprobe 7.0.2 result: every repeated single-packet interval emits pts 0.
for (const packets of [8, 32]) for (const repeats of [1, 16]) {
  it(`replays ${repeats} single-frame intervals without rescanning ${packets} WAV frames`, async () => {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(packets * 512)] });
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    let stdout = "", stderr = "", framesParsed = 0;
    const parse = JSON.parse;
    const parser = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
      const result = parse(text, reviver);
      if (result?.stream_index === 0 && result.media_type === "audio") framesParsed++;
      return result;
    });
    try {
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals",
          Array(repeats).fill("0%+#1").join(","), "-show_entries", "frame=pts", "-of", "json", "/in.wav"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, stderr).toBe(0);
    } finally { parser.mockRestore(); }
    expect(JSON.parse(stdout)).toEqual({ frames: Array.from({ length: repeats }, () => ({ pts: 0 })) });
    // One initial scan plus bounded work per emitted frame, independent of input length.
    expect(framesParsed).toBeLessThanOrEqual(packets + 2 * repeats);
  });
}

async function probe(bytes: Uint8Array, interval: string, options: MediaCommandsOptions = {},
  signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand(options).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", interval,
      "-show_entries", "frame=pts_time,pkt_dts_time:frame_side_data=", "-of", "json", "-"]),
    cwd: "/", env: {}, fs, signal, stdin: (async function* () { yield bytes; })(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr };
}

// B-frame presentation order differs from packet order;
// the third selected packet supplies DTS only for the first output frame.
for (const [interval, frames] of [
  ["0%+#3,0%+#3", [
    { pts_time: "0.000000", pkt_dts_time: "0.000000" }, { pts_time: "0.200000" }, { pts_time: "0.400000" },
    { pts_time: "0.000000", pkt_dts_time: "0.000000" }, { pts_time: "0.200000" }, { pts_time: "0.400000" }
  ]],
  ["0%+#3,0%+#2,0%+#2", [
    { pts_time: "0.000000", pkt_dts_time: "0.000000" }, { pts_time: "0.200000" }, { pts_time: "0.400000" },
    { pts_time: "0.000000" }, { pts_time: "0.400000" }, { pts_time: "0.000000" }, { pts_time: "0.400000" }
  ]],
  ["0%+0.4,0%+0.6,0%+0.6", [
    { pts_time: "0.000000" },
    { pts_time: "0.000000", pkt_dts_time: "0.000000" }, { pts_time: "0.100000", pkt_dts_time: "0.100000" },
    { pts_time: "0.200000", pkt_dts_time: "0.200000" }, { pts_time: "0.300000" }, { pts_time: "0.400000" },
    { pts_time: "0.000000", pkt_dts_time: "0.000000" }, { pts_time: "0.100000", pkt_dts_time: "0.100000" },
    { pts_time: "0.200000", pkt_dts_time: "0.200000" }, { pts_time: "0.300000" }, { pts_time: "0.400000" }
  ]],
  ["0%+#1,0.5%+#1", [{ pts_time: "0.000000" }, { pts_time: "0.500000" }]],
  ["0%+#0,0%+#0,0%+#1,0%+#0,0%+#0", [{ pts_time: "0.000000" }]]
] as const) it(`preserves presentation order and interval boundaries for ${interval}`, async () => {
  const bytes = readFileSync(new URL(interval.includes("0.5") ? "./fixtures/read-intervals-keyframes.mp4"
    : "./fixtures/mp4-ast/h264-b-frames.mp4", import.meta.url));
  const result = await probe(bytes, interval);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).frames).toEqual(frames.map(frame => ({
    ...frame, ...(frame.pts_time === "0.000000" ? { side_data_list: [{}] } : {})
  })));
});

it("reuses frames from one-shot packet and frame sources", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(32 * 512)] });
  const ast = wavAst();
  const records = ast.probe(bytes, { showPackets: true, showFrames: true });
  const packets = (async function* () { yield* records.packets!; })();
  const frames = (async function* () { yield* records.frames!; })();
  const result = await probe(bytes, Array(16).fill("0%+#1").join(","), {
    asts: [{ ...ast, async probeRecords() { return { ...records, packets, frames }; } }]
  });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).frames).toEqual(Array.from({ length: 16 }, () => ({
    pts_time: "0.000000", pkt_dts_time: "0.000000"
  })));
});

it("enforces output quotas on repeated frames", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(32 * 512)] });
  const result = await probe(bytes, Array(16).fill("0%+#1").join(","), { limits: { maxOutputBytes: 256 } });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("maxOutputBytes");
  expect(result.stdout).toBe("");
});

it("observes cancellation while replaying cached frames", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(32 * 512)] });
  const controller = new AbortController();
  const reason = new Error("cancel frame replay");
  let parsedFrames = 0;
  const parse = JSON.parse;
  const parser = vi.spyOn(JSON, "parse").mockImplementation((text, reviver) => {
    const result = parse(text, reviver);
    if (result?.media_type === "audio" && ++parsedFrames === 34) controller.abort(reason);
    return result;
  });
  try {
    await expect(probe(bytes, Array(16).fill("0%+#1").join(","), {}, controller.signal)).rejects.toThrow(reason);
  } finally { parser.mockRestore(); }
});
