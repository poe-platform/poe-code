import { afterEach, expect, it, vi } from "vitest";
import { createFs, directoryNames } from "../testing/filesystem.js";
import { loadGaslightConfig } from "./config.js";
import { runGaslight } from "./run.js";
import { runGaslightDaemon } from "./daemon.js";
import { ingestGaslight } from "./ingest.js";

const host = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("#gaslight-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./platform.js")>()),
  openDefaultFileSystem: host.open
}));
afterEach(() => vi.clearAllMocks());

it.each([false, true])(
  "closes owned config hosts and borrows injected hosts (%s)",
  async (borrowed) => {
    const fs = await createFs({
      "/repo/.poe-code/gaslight.yaml": "prompt: Implement\nfollowups: [Check]\n"
    });
    host.open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, "destroy");
    await loadGaslightConfig("/repo", "/home/test", borrowed ? fs : undefined);
    expect(destroy).toHaveBeenCalledTimes(borrowed ? 0 : 1);
  }
);

it("closes the owned run host after validation fails", async () => {
  const fs = await createFs();
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  await expect(runGaslight({ cwd: "/repo", homeDir: "/home/test", planPaths: [] })).rejects.toThrow(
    "at least one plan"
  );
  expect(destroy).toHaveBeenCalledOnce();
});

it("closes the owned daemon host when stopped", async () => {
  const fs = await createFs();
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  const controller = new AbortController();
  controller.abort();
  await runGaslightDaemon({
    cwd: "/repo",
    homeDir: "/home/test",
    planDirectory: "/plans",
    signal: controller.signal
  });
  expect(destroy).toHaveBeenCalledOnce();
});

const collection = {
  traceCount: 1,
  records: [{ source: "codex" as const, traceId: "one", text: "Review carefully" }]
};
const generated = { stdout: "prompt: Implement\nfollowups: [Check]\n", stderr: "", exitCode: 0 };

it("removes generated configuration staging when rename fails", async () => {
  const fs = await createFs();
  vi.spyOn(fs, "rename").mockRejectedValue(new Error("rename failed"));
  await expect(
    ingestGaslight({
      fs,
      cwd: "/repo",
      homeDir: "/home/test",
      analysisAgent: "codex",
      collectHumanPrompts: async () => collection,
      spawn: async () => generated
    })
  ).rejects.toThrow("rename failed");
  expect(await directoryNames(fs, "/repo/.poe-code")).toEqual(["ingest"]);
});

it("preserves analysis failure over scratch cleanup failure", async () => {
  const fs = await createFs();
  const failure = new Error("analysis failed");
  vi.spyOn(fs, "unlink").mockRejectedValue(new Error("cleanup failed"));
  await expect(
    ingestGaslight({
      fs,
      cwd: "/repo",
      homeDir: "/home/test",
      analysisAgent: "codex",
      collectHumanPrompts: async () => collection,
      spawn: async () => {
        throw failure;
      }
    })
  ).rejects.toBe(failure);
});

it("closes the owned ingest host after early validation failure", async () => {
  const fs = await createFs();
  host.open.mockResolvedValue(fs);
  const destroy = vi.spyOn(fs, "destroy");
  await expect(
    ingestGaslight({ cwd: "/repo", homeDir: "/home/test", analysisAgent: "" })
  ).rejects.toThrow("analysisAgent");
  expect(destroy).toHaveBeenCalledOnce();
});

it("removes partial analysis scratch after its write fails", async () => {
  const fs = await createFs();
  const write = fs.write!;
  const failure = new Error("analysis input disk full");
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    await write(...args);
    throw failure;
  });
  await expect(ingestGaslight({ fs, cwd: "/repo", homeDir: "/home/test", analysisAgent: "codex", collectHumanPrompts: async () => collection, spawn: async () => generated })).rejects.toBe(failure);
  expect(await directoryNames(fs, "/repo/.poe-code/ingest")).toEqual([]);
});
