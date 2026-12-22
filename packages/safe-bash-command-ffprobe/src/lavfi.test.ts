import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";
import cases from "./fixtures/lavfi.json" with { type: "json" };

async function run(args: string[], options: MediaCommandsOptions = {}, context: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand(options).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...context
  });
  return { ...result, stdout, stderr };
}

// Recorded FFprobe 7.0.2 output, including both positional and -i input syntax.
it.each(cases)("probes finite virtual source $args", async ({ args, expected }) => {
  const actual = await run(args);
  expect(actual.exitCode, actual.stderr).toBe(0);
  expect(JSON.parse(actual.stdout)).toEqual(expected);
});

it.each([
  ["sine=r=8000:d=0.25", { maxSamplesPerTrack: 1 }, "maxSamplesPerTrack"],
  ["sine=r=8000:d=0.25", { maxFrames: 1 }, "maxFrames"],
  ["testsrc=s=16x12:r=4:d=0.5", { maxFrames: 1 }, "maxFrames"],
  ["color=s=16x16:r=25:d=0.04", { maxPixelsPerFrame: 255 }, "maxPixelsPerFrame"],
  ["sine=r=8000:d=0.25", { maxDurationSeconds: 0.1 }, "maxDurationSeconds"],
  ["sine=r=8000:d=0.25", { maxStreams: 0 }, "maxStreams"]
] as const)("enforces source limits for %s", async (source, limits, diagnostic) => {
  const actual = await run(["-f", "lavfi", source, "-count_frames", "-show_streams", "-of", "json"], { limits });
  expect(actual.exitCode).toBe(1);
  expect(actual.stderr).toContain(diagnostic);
  expect(actual.stdout).toBe("");
});

it.each(["sine", "sine=d=-1", "sine=d=Infinity", "sine=d=1,volume=2", "testsrc=d=1;testsrc=d=1",
  "movie=/input.mp4", "sine=d=1:unknown=2", "sine=r=0:d=1", "testsrc=s=0x12:d=1", "testsrc=r=0:d=1"])(
  "rejects unsupported or unbounded source %s without file lookup", async source => {
    const actual = await run(["-f", "lavfi", source, "-show_streams"]);
    expect(actual.exitCode).toBe(1);
    expect(actual.stderr).toContain("lavfi");
    expect(actual.stderr).not.toContain("ENOENT");
  }
);

it("retains ordinary file input behavior", async () => {
  const actual = await run([cases[0]!.args[5]!, "-show_streams"]);
  expect(actual.exitCode).toBe(1);
  expect(actual.stderr).toContain("ENOENT");
});

it("stops producing records at the output limit", async () => {
  let work = 0;
  const actual = await run(["-f", "lavfi", "testsrc=s=16x12:r=25:d=10000", "-show_frames", "-of", "json"],
    { limits: { maxOutputBytes: 1000 } }, { checkBudget() { if (++work > 1000) throw new Error("enumerated too far"); } });
  expect(actual.exitCode).toBe(1);
  expect(actual.stderr).toContain("maxOutputBytes");
  expect(actual.stdout).toBe("");
});

it("honors cancellation during source counting", async () => {
  const controller = new AbortController();
  let work = 0;
  await expect(run(["-f", "lavfi", "testsrc=s=16x12:r=25:d=10000", "-count_frames", "-show_streams"], {}, {
    signal: controller.signal, checkBudget() { if (++work === 50) controller.abort(new Error("cancel source")); }
  })).rejects.toThrow("cancel source");
});

it("preserves parent work budget errors", async () => {
  let work = 0;
  await expect(run(["-f", "lavfi", "sine=r=8000:d=10000", "-count_frames", "-show_streams"], {}, {
    checkBudget() { if (++work === 50) throw new Error("source work exhausted"); }
  })).rejects.toThrow("source work exhausted");
});

it("describes partial audio frames with matching packet timing", async () => {
  const actual = await run(["-f", "lavfi", "sine=r=8000:d=0.25", "-show_entries",
    "packet=pts,duration,size,pos:frame=pts,nb_samples,pkt_size", "-of", "json"]);
  expect(actual.exitCode, actual.stderr).toBe(0);
  expect(JSON.parse(actual.stdout).packets_and_frames).toEqual([
    { type: "packet", pts: 0, duration: 1024, size: "2048" },
    { type: "frame", pts: 0, nb_samples: 1024, pkt_size: "2048" },
    { type: "packet", pts: 1024, duration: 976, size: "1952" },
    { type: "frame", pts: 1024, nb_samples: 976, pkt_size: "1952" }
  ]);
});

it("counts a source once when requesting both packets and frames", async () => {
  const actual = await run(["-f", "lavfi", "testsrc=s=16x12:r=8/2:d=0.5", "-count_frames", "-count_packets",
    "-show_entries", "stream=time_base,nb_read_frames,nb_read_packets:packet=pts,size:frame=pts,width,height,pix_fmt", "-of", "json"],
    { limits: { maxFrames: 2, maxSamplesPerTrack: 2 } });
  expect(actual.exitCode, actual.stderr).toBe(0);
  expect(JSON.parse(actual.stdout)).toMatchObject({
    streams: [{ time_base: "1/4", nb_read_frames: "2", nb_read_packets: "2" }],
    packets_and_frames: [
      { type: "packet", pts: 0, size: "576" }, { type: "frame", pts: 0, width: 16, height: 12, pix_fmt: "rgb24" },
      { type: "packet", pts: 1, size: "576" }, { type: "frame", pts: 1, width: 16, height: 12, pix_fmt: "rgb24" }
    ]
  });
});

it("counts long sources with bounded memory", async () => {
  let peak = 0;
  const actual = await run(["-f", "lavfi", "color=s=1920x1080:r=25:d=100", "-count_frames",
    "-show_entries", "stream=nb_read_frames", "-of", "json"], {
    limits: { maxMemoryBytes: 65536 }, onMetrics(stats) { peak = stats.peakMemoryBytes; }
  });
  expect(actual.exitCode, actual.stderr).toBe(0);
  expect(JSON.parse(actual.stdout).streams).toEqual([{ nb_read_frames: "2500" }]);
  expect(peak).toBeLessThan(65536);
});

it.each(["-show_data", "-show_data_hash"])("rejects unsupported payload inspection %s", async option => {
  const actual = await run(["-f", "lavfi", "sine=d=1", option, ...(option === "-show_data_hash" ? ["CRC32"] : [])]);
  expect(actual.exitCode).toBe(1);
  expect(actual.stderr).toContain("Unsupported lavfi packet data");
});

it("honors the source feature toggle", async () => {
  const actual = await run(cases[0]!.args, { features: { lavfiSources: false } });
  expect(actual.exitCode).toBe(1);
  expect(actual.stderr).toContain("lavfi sources are disabled");
});

it("defers virtual sources from the synchronous file fast path without reading files", () => {
  let reads = 0;
  expect(evalSyncFfprobe(undefined, cases[0]!.args, () => { reads++; return undefined; })).toBeUndefined();
  expect(reads).toBe(0);
});
