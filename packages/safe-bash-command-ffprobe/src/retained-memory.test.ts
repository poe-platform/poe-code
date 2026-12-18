import { expect, it, vi } from "vitest";
import { wavAst, type MediaBudgetTracker, type MediaProbeSource } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

async function run(
  probe: (source: MediaProbeSource, budget: MediaBudgetTracker) => Promise<void>,
  maxMemoryBytes?: number,
  failure?: "read" | "cancel" | "short" | "close" | "partial" | "invalid",
) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.wav", Uint8Array.of(1, 2, 3));
  const controller = new AbortController();
  let budget!: MediaBudgetTracker;
  const originalRead = fs.read.bind(fs);
  const read = vi.spyOn(fs, "read");
  read.mockImplementation(async (...args) => {
    if (failure === "read") throw new Error("read failure");
    if (failure === "cancel") controller.abort(new Error("cancel failure"));
    if (failure === "short") return new Uint8Array();
    if (failure === "invalid") return new Uint8Array(args[3] + 1);
    if (failure === "partial") args[3] = 1;
    return originalRead(...args);
  });
  const originalRelease = fs.release.bind(fs);
  const release = vi.spyOn(fs, "release").mockImplementation(async (...args) => {
    await originalRelease(...args);
    if (failure === "close") throw new Error("close failure");
  });
  let diagnostic = "";
  const metrics = vi.fn();
  const NativeBytes = Uint8Array;
  const allocations: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(NativeBytes, {
    construct(target, args) {
      if (typeof args[0] === "number") allocations.push(args[0]);
      return Reflect.construct(target, args);
    }
  }));
  try {
    const command = createFfprobeCommand({
      limits: maxMemoryBytes === undefined ? {} : { maxMemoryBytes }, onMetrics: metrics,
      asts: [{ ...wavAst(), async probeRecords(source, options) {
        budget = options!.budget!;
        await probe(source, budget);
        return { streams: [], chapters: [], format: {
          filename: "/input.wav", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0,
          format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100
        } };
      } }]
    });
    let error: unknown;
    const result = await Promise.resolve(command.execute({
      command: "ffprobe", ...createCommandArguments(["-f", "wav", "-show_streams", "/input.wav"]),
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    })).catch(reason => { error = reason; });
    return { result, error, diagnostic, budget, read, release, allocations, metrics };
  } finally { vi.unstubAllGlobals(); }
}

it("rejects a retained copy before allocation or filesystem read", async () => {
  const result = await run(async source => { await source.read(0, 3); }, 1);
  expect(result.result?.exitCode).toBe(1);
  expect(result.diagnostic).toContain("maxMemoryBytes");
  expect(result.read).not.toHaveBeenCalled();
  expect(result.allocations).not.toContain(3);
  expect(result.release).toHaveBeenCalledTimes(1);
  expect(result.budget.getStats().currentMemoryBytes).toBe(0);
});

it("admits the filesystem buffer alongside the retained copy before reading", async () => {
  const result = await run(async source => { await source.read(0, 3); }, 5);
  expect(result.result?.exitCode).toBe(1);
  expect(result.diagnostic).toContain("maxMemoryBytes");
  expect(result.read).not.toHaveBeenCalled();
  expect(result.budget.getStats().currentMemoryBytes).toBe(0);
  expect(result.release).toHaveBeenCalledTimes(1);
});

for (const limit of [6, undefined]) it(`keeps returned copies charged until cleanup with limit ${limit}`, async () => {
  const result = await run(async (source, budget) => {
    expect(await source.read(0, 3)).toEqual(Uint8Array.of(1, 2, 3));
    expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 3, peakMemoryBytes: 6 });
  }, limit);
  expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
  expect(result.metrics).toHaveBeenCalledWith(expect.objectContaining({ currentMemoryBytes: 0, peakMemoryBytes: 6 }));
  expect(result.release).toHaveBeenCalledTimes(1);
});

it("accounts for overlapping reads and keeps their results independent", async () => {
  const result = await run(async (source, budget) => {
    const [first, second] = await Promise.all([source.read(0, 3), source.read(0, 3)]);
    expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 6, peakMemoryBytes: 12 });
    first[0] = 9;
    expect(second).toEqual(Uint8Array.of(1, 2, 3));
  }, 12);
  expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
  expect(result.budget.getStats().currentMemoryBytes).toBe(0);
});

for (const failure of ["read", "cancel", "short", "close"] as const) it(`releases buffers and handle on ${failure} failure`, async () => {
  const result = await run(async source => { await source.read(0, 3); }, 6, failure);
  if (failure === "cancel") expect(result.error).toEqual(new Error("cancel failure"));
  else {
    expect(result.result?.exitCode).toBe(1);
    expect(result.diagnostic).toContain(failure === "short" ? "Truncated" : `${failure} failure`);
  }
  expect(result.budget.getStats().currentMemoryBytes).toBe(0);
  expect(result.release).toHaveBeenCalledTimes(1);
});

it("fills partial filesystem reads without retaining their temporary charges", async () => {
  const result = await run(async (source, budget) => {
    expect(await source.read(0, 3)).toEqual(Uint8Array.of(1, 2, 3));
    expect(budget.getStats().currentMemoryBytes).toBe(3);
  }, 6, "partial");
  expect(result.result, result.diagnostic).toEqual({ exitCode: 0 });
  expect(result.read).toHaveBeenCalledTimes(3);
  expect(result.budget.getStats()).toMatchObject({ currentMemoryBytes: 0, peakMemoryBytes: 6 });
});

it("releases reservations when the filesystem returns an invalid read", async () => {
  const result = await run(async source => { await source.read(0, 3); }, 6, "invalid");
  expect(result.diagnostic).toContain("Invalid media source read");
  expect(result.budget.getStats().currentMemoryBytes).toBe(0);
  expect(result.release).toHaveBeenCalledTimes(1);
});

it("preserves unrelated charges when a later retained read exceeds the limit", async () => {
  const result = await run(async (source, budget) => {
    budget.allocateMemory(2);
    await source.read(0, 3);
    await source.read(0, 3);
  }, 8);
  expect(result.result?.exitCode).toBe(1);
  expect(result.diagnostic).toContain("maxMemoryBytes");
  expect(result.read).toHaveBeenCalledTimes(1);
  expect(result.budget.getStats().currentMemoryBytes).toBe(2);
  result.budget.releaseMemory(2);
  expect(result.release).toHaveBeenCalledTimes(1);
});
