import { afterAll, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { withStagedProbeSource } from "./stream-input.js";
import { writeProbeOutput } from "./probe-output.js";
import { resolveFfprobeLimits } from "./options.js";

// Vary the owning abstraction's default without adding a command tuning option.
const defaults = vi.hoisted(() => ({ pages: 1 }));
vi.hoisted(() => vi.resetModules());
afterAll(() => {
  vi.doUnmock("@poe-code/safe-fs/storage");
  vi.resetModules();
});

vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], pages = defaults.pages) {
      super(context, pages);
    }
  } };
});

it.each([1, 8])("staged input inherits a %i-page default, spills at its boundary and closes", async pages => {
  defaults.pages = pages;
  const fs = createMemoryFuseFileSystem(), open = vi.spyOn(fs, "createAnonymous"), close = vi.spyOn(fs, "release");
  const capacity = pages * 16384;
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal };
  async function* input() {
    yield new Uint8Array(capacity - 8).fill(37);
    expect(open).not.toHaveBeenCalled();
    yield Uint8Array.of(42);
    expect(open).toHaveBeenCalledTimes(1);
  }
  await withStagedProbeSource(context, input(), async source => {
    expect(source.size).toBe(capacity - 7);
    expect(await source.read(0, 1)).toEqual(Uint8Array.of(37));
    expect(await source.read(source.size - 1, 1)).toEqual(Uint8Array.of(42));
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

for (const mode of ["success", "limit", "cancel", "source", "sink"] as const) {
  it(`accounts large output and cleans a one-page explicit test budget on ${mode}`, async () => {
    defaults.pages = 1;
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const open = vi.spyOn(fs, "createAnonymous"), close = vi.spyOn(fs, "release");
    const part = "é".repeat(4096), count = 129, size = part.length * 2 * count;
    const budget = new MediaBudgetTracker(resolveFfprobeLimits(mode === "limit" ? { maxOutputBytes: size - 1 } : undefined));
    let published = 0, admitted = 0, retired = false;
    async function* parts() {
      try {
        for (let i = 0; i < count; i++) {
          if (i === 5 && mode === "source") throw new Error("source failed");
          if (i === 5 && mode === "cancel") controller.abort(new Error("cancelled"));
          yield part;
        }
      } finally { retired = true; }
    }
    const context: CommandContext = {
      command: "ffprobe", ...createCommandArguments([]), fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} },
      stdout: { async write(bytes) {
        expect(retired).toBe(true);
        expect(admitted).toBe(size);
        if (mode === "sink") throw new Error("sink failed");
        expect(new TextDecoder().decode(bytes)).toBe("é".repeat(bytes.length / 2));
        published += bytes.length;
      } }
    };
    const result = writeProbeOutput(context, parts(), total => { admitted = total; budget.checkOutputBytes(total); });
    if (mode === "success") { await result; expect(published).toBe(size); }
    else {
      await expect(result).rejects.toThrow(mode === "limit" ? "maxOutputBytes" : mode === "cancel" ? "cancelled" : `${mode} failed`);
      expect(published).toBe(0);
    }
    expect(retired).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
}
