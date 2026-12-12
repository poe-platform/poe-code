import { afterEach, describe, expect, it, vi } from "vitest";
import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { collectHumanPromptsFromReaders } from "./collect.js";
import { writeHumanPromptJsonl } from "./jsonl.js";
import type { TraceReader } from "./types.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-platform/safe-fs/fs/real", () => ({ openRealFuseFileSystem: host.open }));
afterEach(() => vi.clearAllMocks());

const reader: TraceReader = {
  id: "claude",
  defaultRoots: () => [],
  discover: async () => [],
  read: async () => {
    throw new Error("unused");
  }
};

describe("native trace filesystem ownership", () => {
  it("borrows an injected core and passes it directly to readers", async () => {
    const fs = await createFs(),
      destroy = vi.spyOn(fs, "destroy");
    const discover = vi.fn<TraceReader["discover"]>(async () => []);
    await collectHumanPromptsFromReaders([{ ...reader, discover }], { fs, sources: ["claude"] });
    expect(discover.mock.calls[0]?.[0].fs).toBe(fs);
    await writeHumanPromptJsonl([], "/records.jsonl", fs);
    expect(await readText(fs, "/records.jsonl")).toBe("");
    expect(destroy).not.toHaveBeenCalled();
    expect(host.open).not.toHaveBeenCalled();
  });
  it("owns the default core through completion of collection", async () => {
    const fs = await createFs(),
      destroy = vi.spyOn(fs, "destroy");
    host.open.mockResolvedValue(fs);
    const discover: TraceReader["discover"] = async ({ fs: actual }) => {
      expect(actual).toBe(fs);
      expect(destroy).not.toHaveBeenCalled();
      return [];
    };
    await collectHumanPromptsFromReaders([{ ...reader, discover }], { sources: ["claude"] });
    expect(host.open).toHaveBeenCalledWith("/");
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("preserves reader errors when owned cleanup also fails", async () => {
    const fs = await createFs(),
      failure = new Error("reader failed");
    const destroy = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    host.open.mockResolvedValue({ ...fs, destroy });
    await expect(
      collectHumanPromptsFromReaders(
        [
          {
            ...reader,
            discover: async () => {
              throw failure;
            }
          }
        ],
        { sources: ["claude"] }
      )
    ).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("reports owned cleanup failures after a successful JSONL write", async () => {
    const fs = await createFs(),
      failure = new Error("cleanup failed");
    host.open.mockResolvedValue({
      ...fs,
      destroy: async () => {
        throw failure;
      }
    });
    await expect(writeHumanPromptJsonl([], "/records.jsonl")).rejects.toBe(failure);
    expect(await readText(fs, "/records.jsonl")).toBe("");
  });
  it("preserves JSONL write errors and closes owned storage", async () => {
    const fs = await createFs(),
      failure = new Error("write failed");
    const destroy = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    host.open.mockResolvedValue({
      ...fs,
      write: async () => {
        throw failure;
      },
      destroy
    });
    await expect(
      writeHumanPromptJsonl([{ traceId: "one", source: "claude", text: "test" }], "/records.jsonl")
    ).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
  });
});
