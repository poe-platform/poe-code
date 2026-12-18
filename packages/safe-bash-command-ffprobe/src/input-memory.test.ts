import { expect, it, vi } from "vitest";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, createInputReader } from "./media.js";

function context(stdin: AsyncIterable<Uint8Array>, signal = new AbortController().signal): CommandContext {
  return {
    command: "ffprobe", ...createCommandArguments([]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal, stdin,
    stdout: { async write() {} }, stderr: { async write() {} }
  };
}

async function* chunks(...values: number[][]) {
  for (const value of values) yield Uint8Array.from(value);
}

it("rejects the first owned copy before allocation and closes stdin", async () => {
  let closed = false;
  const source = (async function* () {
    try { yield Uint8Array.of(1, 2, 3, 4); } finally { closed = true; }
  })();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1, maxInputBytes: 8 });
  await expect(createInputReader(context(source), budget)("-")).rejects.toThrow("maxMemoryBytes");
  expect(closed).toBe(true);
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

for (const values of [[[1, 2, 3, 4]], [[1, 2], [3, 4]]]) {
  it(`accounts for ${values.length} chunks coexisting with the result and releases ownership`, async () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 });
    const reader = createInputReader(context(chunks(...values)), budget);
    expect(await reader("-")).toEqual(Uint8Array.of(1, 2, 3, 4));
    expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 4, peakMemoryBytes: 8 });
    reader.dispose();
    reader.dispose();
    expect(budget.getStats().currentMemoryBytes).toBe(0);
  });
}

it("admits the final concatenation before allocating it and preserves unrelated charges", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 9 });
  budget.allocateMemory(2);
  const reader = createInputReader(context(chunks([1, 2], [3, 4])), budget);
  await expect(reader("-")).rejects.toThrow("maxMemoryBytes");
  expect(budget.getStats().currentMemoryBytes).toBe(2);
});

for (const failure of ["read", "cancel", "input", "caller"]) {
  it(`releases partial copies on ${failure} failure`, async () => {
    const controller = new AbortController();
    const source = (async function* () {
      yield Uint8Array.of(1, 2);
      if (failure === "read") throw new Error("read failure");
      if (failure === "cancel") controller.abort(new Error("cancel failure"));
      yield Uint8Array.of(3, 4);
    })();
    const command = context(source, controller.signal);
    if (failure === "caller") Object.assign(command, { inputBudget: { maxBytes: 3, check(total: number) { if (total > 3) throw new Error("caller failure"); } } });
    const budget = new MediaBudgetTracker({ maxInputBytes: failure === "input" ? 3 : 8 });
    await expect(createInputReader(command, budget)("-")).rejects.toThrow(failure === "input" ? "maxInputBytes" : `${failure} failure`);
    expect(budget.getStats().currentMemoryBytes).toBe(0);
  });
}

it("keeps memory admission enabled for previously admitted input", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1, maxInputBytes: 0 });
  await expect(createInputReader(context(chunks()), budget)("-", chunks([1, 2]), true)).rejects.toThrow("maxMemoryBytes");
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

it("keeps quotas disabled by default and charges retained results cumulatively", async () => {
  const budget = new MediaBudgetTracker();
  const reader = createInputReader(context(chunks()), budget);
  await reader("-", chunks([1, 2, 3, 4]));
  await reader("-", chunks([5, 6]));
  expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 6, peakMemoryBytes: 8 });
  reader.dispose();
  expect(budget.getStats().currentMemoryBytes).toBe(0);
});

for (const protocol of ["concat", "concatf"]) {
  for (const limit of [7, 8]) it(`${protocol} admits simultaneous parts and result with budget ${limit}`, async () => {
    const command = context(chunks());
    await writeFuseFile(command.fs, "/a", Uint8Array.of(1, 2));
    await writeFuseFile(command.fs, "/b", Uint8Array.of(3, 4));
    await writeFuseFile(command.fs, "/list", new TextEncoder().encode("a\nb"));
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
    const reader = createInputReader(command, budget);
    const result = reader(protocol === "concat" ? "concat:a|b" : "concatf:list");
    if (limit === 7) await expect(result).rejects.toThrow("maxMemoryBytes");
    else {
      expect(await result).toEqual(Uint8Array.of(1, 2, 3, 4));
      expect(budget.getStats()).toMatchObject({ currentMemoryBytes: 4, peakMemoryBytes: 8 });
      reader.dispose();
    }
    expect(budget.getStats().currentMemoryBytes).toBe(0);
  });

  it(`${protocol} releases previous parts when a later input fails`, async () => {
    const command = context(chunks());
    await writeFuseFile(command.fs, "/a", Uint8Array.of(1, 2));
    await writeFuseFile(command.fs, "/list", new TextEncoder().encode("a\nmissing"));
    const budget = new MediaBudgetTracker();
    const reader = createInputReader(command, budget);
    await expect(reader(protocol === "concat" ? "concat:a|missing" : "concatf:list")).rejects.toThrow();
    expect(budget.getStats().currentMemoryBytes).toBe(0);
  });
}

it("ffprobe releases buffered input before reporting metrics", async () => {
  const command = context(chunks([1, 2, 3, 4]));
  Object.assign(command, createCommandArguments(["-f", "rawvideo", "-video_size", "1x1", "-pixel_format", "rgb24", "-show_packets", "-"]));
  let diagnostic = "";
  command.stderr.write = async chunk => { diagnostic += new TextDecoder().decode(chunk); };
  const onMetrics = vi.fn();
  expect(await createFfprobeCommand({ limits: { maxMemoryBytes: 8 }, onMetrics }).execute(command), diagnostic).toEqual({ exitCode: 0 });
  expect(onMetrics).toHaveBeenCalledWith(expect.objectContaining({ currentMemoryBytes: 0, peakMemoryBytes: 8 }));
});
