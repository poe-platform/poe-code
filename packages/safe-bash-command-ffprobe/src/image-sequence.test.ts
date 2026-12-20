import { afterEach, expect, it, vi } from "vitest";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { probeImageSequence } from "./image-sequence.js";
import { createMemoryFuseFileSystem, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, getDefaultMediaRegistry } from "./media.js";
import patternNoneCase from "./fixtures/image-pattern-none.json" with { type: "json" };
import repeatedPlaceholderCase from "./fixtures/image-repeated-placeholder.json" with { type: "json" };
import patternSequenceCase from "./fixtures/image-pattern-sequence.json" with { type: "json" };
import timestampModeCases from "./fixtures/image-timestamp-modes.json" with { type: "json" };
import exportPathCases from "./fixtures/image-export-path-metadata.json" with { type: "json" };
import loopCases from "./fixtures/image-loop.json" with { type: "json" };
import globCases from "./fixtures/image-glob.json" with { type: "json" };
import startNumberRangeCase from "./fixtures/image-start-number-range.json" with { type: "json" };
import decimalCases from "./fixtures/image-framerate-decimals.json" with { type: "json" };
import aliasCases from "./fixtures/image-framerate-aliases.json" with { type: "json" };
import rateCases from "./fixtures/image-sequence-rates.json" with { type: "json" };
import durationCases from "./fixtures/image-sequence-duration.json" with { type: "json" };
import averageCases from "./fixtures/image-sequence-averages.json" with { type: "json" };
import countCases from "./fixtures/image-sequence-counts.json" with { type: "json" };
import formatCases from "./fixtures/image-sequence-format.json" with { type: "json" };
import startNumberCases from "./fixtures/image-start-number.json" with { type: "json" };

afterEach(() => vi.restoreAllMocks());

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE1sAAAAASUVORK5CYII=", "base64"));

async function run(names: string[], target: string, extra: string[] = [], maxInputBytes?: number, mtimes?: bigint[]) {
  const fs = createMemoryFuseFileSystem();
  for (const [index, name] of names.entries()) {
    await writeFuseFile(fs, `/${name}`, png);
    if (mtimes) {
      const timeNs = mtimes[index]!;
      await setattrFusePath(fs, `/${name}`, { atimeNs: timeNs, mtimeNs: timeNs });
    }
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: { maxInputBytes } }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", "json", ...extra, "-show_packets", "-show_entries", "packet=pts,pts_time:packet_tags", target]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  return { ...result, output, diagnostic };
}

it.each([
  { names: ["in1.png", "in2.png"], target: "in%d.png", extra: ["-f", "image2"] },
  { names: ["in000.png", "in001.png"], target: "in%03d.png", extra: [] },
  { names: ["in%3.png", "in%4.png", "in%6.png"], target: "in%%%d.png", extra: ["-f", "image2"] }
])("expands image2 packets for $target", async ({ names, target, extra }) => {
  const result = await run(names, target, extra);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output)).toEqual({ packets: [{ pts: 0, pts_time: "0.000000" }, { pts: 1, pts_time: "0.040000" }] });
});

it("uses the input frame rate for numbered packets", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-framerate", "30000/1001"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets[1]).toEqual({ pts: 1, pts_time: "0.033367" });
});

it.each([
  { frameRate: undefined, rate: "25/1", timeBase: "1/25", times: ["0.000000", "0.040000", "0.080000"], duration: "0.040000" },
  { frameRate: "23.976", rate: "2997/125", timeBase: "125/2997", times: ["0.000000", "0.041708", "0.083417"], duration: "0.041708" },
  { frameRate: "25", rate: "25/1", timeBase: "1/25", times: ["0.000000", "0.040000", "0.080000"], duration: "0.040000" },
  { frameRate: "50/2", rate: "25/1", timeBase: "1/25", times: ["0.000000", "0.040000", "0.080000"], duration: "0.040000" },
  { frameRate: "30000/1001", rate: "30000/1001", timeBase: "1001/30000", times: ["0.000000", "0.033367", "0.066733"], duration: "0.033367" },
  { frameRate: "60000/2002", rate: "30000/1001", timeBase: "1001/30000", times: ["0.000000", "0.033367", "0.066733"], duration: "0.033367" },
  { frameRate: "24000/1001", rate: "24000/1001", timeBase: "1001/24000", times: ["0.000000", "0.041708", "0.083417"], duration: "0.041708" }
])("reduces image-sequence rate $frameRate without changing packet timing", async ({ frameRate, rate, timeBase, times, duration }) => {
  const result = await run(["frame000.png", "frame001.png", "frame002.png"], "frame%03d.png", [
    "-f", "image2", ...(frameRate === undefined ? [] : ["-framerate", frameRate]),
    "-show_streams", "-show_entries", "stream=r_frame_rate,avg_frame_rate,time_base:packet=dts,dts_time,duration,duration_time"
  ]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const probe = JSON.parse(result.output);
  expect(probe.streams).toEqual([{ r_frame_rate: rate, avg_frame_rate: rate, time_base: timeBase }]);
  expect(probe.packets).toEqual(times.map((time, index) => ({
    pts: index, pts_time: time, dts: index, dts_time: time, duration: 1, duration_time: duration
  })));
});

it("rejects a missing sequence", async () => {
  const result = await run(["in5.png"], "in%d.png", ["-f", "image2"]);
  expect(result.exitCode).toBe(1);
});

it("accounts for the total sequence input bytes", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2"], png.length);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).not.toContain("ENOENT");
});

it("keeps literal image inputs working", async () => {
  const result = await run(["in.png"], "in.png", ["-f", "image2"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: 0, pts_time: "0.000000" }]);
});

it("leaves sequence expansion to the asynchronous command instead of probing a literal pattern file", () => {
  expect(evalSyncFfprobe(png, ["-f", "image2", "-show_packets", "in%d.png"], () => png)).toBeUndefined();
});

it("does not override an explicitly selected demuxer", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "missing"]);
  expect(result.exitCode).toBe(1);
});

it("reports sequence duration, counts, and frame timestamps consistently", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-count_packets", "-count_frames",
    "-show_entries", "stream=duration_ts,duration,time_base,nb_read_packets,nb_read_frames:frame=pts,pts_time"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const probe = JSON.parse(result.output);
  expect(probe.streams).toEqual([{ duration_ts: 2, duration: "0.080000", time_base: "1/25", nb_read_packets: "2", nb_read_frames: "2" }]);
  expect(probe.packets_and_frames.filter((row: { type: string }) => row.type === "frame")).toEqual([
    { type: "frame", pts: 0, pts_time: "0.000000" }, { type: "frame", pts: 1, pts_time: "0.040000" }
  ]);
});

it.each([0, 1, 2])("uses image file mtimes in timestamp mode %i", async mode => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-ts_from_file", String(mode)], undefined, [1700000000000000000n, 1700000002500000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual(mode === 0
    ? [{ pts: 0, pts_time: "0.000000" }, { pts: 1, pts_time: "0.040000" }]
    : [{ pts: mode === 1 ? 1700000000 : 1700000000000000000, pts_time: "1700000000.000000" },
      { pts: mode === 1 ? 1700000002 : 1700000002500000000, pts_time: mode === 1 ? "1700000002.000000" : "1700000002.500000" }]);
});

it.each([1, 2])("uses literal image mtimes in timestamp mode %i", async mode => {
  const result = await run(["in.png"], "in.png", ["-f", "image2", "-ts_from_file", String(mode)], undefined, [1700000002500000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: mode === 1 ? 1700000002 : 1700000002500000000,
    pts_time: mode === 1 ? "1700000002.000000" : "1700000002.500000" }]);
  expect(evalSyncFfprobe(png, ["-f", "image2", "-ts_from_file", String(mode), "in.png"], () => png)).toBeUndefined();
});

it.each(["-1", "3", "1.5", "no"])("rejects invalid timestamp mode %s", async mode => {
  const result = await run(["in.png"], "in.png", ["-ts_from_file", mode]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-ts_from_file requires 0, 1 or 2");
});

it.each([1, 2])("keeps stream and frame timing consistent with file timestamps in mode %i", async mode => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-ts_from_file", String(mode), "-show_entries",
    "stream=time_base,start_pts,start_time,duration:frame=pts,pts_time:format=start_time,duration"], undefined, [1700000002500000000n, 1700000000000000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const probe = JSON.parse(result.output);
  const pts = mode === 1 ? 1700000002 : 1700000002500000000;
  const time = mode === 1 ? "1700000002.000000" : "1700000002.500000";
  expect(probe.streams).toEqual([{ time_base: mode === 1 ? "1/1" : "1/1000000000", start_pts: pts, start_time: time }]);
  expect(probe.format).toEqual({ start_time: time });
  expect(probe.packets_and_frames.filter((row: { type: string }) => row.type === "frame")).toEqual([
    { type: "frame", pts, pts_time: time },
    { type: "frame", pts: mode === 1 ? 1700000000 : 1700000000000000000, pts_time: "1700000000.000000" }
  ]);
});

// Recorded with FFprobe 7.0.2; inspect integer tokens before JSON.parse can round them.
it.each([0, 4])("preserves nanosecond image2 PTS and DTS starting at %i", async start => {
  const names = Array.from({ length: 3 }, (_, index) => `shot${String(start + index).padStart(3, "0")}.png`);
  const mtimes = [1600000000123456789n, 1600000000363456789n, 1600000000603456789n];
  const result = await run(names, "shot%03d.png", ["-f", "image2", "-ts_from_file", "2", "-export_path_metadata", "1",
    "-show_entries", "packet=dts"], undefined, mtimes);
  expect(result.exitCode, result.diagnostic).toBe(0);
  for (const timestamp of mtimes) {
    expect(result.output).toContain(`"pts": ${timestamp},`);
    expect(result.output).toContain(`"dts": ${timestamp},`);
  }
  expect(JSON.parse(result.output).packets.map(({ pts_time, tags }: { pts_time: string; tags: Record<string, string> }) => ({ pts_time, tags })))
    .toEqual(["1600000000.123457", "1600000000.363457", "1600000000.603457"].map((pts_time, index) => ({
      pts_time, tags: { "lavf.image2dec.source_path": names[index], "lavf.image2dec.source_basename": names[index] }
    })));
});

it.each([false, true])("preserves nanoseconds in frame and stream output with intervals=%s", async intervals => {
  const interval = intervals ? ["-read_intervals", "%+#1"] : [];
  const result = await run(["shot000.png"], "shot%03d.png", ["-ts_from_file", "2", ...interval,
    "-show_entries", "stream=start_pts,start_time:frame=pts,pkt_dts,best_effort_timestamp:packet=dts"], undefined, [1600000000123456789n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  for (const field of ["pts", "dts", "start_pts", "pkt_dts", "best_effort_timestamp"])
    expect(result.output).toContain(`"${field}": 1600000000123456789`);
  expect(JSON.parse(result.output).streams[0].start_time).toBe("1600000000.123457");
});

it.each([
  { mtime: 1600000000999999999n, pts: 1600000000, time: "1600000000.000000" },
  { mtime: -1n, pts: -1, time: "-1.000000" }
])("floors exact file timestamps to whole seconds for $mtime", async ({ mtime, pts, time }) => {
  const result = await run(["in.png"], "in.png", ["-ts_from_file", "1"], undefined, [mtime]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts, pts_time: time }]);
});

it.each([
  { writer: "json=compact=1", token: '"pts": 1600000000123456789,' },
  { writer: "flat", token: "packets.packet.0.pts=1600000000123456789\n" },
  { writer: "csv", token: "packet,1600000000123456789,1600000000.123457\n" }
])("keeps exact integer timestamps in $writer output", async ({ writer, token }) => {
  const result = await run(["in.png"], "in.png", ["-ts_from_file", "2", "-of", writer], undefined, [1600000000123456789n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(result.output).toContain(token);
});

// Recorded with FFprobe 7.0.2; unrelated side-data formatting is not compared.
it.each([...startNumberCases, startNumberRangeCase])("matches recorded image2 start number $name", async ({ args, files, packets }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output).packets.map(({ pts, dts, pts_time, tags }: typeof packets[number]) => ({ pts, dts, pts_time, tags }))).toEqual(packets);
});

it.each([5, 120])("bounds the initial image search relative to %i", async start => {
  const extra = ["-f", "image2", "-start_number", String(start)];
  const result = await run([`in${start + 4}.png`, `in${start + 6}.png`], "in%d.png", extra);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: 0, pts_time: "0.000000" }]);
  expect((await run([`in${start + 5}.png`], "in%d.png", extra)).exitCode).toBe(1);
});

it("accounts for cumulative input bytes with an explicit start number", async () => {
  const result = await run(["in120.png", "in121.png"], "in%d.png", ["-start_number", "120"], png.length);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("EFBIG");
});

it.each(["-1", "2147483648", "1.5", "no", ""])("rejects invalid start number %s", async start => {
  const result = await run(["in0.png"], "in%d.png", ["-start_number", start]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-start_number requires an integer from 0 to 2147483647");
});

// The range includes the starting candidate and only controls the first match.
it.each([0, 120])("searches exactly the requested range from %i and stops at a later gap", async start => {
  const extra = ["-f", "image2", "-start_number", String(start), "-start_number_range"];
  const names = [start + 8, start + 9, start + 11].map(number => `in${number}.png`);
  const result = await run(names, "in%d.png", [...extra, "9"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: 0, pts_time: "0.000000" }, { pts: 1, pts_time: "0.040000" }]);
  const missing = await run(names, "in%d.png", [...extra, "8"]);
  expect(missing.exitCode).toBe(1);
  expect(missing.diagnostic).toContain("No matching image sequence files found");
});

it("allows a one-candidate search and preserves cumulative input limits", async () => {
  const extra = ["-start_number", "8", "-start_number_range", "1"];
  expect((await run(["in8.png"], "in%d.png", extra)).exitCode).toBe(0);
  const result = await run(["in8.png", "in9.png"], "in%d.png", extra, png.length);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("EFBIG");
});

it.each(["0", "-1", "2147483648", "1.5", "no", ""])("rejects invalid start number range %s", async range => {
  const result = await run(["in0.png"], "in%d.png", ["-start_number_range", range]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-start_number_range requires an integer from 1 to 2147483647");
});

it.each([
  { stop: "cpu", found: false }, { stop: "cpu", found: true },
  { stop: "abort", found: false }, { stop: "abort", found: true }
])("checks $stop after the final candidate read with found=$found", async ({ stop, found }) => {
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const controller = new AbortController(), budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  const plugin = getDefaultMediaRegistry().registry.findByFormatName("image2")!;
  const probe = vi.spyOn(plugin, "probe");
  const read = vi.fn(async () => {
    if (stop === "cpu") now = 2;
    else controller.abort(new Error("cancel search"));
    if (!found) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return png;
  });
  await expect(probeImageSequence("in%d.png", plugin, read, budget, controller.signal, undefined, 0, 1,
    true, false, false, 0, async () => 0n)).rejects.toThrow(stop === "cpu" ? "maxCpuMs" : "cancel search");
  expect(read).toHaveBeenCalledTimes(1);
  expect(probe).not.toHaveBeenCalled();
});

// Recorded with FFprobe 7.0.2: image2 has no declared frame count or container byte size.
it.each([...decimalCases, ...countCases, ...formatCases, ...averageCases, patternSequenceCase, patternNoneCase])("matches recorded image2 metadata $name", async ({ args, files, expected }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual(expected);
});

it("preserves packet byte sizes and path metadata without container sizes", async () => {
  const names = ["in1.png", "in2.png"];
  const result = await run(names, "in%d.png", ["-f", "image2", "-export_path_metadata", "1",
    "-show_entries", "packet=size:format=size,bit_rate,duration"], png.length * 2);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const probe = JSON.parse(result.output);
  expect(probe.format).toEqual({ duration: "0.080000" });
  expect(probe.packets).toMatchObject(names.map((name, index) => ({
    pts: index, pts_time: (index / 25).toFixed(6), size: String(png.length),
    tags: { "lavf.image2dec.source_path": name, "lavf.image2dec.source_basename": name }
  })));
});

// FFprobe 7.0.2 recordings; average rates have separate coverage.
it.each(rateCases)("estimates image2 nanosecond rate from recorded timestamps $name", async ({ args, files, expected }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output).streams.map(({ r_frame_rate, time_base }: { r_frame_rate: string; time_base: string }) =>
    ({ r_frame_rate, time_base }))).toEqual(expected);
});

// Recorded with FFprobe 7.0.2; omit only separately tracked side-data formatting.
it.each(durationCases)("matches recorded image2 nanosecond duration $name", async ({ args, files, expected }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  const actual = JSON.parse(output);
  for (const packet of actual.packets ?? []) delete packet.side_data_list;
  expect(actual).toEqual(expected);
});

it.each([0, 1])("keeps one-tick packet and frame durations in timestamp mode %i", async mode => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-ts_from_file", String(mode),
    "-show_entries", "packet=duration,duration_time:frame=duration,duration_time"], undefined,
    [1600000000000000000n, 1600000000120000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  const records = JSON.parse(result.output).packets_and_frames;
  expect(records).toHaveLength(4);
  for (const record of records) expect(record).toMatchObject({ duration: 1, duration_time: mode === 1 ? "1.000000" : "0.040000" });
});

// FFprobe 7.0.2 leaves file-timestamp averages unknown for two images.
it.each([1, 2])("keeps two-image average rates unknown in timestamp mode %i", async mode => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-ts_from_file", String(mode),
    "-framerate", "30000/1001", "-show_entries", "stream=avg_frame_rate"], undefined,
    [1600000000000000000n, 1600000000120000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).streams).toEqual([{ avg_frame_rate: "0/0" }]);
});

it("preserves explicit sequence padding, first-index lookup and gap stopping", async () => {
  const result = await run(["shot004.png", "shot005.png", "shot007.png"], "shot%03d.png", ["-f", "image2", "-pattern_type", "sequence", "-export_path_metadata", "1"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets.map(({ pts, pts_time, tags }: { pts: number; pts_time: string; tags: Record<string, string> }) => ({ pts, pts_time, tags })))
    .toEqual([
      { pts: 0, pts_time: "0.000000", tags: { "lavf.image2dec.source_path": "shot004.png", "lavf.image2dec.source_basename": "shot004.png" } },
      { pts: 1, pts_time: "0.040000", tags: { "lavf.image2dec.source_path": "shot005.png", "lavf.image2dec.source_basename": "shot005.png" } }
    ]);
});

it("preserves cumulative input limits with explicit sequence mode", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-f", "image2", "-pattern_type", "sequence"], png.length);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("EFBIG");
});

it.each(["unknown"])("rejects unsupported pattern type %s", async mode => {
  const result = await run(["in1.png"], "in%d.png", ["-pattern_type", mode]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-pattern_type requires sequence");
});

// Recorded with FFprobe 7.0.2: a second numeric conversion is invalid.
it("rejects recorded repeated image2 numeric placeholders without packets", async () => {
  const { args, files, exitCode } = repeatedPlaceholderCase;
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(exitCode);
  expect(output).not.toContain('"packets"');
});

it.each(["pct%%shot%03d.png", "pct%03dshot%%.png"])("keeps escaped percents separate from numeric placeholders in %s", async target => {
  const names = target.startsWith("pct%%") ? ["pct%shot001.png", "pct%shot002.png"] : ["pct001shot%.png", "pct002shot%.png"];
  const result = await run(names, target, ["-f", "image2", "-export_path_metadata", "1"]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toMatchObject(names.map((name, index) => ({
    pts: index, pts_time: (index / 25).toFixed(6),
    tags: { "lavf.image2dec.source_path": name, "lavf.image2dec.source_basename": name }
  })));
});

it.each([{ extra: [] }, { extra: ["-pattern_type", "sequence"] }])("still expands numbered inputs beside a literal pattern file with $extra", async ({ extra }) => {
  const result = await run(["shot%03d.png", "shot001.png", "shot002.png"], "shot%03d.png", ["-f", "image2", ...extra]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: 0, pts_time: "0.000000" }, { pts: 1, pts_time: "0.040000" }]);
});

it("does not fall back to numbered files when the literal pattern file is missing in none mode", async () => {
  const result = await run(["shot001.png"], "shot%03d.png", ["-f", "image2", "-pattern_type", "none"]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("ENOENT");
});

// Recorded with FFprobe 7.0.2; path tags, packet sizes and timing are compared.
it.each([...aliasCases, ...globCases, ...timestampModeCases, ...exportPathCases, ...loopCases])("matches recorded image2 packets $name", async ({ args, files, expected }) => {
  const fs = createMemoryFuseFileSystem();
  for (const [name, [hex, mtime]] of Object.entries(files)) {
    await writeFuseFile(fs, `/${name}`, Uint8Array.from(Buffer.from(hex!, "hex")));
    await setattrFusePath(fs, `/${name}`, { mtimeNs: BigInt(mtime!) });
  }
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  const actual = JSON.parse(output);
  for (const packet of actual.packets) delete packet.side_data_list;
  expect(actual).toEqual(expected);
});

it("rejects unmatched image globs", async () => {
  const result = await run(["other.png"], "shot*.png", ["-f", "image2", "-pattern_type", "glob"]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("No matching image sequence files found");
});

it("charges every glob image against cumulative input limits", async () => {
  const result = await run(["in2.png", "in1.png"], "in*.png", ["-f", "image2", "-pattern_type", "glob"], png.length);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("EFBIG");
});

it("leaves glob expansion to the asynchronous command", () => {
  expect(evalSyncFfprobe(png, ["-f", "image2", "-pattern_type", "glob", "in*.png"], () => png)).toBeUndefined();
});

it("keeps literal pattern input within its input budget in none mode", async () => {
  const names = ["shot%03d.png", "shot001.png", "shot002.png"];
  const args = ["-f", "image2", "-pattern_type", "none"];
  const result = await run(names, names[0]!, args, png.length);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: 0, pts_time: "0.000000" }]);
  const limited = await run(names, names[0]!, args, png.length - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.diagnostic).toContain("EFBIG");
});

it.each([1, 2])("reads only the literal pattern file's timestamp in none mode %i", async mode => {
  const result = await run(["shot%03d.png", "shot001.png"], "shot%03d.png",
    ["-f", "image2", "-pattern_type", "none", "-ts_from_file", String(mode)], undefined,
    [1600000000000000000n, 1700000000000000000n]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets).toEqual([{ pts: mode === 1 ? 1600000000 : 1600000000000000000, pts_time: "1600000000.000000" }]);
});

it("probes the literal pattern file synchronously in none mode", () => {
  const read = vi.fn(() => png);
  const output = evalSyncFfprobe(png, patternNoneCase.args, read);
  expect(output).toBeDefined();
  expect(read).toHaveBeenCalledExactlyOnceWith("shot%03d.png");
  expect(JSON.parse(output!).packets).toMatchObject([{ pts: 0, pts_time: "0.000000",
    tags: { "lavf.image2dec.source_path": "shot%03d.png", "lavf.image2dec.source_basename": "shot%03d.png" } }]);
});

// Numeric controls share the same image2 metadata switch as the boolean words.
it.each(["0", "1"])("accepts numeric image2 path metadata %s", async value => {
  const result = await run(["in1.png"], "in%d.png", ["-export_path_metadata", value]);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets[0].tags).toEqual(value === "1"
    ? { "lavf.image2dec.source_path": "in1.png", "lavf.image2dec.source_basename": "in1.png" }
    : undefined);
});

it.each(["2", "maybe", ""])("rejects invalid image2 path metadata %s", async value => {
  const result = await run(["in1.png"], "in%d.png", ["-export_path_metadata", value]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-export_path_metadata requires");
});

it.each([
  { interval: "%+#4", points: [0, 1, 2, 3], reads: 4 },
  { interval: "%+0.16", points: [0, 1, 2, 3], reads: 4 },
  { interval: "0.08%+#4", points: [2, 3, 4, 5], reads: 6 },
  { interval: "0.059999%+#2", points: [1, 2], reads: 3 },
  { interval: "0.06%+#2", points: [2, 3], reads: 4 },
  { interval: "0.060001%+#2", points: [2, 3], reads: 4 },
  { interval: "0.020%+#1", points: [1], reads: 2 },
  { interval: "0.58%+#1", points: [15], reads: 16 },
  { interval: "0.06%+#1,+0.02%+#1", points: [2, 4], reads: 5 },
  { interval: "%+#2,%+#2", points: [0, 1, 3, 4], reads: 5 },
  { interval: "0.08%+#2,0%+#1", points: [2, 3, 0], reads: 4 }
])("stops image replay at the required prefix for $interval", async ({ interval, points, reads }) => {
  const result = await run(["in5.png", "in6.png"], "in%d.png",
    ["-start_number", "4", "-loop", "1", "-read_intervals", interval], png.length * reads);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets.map((packet: { pts: number }) => packet.pts)).toEqual(points);
});

it.each([
  { target: "in*.png", extra: ["-pattern_type", "glob"] },
  { target: "in1.png", extra: [] },
  { target: "in%d.png", extra: ["-pattern_type", "none"] }
])("replays image2 $target within the packet and input limits", async ({ target, extra }) => {
  const result = await run(["in1.png", "in2.png", "in%d.png"], target,
    ["-f", "image2", ...extra, "-loop", "true", "-read_intervals", "%+#4"], png.length * 4);
  expect(result.exitCode, result.diagnostic).toBe(0);
  expect(JSON.parse(result.output).packets.map((packet: { pts: number }) => packet.pts)).toEqual([0, 1, 2, 3]);
});

it("charges replayed file bytes against the cumulative input limit", async () => {
  const result = await run(["in1.png", "in2.png"], "in%d.png", ["-loop", "1", "-read_intervals", "%+#4"], png.length * 3);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("EFBIG");
});

it.each(["2", "-1", "maybe", ""])("rejects invalid image2 loop value %s", async value => {
  const result = await run(["in1.png"], "in%d.png", ["-loop", value]);
  expect(result.exitCode).toBe(1);
  expect(result.diagnostic).toContain("-loop requires");
});

it("leaves literal image replay to the asynchronous command", () => {
  expect(evalSyncFfprobe(png, ["-f", "image2", "-loop", "1", "in.png"], () => png)).toBeUndefined();
});

it.each([
  { limits: { maxSamplesPerTrack: 3 }, expected: "maxSamplesPerTrack" },
  { limits: { maxFrames: 3, maxSamplesPerTrack: 4 }, expected: "maxFrames" }
])("bounds unterminated replay with $expected", async ({ limits, expected }) => {
  const plugin = getDefaultMediaRegistry().registry.findByFormatName("image2")!;
  await expect(probeImageSequence("in.png", plugin, async () => png, new MediaBudgetTracker(limits),
    new AbortController().signal, undefined, 0, 5, true, true, false, 0, async () => 0n,
    undefined, false, true)).rejects.toThrow(expected);
});

it.each(["cpu", "abort"])("checks %s immediately after reading a replayed image", async stop => {
  let now = 0, reads = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const controller = new AbortController(), budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  const plugin = getDefaultMediaRegistry().registry.findByFormatName("image2")!;
  const probe = vi.spyOn(plugin, "probe");
  const read = vi.fn(async () => {
    if (++reads === 3) {
      if (stop === "cpu") now = 2;
      else controller.abort(new Error("cancel replay"));
    }
    return png;
  });
  await expect(probeImageSequence("in.png", plugin, read, budget, controller.signal, undefined, 0, 5,
    true, false, false, 0, async () => 0n, undefined, false, true))
    .rejects.toThrow(stop === "cpu" ? "maxCpuMs" : "cancel replay");
  expect(read).toHaveBeenCalledTimes(3);
  expect(probe).toHaveBeenCalledTimes(2);
});
