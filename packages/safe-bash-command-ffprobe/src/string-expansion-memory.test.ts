import { afterEach, expect, it, vi } from "vitest";
import { MediaBudgetTracker, wavAst } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";
import { StringValidation } from "./string-validation.js";
import { formatProbeText } from "./probe-text.js";

afterEach(() => vi.restoreAllMocks());

it("rejects replacement before constructing it and releases a failed reservation", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const validation = new StringValidation("json=sv=replace:svr=abcdefgh", budget);
  const replace = vi.spyOn(validation, "replace");
  await expect(validation.text("\udcff\udcfe").next()).rejects.toThrow("maxMemoryBytes");
  expect(replace).not.toHaveBeenCalled();
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

for (const stop of ["return", "throw"] as const) it(`bounds replacement chunks and releases ownership on ${stop}`, async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  const replacement = "x".repeat(8192), validation = new StringValidation(`json=svr=${replacement}`, budget);
  let closed = false, reads = 0;
  const output = validation.text(async function* () {
    try { reads++; yield "\udcff\udcfe"; reads++; yield "unread"; } finally { closed = true; }
  });
  const first = await output.next();
  expect(first.value).toBe("x".repeat(1024));
  expect(budget.getStats().currentMemoryBytes).toBe(2048);
  if (stop === "return") await output.return(undefined);
  else await expect(output.throw(new Error("cancelled"))).rejects.toThrow("cancelled");
  expect(closed).toBe(true); expect(reads).toBe(1);
  expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 0, peakMemoryBytes: 2048 });
});

for (const maxMemoryBytes of [1, 65536, undefined]) it(`admits command replacement with memory limit ${maxMemoryBytes}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Uint8Array.of(0));
  let stdout = "", stderr = "", budget!: MediaBudgetTracker;
  const close = vi.fn(async () => {}), metrics = vi.fn();
  const result = await createFfprobeCommand({
    limits: maxMemoryBytes === undefined ? {} : { maxMemoryBytes }, onMetrics: metrics,
    asts: [{ ...wavAst(), async probeRecords(_source, options) {
      budget = options!.budget!;
      return { streams: [], chapters: [], close, format: {
        filename: "/input", nb_streams: 0, nb_programs: 0, nb_stream_groups: 0,
        format_name: "wav", format_long_name: "WAV", start_time: "0", probe_score: 100,
        tags: { title: "\udcff\udcfe" }
      } };
    } }]
  }).execute({ command: "ffprobe", ...createCommandArguments([
    "-f", "wav", "-of", "json=sv=replace:svr=abcdefgh", "-show_entries", "format_tags=title", "/input"
  ]), cwd: "/", env: {}, fs, signal: new AbortController().signal,
  stdin: { async *[Symbol.asyncIterator]() {} },
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  if (maxMemoryBytes === 1) {
    expect(result).toEqual({ exitCode: 1 }); expect(stderr).toContain("maxMemoryBytes"); expect(stdout).toBe("");
  } else {
    expect(result, stderr).toEqual({ exitCode: 0 });
    expect(JSON.parse(stdout).format.tags.title).toBe("abcdefghabcdefgh");
    expect(metrics).toHaveBeenCalledWith(expect.objectContaining({ currentMemoryBytes: 0 }));
    expect(budget.getStats().peakMemoryBytes).toBeGreaterThan(0);
  }
  expect(budget.getStats().currentMemoryBytes).toBe(0);
  expect(close).toHaveBeenCalledTimes(1);
});

it("keeps bounded replacement chunks compatible with split Unicode and JSON escaping", async () => {
  const validation = new StringValidation('json=svr=' + 'x'.repeat(1023) + '😀"');
  let output = "";
  for await (const part of formatProbeText({ mode: "json", text: { kind: "text", chunks: () => validation.text("\udcff\udcfe") } })) output += part;
  expect(JSON.parse(output)).toBe(('x'.repeat(1023) + '😀"').repeat(2));
});

it("admits JSON escaping before serialization and releases it on early return", async () => {
  const text = { kind: "text" as const, *chunks() { yield "\u0000".repeat(8); } };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  const output = formatProbeText({ mode: "json", text }, undefined, budget);
  expect((await output.next()).value).toBe('"');
  const stringify = vi.spyOn(JSON, "stringify");
  await expect(output.next()).rejects.toThrow("maxMemoryBytes");
  expect(stringify).not.toHaveBeenCalled();
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

for (const failure of ["cancel", "output"] as const) it(`retires replacement and serialization on ${failure} before stdout`, async () => {
  const { writeProbeOutput } = await import("./probe-output.js");
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 65536, maxOutputBytes: 4 });
  const controller = new AbortController(), validation = new StringValidation("json=svr=" + "x".repeat(8192), budget);
  let closed = false, reads = 0, writes = 0;
  const text = { kind: "text" as const, chunks: () => validation.text(async function* () {
    try { reads++; yield "\udcff\udcfe"; reads++; yield "unread"; } finally { closed = true; }
  }) };
  const fs = createMemoryFuseFileSystem();
  await expect(writeProbeOutput({ command: "ffprobe", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} }, stdout: { async write() { writes++; } }
  }, formatProbeText({ mode: "json", text }, controller.signal, budget), total => {
    if (total > 1 && failure === "cancel") controller.abort(new Error("cancelled"));
    else if (failure === "output") budget.checkOutputBytes(total);
  }, undefined, undefined, budget)).rejects.toThrow(failure === "cancel" ? "cancelled" : "maxOutputBytes");
  expect(reads).toBe(1); expect(closed).toBe(true); expect(writes).toBe(0);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});
