import { createFs, seedFiles, readText, readTree } from "../test/native-files.js";
import { writeFuseFile, symlinkFusePath, type FuseFileSystem } from "@poe-platform/safe-fs/core";
let core: FuseFileSystem;

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal(),
  openHostSourceFileSystem: vi.fn(async () => ({ ...core, destroy: async () => {} }))
}));

const { dump } = await import("./dump.js");
const { run } = await import("./run.js");
const { migrateSnapshotFile } = await import("./migration-file.js");

describe("snapshot migration files", () => {
  it("preserves a leading BOM for checkpoint JSON validation", async () => {
    await writeFuseFile(core, "/repo/old.json", new TextEncoder().encode("\uFEFF" + await readText(core, "/repo/old.json")));
    await expect(migrateSnapshotFile({ cwd: "/repo", snapshotPath: "old.json", sourcePath: "old.ajs", inspect: true })).rejects.toBeInstanceOf(SyntaxError);
  });

  afterEach(() => vi.restoreAllMocks());
  beforeEach(async () => {
    core = await createFs();
    const execution = run("return 1;");
    await execution;
    await seedFiles(core, {
      "/repo/old.ajs": "return 1;",
      "/repo/new.ajs": "return import.meta.migration.count;",
      "/repo/old.json": await dump(execution)
    });
  });

  async function prepare() {
    const options = { cwd: "/repo", snapshotPath: "old.json", sourcePath: "old.ajs" };
    const result = await migrateSnapshotFile({ ...options, inspect: true });
    await writeFuseFile(core, "/repo/plan.json", new TextEncoder().encode(JSON.stringify({
        state: { count: 2 },
        reconciliation: {
          checkpointDigest: result.inspection.checkpointDigest,
          quiescent: true,
          calls: []
        }
      })));
    return {
      ...options,
      targetSourcePath: "new.ajs",
      planPath: "plan.json",
      outputPath: "next.json"
    };
  }

  it("inspects without writes, then exclusively publishes a portable continuation", async () => {
    const before = await readTree(core);
    const result = await migrateSnapshotFile({
      cwd: "/repo",
      snapshotPath: "old.json",
      sourcePath: "old.ajs",
      inspect: true
    });
    expect(result.inspection.unresolvedCalls).toEqual([]);
    expect(await readTree(core)).toEqual(before);
    const options = await prepare();
    expect((await migrateSnapshotFile(options)).outputPath).toBe("/repo/next.json");
    const snapshot = JSON.parse(await readText(core, "/repo/next.json"));
    expect(await run("return import.meta.migration.count;", { snapshot })).toMatchObject({ ok: true, returnValue: 2 });
    expect(await readText(core, "/repo/old.json")).toBe(before["/repo/old.json"]);
    expect(Object.keys(await readTree(core)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it.each(["old.json", "old.ajs", "plan.json", "existing.json", "linked.json"])(
    "never overwrites an existing output: %s",
    async (outputPath) => {
      const options = await prepare();
      await writeFuseFile(core, "/repo/existing.json", new TextEncoder().encode("preserved"));
      await symlinkFusePath(core, "/repo/old.json", "/repo/linked.json");
      const before = await readTree(core);
      await expect(migrateSnapshotFile({ ...options, outputPath })).rejects.toMatchObject({
        code: "EEXIST",
        message: expect.stringContaining("Choose a new output path")
      });
      expect(await readTree(core)).toEqual(before);
    }
  );

  it("validates dry runs without publishing files", async () => {
    const options = await prepare();
    const before = await readTree(core);
    await migrateSnapshotFile({ ...options, dryRun: true });
    expect(await readTree(core)).toEqual(before);
    await writeFuseFile(core, "/repo/plan.json", new TextEncoder().encode('{"state":2}'));
    await expect(migrateSnapshotFile({ ...options, dryRun: true })).rejects.toThrow();
  });

  it("cleans partially written temporary files after a storage failure", async () => {
    const options = await prepare();
    const before = await readTree(core);
    const write = core.write!;
    vi.spyOn(core, "write").mockImplementation(async (...args) => {
      await write(...args);
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    });
    await expect(migrateSnapshotFile(options)).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await readTree(core)).toEqual(before);
  });

  it.each([
    "missing-state",
    "missing-target",
    "blank-output",
    "wrong-source",
    "inspection-output",
    "invalid-json"
  ])("rejects invalid file requests without publishing: %s", async (mode) => {
    const options = await prepare();
    if (mode === "missing-state") {
      const plan = JSON.parse(await readText(core, "/repo/plan.json"));
      delete plan.state;
      await writeFuseFile(core, "/repo/plan.json", new TextEncoder().encode(JSON.stringify(plan)));
    }
    if (mode === "invalid-json") await writeFuseFile(core, "/repo/plan.json", new TextEncoder().encode("{"));
    const before = await readTree(core);
    await expect(
      migrateSnapshotFile({
        ...options,
        ...(mode === "missing-target" ? { targetSourcePath: undefined } : {}),
        ...(mode === "blank-output" ? { outputPath: " " } : {}),
        ...(mode === "wrong-source" ? { sourcePath: "new.ajs" } : {}),
        ...(mode === "inspection-output" ? { inspect: true } : {})
      })
    ).rejects.toThrow();
    expect(await readTree(core)).toEqual(before);
  });
});
