import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { probeRawVideo } from "./rawvideo.js";

async function run(bytes: Uint8Array, options: string[] = [], pipe = false) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/rgb.raw", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "3x2", "-framerate", "5", "-of", "json", ...options, pipe ? "pipe:0" : "/rgb.raw"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (pipe) for (const byte of bytes) yield Uint8Array.of(byte); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr };
}

// Native FFprobe 7.0.2 recordings for 3x5 RGB24 and YUV420P, with 9–11 frames.
const recordedTimes = [
  { rate: "48000/1001", times: ["0.000000", "0.020854", "0.041708", "0.062562", "0.083417", "0.104271",
    "0.125125", "0.145979", "0.166833", "0.187688", "0.208542", "0.229396"] },
  { rate: "24", times: ["0.000000", "0.041667", "0.083333", "0.125000", "0.166667", "0.208333",
    "0.250000", "0.291667", "0.333333", "0.375000", "0.416667", "0.458333"] },
  { rate: "24000/1001", times: ["0.000000", "0.041708", "0.083417", "0.125125", "0.166833", "0.208542",
    "0.250250", "0.291958", "0.333667", "0.375375", "0.417083", "0.458792"] }
];

for (const [pixelFormat, frameBytes] of [["rgb24", 45], ["yuv420p", 27]] as const) {
  for (const count of [9, 10, 11]) {
    it.each(recordedTimes)(`matches recorded rawvideo times at $rate (${pixelFormat}, ${count} frames)`, async ({ rate, times }) => {
      const result = await run(Uint8Array.from({ length: frameBytes * count }, (_, index) => index % 256), [
        "-pixel_format", pixelFormat, "-video_size", "3x5", "-framerate", rate, "-show_entries",
        "stream=duration_ts,duration:format=duration:packet=pts,dts,pts_time,dts_time,duration,duration_time,pos,size:frame=pts,pkt_dts,best_effort_timestamp,pts_time,pkt_dts_time,best_effort_timestamp_time,duration,duration_time,pkt_pos,pkt_size"
      ]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        streams: [{ duration_ts: count, duration: times[count] }],
        format: { duration: times[count] },
        packets_and_frames: times.slice(0, count).flatMap((time, pts) => [
          { type: "packet", pts, dts: pts, pts_time: time, dts_time: time, duration: 1,
            duration_time: times[1], pos: String(pts * frameBytes), size: String(frameBytes) },
          { type: "frame", pts, pkt_dts: pts, best_effort_timestamp: pts, pts_time: time,
            pkt_dts_time: time, best_effort_timestamp_time: time, duration: 1,
            duration_time: times[1], pkt_pos: String(pts * frameBytes), pkt_size: String(frameBytes) }
        ])
      });
    });
  }
}

for (const pipe of [false, true]) for (const tail of [false, true]) {
  it(`probes raw RGB packets independently of decoding (pipe=${pipe}, tail=${tail})`, async () => {
    const bytes = Uint8Array.from({ length: tail ? 74 : 72 }, (_, i) => i < 72 ? (i * 7 + 11) % 256 : 90);
    const result = await run(bytes, ["-count_frames", "-count_packets", "-show_entries",
      "stream=codec_name,pix_fmt,width,height,nb_read_packets,nb_read_frames:packet=pts,size"], pipe);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      streams: [{ codec_name: "rawvideo", pix_fmt: "rgb24", width: 3, height: 2,
        nb_read_packets: tail ? "5" : "4", nb_read_frames: "4" }],
      packets: Array.from({ length: tail ? 5 : 4 }, (_, pts) => ({ pts, size: pts === 4 ? "2" : "18" }))
    });
  });
}

// Recorded rawvideo rate/time-base pairs; packet positions depend only on frame size.
for (const pipe of [false, true]) {
  it.each([
    ["50/2", "25/1", "1/25", "1x1", 3, 1, 0],
    ["60000/2002", "30000/1001", "1001/30000", "4x3", 36, 4, 1],
    ["25", "25/1", "1/25", "4x3", 36, 1, 1],
    ["51/2", "51/2", "2/51", "1x1", 3, 4, 0],
    ["30000/1001", "30000/1001", "1001/30000", "1x1", 3, 4, 1]
  ] as const)(`reduces rawvideo rate %s and preserves complete frames (pipe=${pipe})`, async (rate, reducedRate, timeBase, size, frameBytes, count, tail) => {
    const result = await run(new Uint8Array(frameBytes * count + tail), [
      "-video_size", size, "-framerate", rate, "-count_frames", "-show_entries",
      "stream=time_base,r_frame_rate,nb_read_frames:frame=pict_type,key_frame,pts,pkt_pos,pkt_size"
    ], pipe);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      streams: [{ r_frame_rate: reducedRate, time_base: timeBase, nb_read_frames: String(count) }],
      frames: Array.from({ length: count }, (_, pts) => ({
        pict_type: "I", key_frame: 1, pts, pkt_pos: String(pts * frameBytes), pkt_size: String(frameBytes)
      }))
    });
  });
}

// Native FFprobe 7.0.2 and FFmpeg 5.1.4 WASM agree on these average rates.
it.each([
  ["4x2", 24, 3, "30/7", "17/4", "7/30"],
  ["32x32", 3072, 3, "30/7", "17/4", "7/30"],
  ["32x32", 3072, 12, "30/7", "17/4", "7/30"],
  ["4x2", 24, 3, "24000/1001", "0/0", "1001/24000"]
])("estimates the average for %s, %i bytes/frame, %i frames at %s", async (size, frameBytes, count, rate, average, timeBase) => {
  const bytes = Uint8Array.from({ length: frameBytes * count }, (_, i) => (31 * i + 17) % 256);
  const options = ["-video_size", size, "-framerate", rate, "-show_entries",
    "stream=r_frame_rate,avg_frame_rate,time_base:packet=pts,dts,duration,pos,size:frame=pts,pkt_pos,pkt_size"];
  const result = await run(bytes, options);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    streams: [{ r_frame_rate: rate, avg_frame_rate: average, time_base: timeBase }],
    packets_and_frames: Array.from({ length: count }, (_, pts) => [
      { type: "packet", pts, dts: pts, duration: 1, pos: String(pts * frameBytes), size: String(frameBytes) },
      { type: "frame", pts, pkt_pos: String(pts * frameBytes), pkt_size: String(frameBytes) }
    ]).flat()
  });
});

it.each([
  [0, "30/7", "0/0"], [1, "30/7", "0/0"], [2, "30/7", "0/0"],
  [3, "30/7", "17/4"], [3, "5", "0/0"], [3, "100", "0/0"],
  [3, "101", "101/1"], [3, "119", "120/1"], [3, "1/7", "1/7"]
])("keeps default probing boundaries for %i packets at %s", (count, rate, average) => {
  const output = evalSyncFfprobe(new Uint8Array(24 * count), ["-f", "rawvideo", "-pixel_format", "rgb24",
    "-video_size", "4x2", "-framerate", rate, "-show_entries", "stream=avg_frame_rate", "-of", "json", "-"]);
  expect(JSON.parse(output!).streams).toEqual([{ avg_frame_rate: average }]);
});

it("rejects invalid rawvideo geometry, pixel formats and frame rates without output", async () => {
  for (const options of [["-video_size", "0x2"], ["-video_size", "3x2x1"], ["-pixel_format", "unknown"],
    ...["0", "1/0", "0/2", "-25", "-50/2", "50/-2", "-50/-2", "1/2/3", "9007199254740992/2"].map(rate => ["-framerate", rate])]) {
    const result = await run(new Uint8Array(72), options);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toBe("");
  }
});

it("keeps synchronous probe packet sizes and timestamps aligned with the command", () => {
  const result = evalSyncFfprobe(new Uint8Array(74), ["-f", "rawvideo", "-pixel_format", "rgb24",
    "-video_size", "3x2", "-framerate", "30000/1001", "-show_entries", "packet=pts,pts_time,size", "-of", "json", "-"]);
  expect(JSON.parse(result!).packets).toEqual(Array.from({ length: 5 }, (_, pts) => ({
    pts, pts_time: (pts * 1001 / 30000).toFixed(6), size: pts === 4 ? "2" : "18"
  })));
});

it("exposes the short tail payload and supports packet interval selection", async () => {
  const result = await run(Uint8Array.from({ length: 74 }, (_, i) => i < 72 ? 0 : 90),
    ["-read_intervals", "0.8%+#1", "-show_data", "-show_entries", "packet=pts,size,data"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const packets = JSON.parse(result.stdout).packets;
  expect(packets).toHaveLength(1);
  expect(packets[0]).toMatchObject({ pts: 4, size: "2" });
  expect(packets[0].data).toContain("5a5a");
});

// Recorded with native ffprobe 9.0.1: 2x2 YUV420P frames occupy 6 bytes;
// 3x3 frames occupy 17 bytes because each chroma plane rounds up to 2x2.
for (const explicit of [false, true]) for (const [size, frameBytes] of [[2, 6], [3, 17]] as const) {
  it(`probes ${size}x${size} YUV420P with explicit pixel format=${explicit}`, async () => {
    const bytes = new Uint8Array(frameBytes * 2);
    const args = ["-v", "error", "-f", "rawvideo", "-video_size", `${size}x${size}`,
      ...(explicit ? ["-pixel_format", "yuv420p"] : []), "-framerate", "5", "-of", "json",
      "-show_entries", "stream=codec_tag_string,codec_tag,pix_fmt,bit_rate:packet=pts,size:frame=width,height,pix_fmt,pkt_size", "-"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () { yield bytes; })(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const expected = {
      streams: [{ codec_tag_string: "I420", codec_tag: "0x30323449", pix_fmt: "yuv420p", bit_rate: String(frameBytes * 40) }],
      packets_and_frames: [0, 1].flatMap(pts => [
        { type: "packet", pts, size: String(frameBytes) },
        { type: "frame", pkt_size: String(frameBytes), width: size, height: size, pix_fmt: "yuv420p" }
      ])
    };
    expect(JSON.parse(stdout)).toMatchObject(expected);
    expect(JSON.parse(evalSyncFfprobe(bytes, args)!)).toMatchObject(expected);
  });
}

it("counts a short YUV420P tail as a packet and retains sample limits", async () => {
  const bytes = new Uint8Array(36);
  const result = await run(bytes, ["-pixel_format", "yuv420p", "-video_size", "3x3",
    "-count_frames", "-count_packets", "-show_entries", "stream=nb_read_packets,nb_read_frames:packet=size"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    streams: [{ nb_read_packets: "3", nb_read_frames: "2" }],
    packets: [{ size: "17" }, { size: "17" }, { size: "2" }]
  });
  expect(() => probeRawVideo(bytes, "/input.raw", "3x3", undefined, undefined,
    new MediaBudgetTracker({ maxSamplesPerTrack: 2 }))).toThrow(/limit/i);
});
