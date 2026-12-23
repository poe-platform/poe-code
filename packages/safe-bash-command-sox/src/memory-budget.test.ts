import { expect, it, onTestFinished, vi } from "vitest";
import { encodeWav, decodePcm } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({ sampleRate: 8, channels: [Float64Array.of(.25, .5, -.25, -.5)] }, { bitsPerSample: 16 });
  await writeFuseFile(fs, "/in.wav", input);
  await writeFuseFile(fs, "/out.wav", Uint8Array.of(1, 2, 3));
  const stderr: Uint8Array[] = [];
  const context = {
    command: "sox", args: ["in.wav", "out.wav", "reverse"], cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: async () => {} },
    stderr: { write: async (bytes: Uint8Array) => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext;
  return { context, input, stderr };
}

it("denies reverse before allocating input or replacing the destination", async () => {
  const { context, stderr } = await fixture();
  const reserve = vi.fn(() => { throw new Error("shared memory exhausted"); });
  expect(await createSoxCommand().execute({ ...context, memoryBudget: { reserve } })).toEqual({ exitCode: 1 });
  expect(reserve).toHaveBeenCalled();
  expect(Buffer.concat(stderr).toString()).toContain("shared memory exhausted");
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(Uint8Array.of(1, 2, 3));
});

it("preserves reverse with an accepted shared budget and releases every reservation", async () => {
  const { context } = await fixture();
  const releases: ReturnType<typeof vi.fn>[] = [];
  const reserve = vi.fn(() => { const release = vi.fn(); releases.push(release); return release; });
  expect(await createSoxCommand().execute({ ...context, memoryBudget: { reserve } })).toEqual({ exitCode: 0 });
  expect([...decodePcm(await readFuseFile(context.fs, "/out.wav")).channels[0]!]).toEqual([-.5, -.25, .5, .25]);
  expect(reserve).toHaveBeenCalled();
  for (const release of releases) expect(release).toHaveBeenCalledOnce();
});

function ledger(maximum = Infinity, denyAt = -1) {
  let live = 0, peak = 0;
  const requests: number[] = [];
  const releases: ReturnType<typeof vi.fn>[] = [];
  return {
    requests, releases,
    get live() { return live; },
    get peak() { return peak; },
    reserve(bytes: number) {
      requests.push(bytes);
      if (requests.length - 1 === denyAt || live + bytes > maximum)
        throw new Error("shared memory exhausted");
      live += bytes;
      peak = Math.max(peak, live);
      const release = vi.fn(() => { live -= bytes; });
      releases.push(release);
      return release;
    }
  };
}

it.each([[], ["repeat", "1"], ["pad", "1s", "1s"], ["gain", "-l", "6"], ["vol", "2", "power"], ["vol", "-3dB"], ["stat"],
  ["mcompand", "0,0 -60,-60,0,0 -6", "1", "0,0 -60,-60,0,0"]])(
  "unwinds a denial at every allocation boundary without changing output: %j", async (...effects) => {
    const { context } = await fixture();
    const args = ["in.wav", "out.wav", "reverse", ...effects];
    const accepted = ledger();
    expect(await createSoxCommand().execute({ ...context, args, memoryBudget: accepted })).toEqual({ exitCode: 0 });
    expect(accepted.requests).toContain(4 * Float64Array.BYTES_PER_ELEMENT);
    expect(accepted.live).toBe(0);
    for (let denyAt = 0; denyAt < accepted.requests.length; denyAt++) {
      await writeFuseFile(context.fs, "/out.wav", Uint8Array.of(1, 2, 3));
      const denied = ledger(Infinity, denyAt);
      expect(await createSoxCommand().execute({ ...context, args, memoryBudget: denied })).toEqual({ exitCode: 1 });
      expect(await readFuseFile(context.fs, "/out.wav")).toEqual(Uint8Array.of(1, 2, 3));
      expect(denied.live).toBe(0);
      for (const release of denied.releases) expect(release).toHaveBeenCalledOnce();
    }
  }
);

it.each(["failure", "cancellation"])("holds output through downstream %s and cleans up", async mode => {
  const { context, input } = await fixture();
  const memoryBudget = ledger();
  const controller = new AbortController();
  const reason = Object.assign(new Error("downstream stopped"), { code: "EPIPE" });
  let held = 0;
  const stdout = { write: async () => {
    held = memoryBudget.live;
    if (mode === "cancellation") controller.abort(reason);
    throw reason;
  } };
  await expect(createSoxCommand().execute({ ...context, args: ["in.wav", "-t", "wav", "-", "reverse"],
    stdout, signal: controller.signal, memoryBudget })).rejects.toBe(reason);
  expect(held).toBeGreaterThanOrEqual(input.length);
  expect(memoryBudget.live).toBe(0);
  for (const release of memoryBudget.releases) expect(release).toHaveBeenCalledOnce();
});

it("keeps overlapping invocations on one ledger until the downstream write finishes", async () => {
  const { context, input } = await fixture();
  const args = ["in.wav", "-t", "wav", "-", "reverse"];
  const measured = ledger();
  expect(await createSoxCommand().execute({ ...context, args, memoryBudget: measured })).toEqual({ exitCode: 0 });
  const shared = ledger(measured.peak);
  let entered!: () => void, finish!: () => void;
  const writing = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const first = createSoxCommand().execute({ ...context, args, memoryBudget: shared,
    stdout: { write: async () => { entered(); await pending; } } });
  await writing;
  const held = shared.live;
  expect(held).toBeGreaterThanOrEqual(input.length);
  try {
    expect(await createSoxCommand().execute({ ...context, args, memoryBudget: shared })).toEqual({ exitCode: 1 });
    expect(shared.live).toBe(held);
  } finally { finish(); }
  expect(await first).toEqual({ exitCode: 0 });
  expect(shared.live).toBe(0);
  expect(await createSoxCommand().execute({ ...context, args, memoryBudget: shared })).toEqual({ exitCode: 0 });
  expect(shared.live).toBe(0);
  for (const release of shared.releases) expect(release).toHaveBeenCalledOnce();
});

it("releases stdin chunks and closes the producer when the next copy is denied", async () => {
  const { context, input } = await fixture();
  let closed = false;
  const memoryBudget = ledger();
  const requests = memoryBudget.requests;
  const stdin = (async function* () {
    try {
      yield input.subarray(0, 26);
      expect(requests).toContain(26);
      // The first retained chunk is still owned while requesting the second.
      expect(memoryBudget.live).toBeGreaterThanOrEqual(26);
      yield input.subarray(26);
    } finally { closed = true; }
  })();
  let chunks = 0;
  const reserve = (bytes: number) => {
    if (bytes === 26 && ++chunks === 2) throw new Error("shared memory exhausted");
    return memoryBudget.reserve(bytes);
  };
  expect(await createSoxCommand().execute({ ...context, stdin, args: ["-t", "wav", "-", "out.wav", "reverse"],
    memoryBudget: { reserve } })).toEqual({ exitCode: 1 });
  expect(closed).toBe(true);
  expect(memoryBudget.live).toBe(0);
  expect(await readFuseFile(context.fs, "/out.wav")).toEqual(Uint8Array.of(1, 2, 3));
  for (const release of memoryBudget.releases) expect(release).toHaveBeenCalledOnce();
});

it("admits before allocation and keeps backing storage alive for a retained view", async () => {
  const { AudioMemory } = await import("./memory.js");
  const budget = ledger(32);
  const memory = new AudioMemory(budget);
  const samples = memory.allocate(32, () => new Float64Array(4));
  const allocate = vi.fn(() => new Float64Array(1));
  expect(() => memory.allocate(8, allocate)).toThrow("shared memory exhausted");
  expect(allocate).not.toHaveBeenCalled();
  memory.retain([samples.subarray(1, 2)]);
  expect(budget.live).toBe(32);
  memory.retain([]);
  expect(budget.live).toBe(0);
  memory.release();
  for (const release of budget.releases) expect(release).toHaveBeenCalledOnce();
});
