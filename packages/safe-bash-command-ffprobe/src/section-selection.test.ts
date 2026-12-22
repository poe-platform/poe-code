import { expect, it } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { wavAst, type MediaAstPlugin } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeResult } from "./media.js";

const chapter = { id: 0, time_base: "1/1000", start: 0, start_time: "0.000000", end: 1000, end_time: "1.000000", tags: { title: "One" } };
const metadata = new TextEncoder().encode(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n");
it.each([
  ["chapter_tags=title", { chapters: [{ tags: { title: "One" } }] }],
  ["chapters", { chapters: [chapter] }],
  ["chapters=", {}],
  ["chapter_tags=", {}],
  ["chapter=:chapter_tags=title", { chapters: [{ tags: { title: "One" } }] }]
] as const)("selects chapter descendants with %s", (entries, expected) => {
  expect(JSON.parse(evalSyncFfprobe(metadata, ["-show_entries", entries, "-of", "json", "-"])!)).toEqual(expected);
});

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });
const base = wavAst().probe(bytes, { showPackets: true, showFrames: true });
const packet = { ...base.packets![0]!, tags: { title: "Packet", ignored: "hidden" } };
const frame = { ...base.frames![0]!, tags: { title: "Frame", ignored: "hidden" } };
const sideData = [{ side_data_type: "Skip Samples", skip_samples: 1 }];
const opts = { printFormat: "json", showFormat: false, showStreams: false, showPackets: false, showFrames: false, showChapters: false, showPrograms: false };

it.each([
  ["packet_tags=title", true, false, { packets: [{ tags: { title: "Packet" } }] }],
  ["frame_tags=title", false, true, { frames: [{ tags: { title: "Frame" } }] }],
  ["packet_side_data=skip_samples", true, false, { packets: [{ side_data_list: [{ skip_samples: 1 }] }] }],
  ["frame_side_data=skip_samples", false, true, { frames: [{ side_data_list: [{ skip_samples: 1 }] }] }],
  ["packet_side_data_list", true, false, { packets: [{ side_data_list: sideData }] }],
  ["frame_side_data_list", false, true, { frames: [{ side_data_list: sideData }] }],
  ["packets", true, false, { packets: [packet] }],
  ["frames", false, true, { frames: [frame] }],
  ["packet_tags=:frame_side_data=", false, false, {}],
  ["packets=:frames=", false, false, {}],
  ["tags=title", true, true, { programs: [], stream_groups: [], streams: [{}], chapters: [], format: {},
    packets_and_frames: [{ type: "packet", tags: { title: "Packet" } }, { type: "frame", tags: { title: "Frame" } }] }]
] as const)("acquires only the requested row families for %s", async (entries, packets, frames, expected) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", bytes);
  let calls = 0, output = "";
  const records = { ...base,
    packets: [{ ...(entries.includes("side_data") ? base.packets![0]! : packet), ...(entries.includes("side_data") ? { side_data_list: sideData } : {}) }],
    frames: [{ ...(entries.includes("side_data") ? base.frames![0]! : frame), ...(entries.includes("side_data") ? { side_data_list: sideData } : {}) }]
  };
  const plugin: MediaAstPlugin = { ...wavAst(), async probeRecords(_source, options) {
    calls++;
    expect(options?.showPackets).toBe(packets);
    expect(options?.showFrames).toBe(frames);
    return { ...records,
      packets: { async *[Symbol.asyncIterator]() { expect(packets).toBe(true); yield* records.packets; } },
      frames: { async *[Symbol.asyncIterator]() { expect(frames).toBe(true); yield* records.frames; } }
    };
  } };
  const result = await createFfprobeCommand({ asts: [plugin] }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-show_entries", entries, "-of", "json", "/input.wav"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
  });
  expect(result.exitCode).toBe(0);
  expect(calls).toBe(1);
  expect(JSON.parse(output)).toEqual(expected);
  expect(JSON.parse(formatFfprobeResult(records, { ...opts, showEntries: entries }))).toEqual(expected);
});

it("resolves generic tags in every existing report without leaking other fields", () => {
  const records = { ...base, chapters: [chapter], packets: [packet], frames: [frame],
    streams: [{ ...base.streams[0]!, tags: { title: "Stream", ignored: "hidden" } }],
    programs: [{ program_id: 1, program_num: 1, nb_streams: 1, pmt_pid: 256, pcr_pid: 257, tags: { title: "Program", ignored: "hidden" }, streams: [base.streams[0]!] }],
    format: { ...base.format!, tags: { title: "Format", ignored: "hidden" } }
  };
  expect(JSON.parse(formatFfprobeResult(records, { ...opts, showEntries: "tags=title" }))).toEqual({
    programs: [{ tags: { title: "Program" }, streams: [{ tags: { title: "Stream" } }] }], stream_groups: [],
    packets_and_frames: [{ type: "packet", tags: { title: "Packet" } }, { type: "frame", tags: { title: "Frame" } }],
    streams: [{ tags: { title: "Stream" } }], chapters: [{ tags: { title: "One" } }], format: { tags: { title: "Format" } }
  });
});

it("expands root through the report hierarchy", () => {
  const result = JSON.parse(formatFfprobeResult({ ...base, chapters: [chapter], packets: [packet], frames: [frame] }, { ...opts, showEntries: "root" }));
  expect(result.chapters).toEqual([chapter]);
  expect(result.packets_and_frames).toEqual([{ type: "packet", ...packet }, { type: "frame", ...frame }]);
  expect(result.streams).toHaveLength(1);
  expect(result.format).toEqual({ ...base.format, tags: undefined });
});

it("selects parent streams and their descendants", () => {
  const result = JSON.parse(formatFfprobeResult(base, { ...opts, showEntries: "streams" }));
  expect(result).toEqual({ programs: [], stream_groups: [], streams: base.streams.map(stream => ({ ...stream, id: undefined, initial_padding: 0 })) });
});
