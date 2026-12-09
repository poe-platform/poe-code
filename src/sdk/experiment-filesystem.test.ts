import { afterEach, expect, it, vi } from "vitest";
import { createFs, readText } from "../../packages/experiment-loop/testing/filesystem.js";
import { readExperimentJournal, appendExperimentJournalEntry } from "./experiment.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@poe-code/safe-fs/node", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@poe-code/safe-fs/node")>()),
  openRealFuseFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])(
  "retires owned journal readers and borrows injected cores (%s)",
  async (borrowed) => {
    const fs = await createFs();
    const destroy = vi.spyOn(fs, "destroy");
    host.open.mockResolvedValue(fs);
    await expect(
      readExperimentJournal({
        cwd: "/repo",
        homeDir: "/home/test",
        docPath: "plan.md",
        fs: borrowed ? fs : undefined
      })
    ).resolves.toEqual([]);
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);

it("appends journal entries through a borrowed native core", async () => {
  const fs = await createFs({ "/repo/.keep": "" });
  const destroy = vi.spyOn(fs, "destroy");
  const entry = {
    commit: "baseline",
    status: "keep" as const,
    output: "",
    agentOutput: "",
    durationMs: 1,
    timestamp: "2026-12-09T00:00:00Z"
  };
  await appendExperimentJournalEntry({
    cwd: "/repo",
    homeDir: "/home/test",
    docPath: "plan.md",
    fs,
    entry
  });
  expect(JSON.parse((await readText(fs, "/repo/plan.journal.jsonl")).trim())).toEqual(entry);
  expect(destroy).not.toHaveBeenCalled();
});

it("preserves journal failure over owned cleanup failure", async () => {
  const fs = await createFs();
  const primary = new Error("journal lookup denied");
  vi.spyOn(fs, "getattr").mockRejectedValue(primary);
  const destroy = vi.spyOn(fs, "destroy").mockRejectedValue(new Error("close failed"));
  host.open.mockResolvedValue(fs);
  try {
    await expect(
      appendExperimentJournalEntry({
        cwd: "/repo",
        homeDir: "/home/test",
        docPath: "plan.md",
        entry: {
          commit: "baseline",
          status: "keep",
          output: "",
          agentOutput: "",
          durationMs: 1,
          timestamp: "2026-12-09T00:00:00Z"
        }
      })
    ).rejects.toBe(primary);
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    destroy.mockRestore();
  }
});
