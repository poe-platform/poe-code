import { afterEach, expect, it, vi } from "vitest";
import { MediaBudgetTracker, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { formatTaggedRows } from "./tag-format.js";
import { writeProbeOutput } from "./probe-output.js";

afterEach(() => vi.restoreAllMocks());

const stream = { index: 0, codec_type: "audio" as const, codec_tag_string: "", codec_tag: "0x0000",
  r_frame_rate: "0/0", avg_frame_rate: "0/0", time_base: "1/8000", disposition: {} };
const format = { filename: "/input", nb_streams: 2, nb_programs: 0, nb_stream_groups: 0,
  format_name: "cpu", format_long_name: "CPU test", start_time: "0", probe_score: 100 };

function fixture(args: string[]) {
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  };
  return { context, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

it.each([0, 2])("checks a two-row metadata source at elapsed %i ms and retires it", async elapsed => {
  let now = 0, retired = false;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const close = vi.fn(async () => {}), storageClose = vi.spyOn(PagedStorage.prototype, "close");
  const f = fixture(["-f", "cpu", "-show_streams", "-of", "json", "/input"]);
  await writeFuseFile(f.context.fs, "/input", Uint8Array.of(0));
  const plugin = { ...wavAst(), id: "cpu", formatName: "cpu", async probeRecords() {
    return { format, chapters: [], close, streams: { async *[Symbol.asyncIterator]() {
      try {
        yield stream;
        now = elapsed;
        yield { ...stream, index: 1 };
      } finally { retired = true; }
    } } };
  } };
  expect(await createFfprobeCommand({ asts: [plugin], limits: { maxCpuMs: 1 } }).execute(f.context)).toEqual({ exitCode: elapsed ? 1 : 0 });
  if (elapsed) { expect(f.stdout).toBe(""); expect(f.stderr).toContain("maxCpuMs"); }
  else { expect(JSON.parse(f.stdout).streams).toHaveLength(2); expect(f.stderr).toBe(""); }
  expect(retired).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  expect(storageClose).toHaveBeenCalledTimes(1);
  expect(await readFuseDirectory(f.context.fs, "/")).toEqual([expect.objectContaining({ name: new TextEncoder().encode("input"), type: "file" })]);
});

it.each(["-show_streams", "-show_packets"])("rejects expired rawvideo %s with no output", async section => {
  let now = 0, retired = false;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const f = fixture(["-show_error", "-f", "rawvideo", "-video_size", "1x1", "-pixel_format", "rgb24", section, "-"]);
  const stdin = (async function* () {
    try { yield Uint8Array.of(1, 2, 3); } finally { now = 2; retired = true; }
  })();
  expect(await createFfprobeCommand({ limits: { maxCpuMs: 1 } }).execute({ ...f.context, stdin })).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe(""); expect(f.stderr).toContain("maxCpuMs"); expect(retired).toBe(true);
  expect(await readFuseDirectory(f.context.fs, "/")).toEqual([]);
});

it("checks the budget after asynchronous tag validation without consuming the next chunk", async () => {
  let now = 0, reads = 0, retired = false;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const f = fixture(["-f", "cpu", "-show_streams", "-of", "json=sv=fail", "/input"]);
  await writeFuseFile(f.context.fs, "/input", Uint8Array.of(0));
  const plugin = { ...wavAst(), id: "cpu", formatName: "cpu", async probeRecords() {
    return { format, chapters: [], streams: [{ ...stream, tags: { title: {
      kind: "text" as const, async *chunks() {
        try { reads++; now = 2; yield "first"; reads++; yield "second"; } finally { retired = true; }
      }
    } } }] };
  } };
  expect(await createFfprobeCommand({ asts: [plugin], limits: { maxCpuMs: 1 } }).execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe(""); expect(f.stderr).toContain("maxCpuMs");
  expect(reads).toBe(1); expect(retired).toBe(true);
});

it("checks asynchronous stored tag selection even when it emits no fields", async () => {
  let now = 0, reads = 0, retired = false;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const budget = new MediaBudgetTracker({ maxCpuMs: 1 });
  const tags = { count: 2, async *entries() {
    try {
      reads++; now = 2; yield { key: "ignored", async *text() { yield "first"; } };
      reads++; yield { key: "ignored", async *text() { yield "second"; } };
    } finally { retired = true; }
  } };
  async function* rows() { yield { section: "format" as const, row: { tags: {} }, tags }; }
  const output = formatTaggedRows(rows(), ["-show_entries", "format_tags=title", "-of", "json", "-"], undefined, budget);
  await expect((async () => { for await (const part of output) void part; })()).rejects.toThrow("maxCpuMs");
  expect(reads).toBe(1); expect(retired).toBe(true);
});

it("checks the deadline after source retirement and before publishing staged output", async () => {
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const budget = new MediaBudgetTracker({ maxCpuMs: 1 }), f = fixture([]);
  const storageClose = vi.spyOn(PagedStorage.prototype, "close");
  await expect(writeProbeOutput(f.context, ["first", "second"], () => budget.checkCpu(), async () => { now = 2; })).rejects.toThrow("maxCpuMs");
  expect(f.stdout).toBe(""); expect(storageClose).toHaveBeenCalledTimes(1);
  expect(await readFuseDirectory(f.context.fs, "/")).toEqual([]);
});
