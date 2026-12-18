import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { writeProbeOutput } from "./probe-output.js";

const raw = ["-f", "rawvideo", "-video_size", "1x1", "-pixel_format", "rgb24", "-show_streams", "-"];

function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let stdout = "", stderr = "", retired = false;
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: (async function* () { try { yield Uint8Array.of(1, 2, 3); } finally { retired = true; } })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  };
  return { context, fs, controller, get stdout() { return stdout; }, get stderr() { return stderr; }, get retired() { return retired; } };
}

it.each(["json", "default", "compact", "csv", "flat", "ini", "xml"])("writes identical %s report bytes to a virtual file", async writer => {
  const args = ["-of", writer, ...raw], baseline = fixture(args);
  expect(await createFfprobeCommand().execute(baseline.context)).toEqual({ exitCode: 0 });
  const output = fixture(["-o", "result.json", ...args]);
  await writeFuseFile(output.fs, "/result.json", new TextEncoder().encode("old contents".repeat(100)));
  expect(await createFfprobeCommand().execute(output.context), output.stderr).toEqual({ exitCode: 0 });
  expect(await readFuseFile(output.fs, "/result.json")).toEqual(new TextEncoder().encode(baseline.stdout));
  expect(output.stdout).toBe("");
  expect(output.retired).toBe(true);
});

for (const args of [
  ["-o"],
  ["-o", "/first", "-o", "/second", ...raw]
]) it(`rejects invalid output arguments before writing: ${args.join(" ")}`, async () => {
  const f = fixture(args);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stderr).toContain(args.length === 1 ? "Missing value for -o" : "already specified");
  expect(f.stdout).toBe("");
  expect(await readFuseDirectory(f.fs, "/")).toEqual([]);
});

for (const args of [
  ["-show_program_version"],
  ["-show_error", "/missing"]
]) it(`routes structured reports without a readable input: ${args.join(" ")}`, async () => {
  const baseline = fixture(["-of", "json", ...args]), f = fixture(["-o", "/report", "-of", "json", ...args]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual(await createFfprobeCommand().execute(baseline.context));
  expect(await readFuseFile(f.fs, "/report")).toEqual(new TextEncoder().encode(baseline.stdout));
  expect(f.stdout).toBe("");
});

it("preserves an existing destination when cumulative report admission fails", async () => {
  const baseline = fixture(["-of", "json", ...raw]);
  await createFfprobeCommand().execute(baseline.context);
  const f = fixture(["-o", "/report", "-of", "json", ...raw]), previous = Uint8Array.of(42);
  await writeFuseFile(f.fs, "/report", previous);
  const result = await createFfprobeCommand({ limits: { maxOutputBytes: new TextEncoder().encode(baseline.stdout).length - 1 } }).execute(f.context);
  expect(result).toEqual({ exitCode: 1 });
  expect(f.stderr).toContain("maxOutputBytes");
  expect(await readFuseFile(f.fs, "/report")).toEqual(previous);
  expect(f.stdout).toBe("");
  expect(f.retired).toBe(true);
});

it("closes report storage and the destination after a write failure", async () => {
  const f = fixture(["-o", "/report", "-show_error", "-of", "json", ...raw]);
  const write = vi.spyOn(f.fs, "write").mockRejectedValue(new Error("destination failed"));
  const release = vi.spyOn(f.fs, "release"), close = vi.spyOn(PagedStorage.prototype, "close");
  try {
    expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
    expect(f.stderr).toContain("destination failed");
    expect(f.stdout).toBe("");
    expect(f.retired).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { close.mockRestore(); }
});

it("preserves cancellation and closes the file and report storage", async () => {
  const f = fixture(["-o", "/report", ...raw]), reason = new Error("cancel report");
  vi.spyOn(f.fs, "write").mockImplementation(async () => { f.controller.abort(reason); throw reason; });
  const release = vi.spyOn(f.fs, "release"), close = vi.spyOn(PagedStorage.prototype, "close");
  try {
    await expect(createFfprobeCommand().execute(f.context)).rejects.toBe(reason);
    expect(f.stdout).toBe("");
    expect(f.retired).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  } finally { close.mockRestore(); }
});

it("streams admitted staged bytes to the destination in bounded chunks", async () => {
  const f = fixture([]), size = 100000;
  let admitted = 0, written = 0, retired = false;
  const write = f.fs.write!.bind(f.fs);
  vi.spyOn(f.fs, "write").mockImplementation(async (...args) => {
    expect(admitted).toBe(size);
    expect(retired).toBe(true);
    expect(args[3].length).toBeLessThanOrEqual(16384);
    written += args[3].length;
    return write(...args);
  });
  await writeProbeOutput(f.context, ["x".repeat(size)], total => { admitted = total; }, async () => { retired = true; }, "/report");
  expect(written).toBe(size);
  expect((await readFuseFile(f.fs, "/report")).length).toBe(size);
  expect(f.stdout).toBe("");
});

it("defers file output from the synchronous fast path to command execution", () => {
  expect(evalSyncFfprobe(Uint8Array.of(1, 2, 3), ["-o", "/report", ...raw])).toBeUndefined();
});

it("preserves retained audio metadata when selecting a destination", async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] }, { tags: { title: "tiny" } });
  const args = ["-show_format", "-show_streams", "-of", "json", "/input.wav"];
  const baseline = fixture(args), f = fixture(["-o", "/report", ...args]);
  for (const current of [baseline, f]) {
    await writeFuseFile(current.fs, "/input.wav", bytes);
    expect(await createFfprobeCommand().execute(current.context), current.stderr).toEqual({ exitCode: 0 });
  }
  expect(await readFuseFile(f.fs, "/report")).toEqual(new TextEncoder().encode(baseline.stdout));
  expect(f.stdout).toBe("");
});

it("reports destination open failures after retiring input", async () => {
  const f = fixture(["-o", "/missing/report", ...raw]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stderr).toContain("ENOENT");
  expect(f.stdout).toBe("");
  expect(f.retired).toBe(true);
  expect(await readFuseDirectory(f.fs, "/")).toEqual([]);
});

it("does not open the destination when cancelled during staging", async () => {
  const f = fixture([]), reason = new Error("cancel staging");
  async function* parts() { yield "first"; f.controller.abort(reason); yield "last"; }
  await expect(writeProbeOutput(f.context, parts(), () => {}, undefined, "/report")).rejects.toBe(reason);
  expect(await readFuseDirectory(f.fs, "/")).toEqual([]);
  expect(f.stdout).toBe("");
});

it("creates an empty file for an empty report", async () => {
  const f = fixture(["-o", "/report", ...raw.filter(arg => arg !== "-show_streams")]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 0 });
  expect(await readFuseFile(f.fs, "/report")).toEqual(new Uint8Array(0));
  expect(f.stdout).toBe("");
});
