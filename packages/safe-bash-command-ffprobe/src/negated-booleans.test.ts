import { expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { wavAst, type MediaAstPlugin } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] });

for (const enabled of [false, true]) {
  it.each([
    ["unit", "stream=sample_rate", { programs: [], stream_groups: [], streams: [{ sample_rate: enabled ? "8000 Hz" : "8000" }] }],
    ["prefix", "stream=sample_rate", { programs: [], stream_groups: [], streams: [{ sample_rate: enabled ? "8 K" : "8000" }] }],
    ["show_data", "packet=size,data", { packets: [{ size: "2", ...(enabled ? { data: expect.stringContaining("00000000:") } : {}) }] }],
    ["count_packets", "stream=nb_read_packets", { programs: [], stream_groups: [], streams: [enabled ? { nb_read_packets: "1" } : {}] }]
  ] as const)(`applies the last %s flag (enabled=${enabled}) in command and synchronous parsing`, async (option, entries, expected) => {
    const switches = [`-${option}`, `-no${option}`];
    if (enabled) switches.reverse();
    const args = ["-v", "error", ...switches, "-of", "json", "-show_entries", entries, "/input.wav"];
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.wav", bytes);
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(expected);
    expect(evalSyncFfprobe(undefined, args, () => bytes)).toBe(output);
  });
}

it.each([
  "unit", "prefix", "byte_binary_prefix", "sexagesimal", "show_error", "show_format", "show_streams",
  "show_packets", "show_frames", "show_chapters", "show_programs", "show_program_version",
  "show_library_versions", "show_pixel_formats", "show_stream_groups", "count_frames", "count_packets", "show_data",
  "hide_banner", "sections"
])("disables the registered boolean %s", option => {
  const args = ["-of", "json", "-show_entries", "stream=index", "/input.wav"];
  const ordinary = evalSyncFfprobe(undefined, args, () => bytes);
  expect(ordinary).toBeDefined();
  expect(evalSyncFfprobe(undefined, [`-${option}`, `-no${option}`, ...args], () => bytes)).toBe(ordinary);
});

it.each([
  [["-unit", "-nounit"], "must specify an input file"],
  [["-prefix", "-noprefix"], "must specify an input file"],
  [["-show_data", "-noshow_data"], "must specify an input file"],
  [["-count_packets", "-nocount_packets"], "must specify an input file"],
  [["-show_program_version", "-noshow_program_version"], "must specify an input file"],
  ...["-nobogus", "-noshow_data_hash", "-noshow_entries", "-nof", "-nopretty", "-noshow_versions", "-nonounit"].map(option => [[option, "/input.wav"], `Unknown option ${option}`] as const)
] as const)("rejects invalid or incomplete arguments %j", async (args, message) => {
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  expect(diagnostic).toContain(message);
  expect(output).toBe("");
});

it("skips buffered payload and record work when data and counters are disabled", async () => {
  const base = wavAst();
  const records = base.probe(bytes);
  const probe = vi.fn(base.probe);
  const probeRecords = vi.fn<NonNullable<MediaAstPlugin["probeRecords"]>>(async (_source, options) => {
    expect(options).toMatchObject({ showPackets: false, showFrames: false });
    return { ...records,
      packets: { [Symbol.asyncIterator]() { throw new Error("unrequested packets"); } },
      frames: { [Symbol.asyncIterator]() { throw new Error("unrequested frames"); } }
    };
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", bytes);
  let diagnostic = "";
  const result = await createFfprobeCommand({ asts: [{ ...base, probe, probeRecords }] }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-show_data", "-noshow_data",
      "-count_packets", "-nocount_packets", "-count_frames", "-nocount_frames", "-show_streams", "/input.wav"]),
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(probeRecords).toHaveBeenCalledOnce();
  expect(probe).not.toHaveBeenCalled();
});
