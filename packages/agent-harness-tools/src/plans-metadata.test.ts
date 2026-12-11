import { createMemFs } from "../testing/filesystem.js";
import { readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { describe, expect, it } from "vitest";
import { archivePlan } from "./plans.js";

const selected = "/repo/plans/plan.md";
const archived = "/repo/plans/archive/plan.md";
const content =
  "---\nkind: pipeline\nversion: 1\nfinalization: teardown_completed\ntasks:\n  - id: work\n    status: done\n---\nKeep the completed work.\n";

describe("archive progress metadata", () => {
  it("commits finalization acknowledgement in the archive transition", async () => {
    const raw = await createMemFs({ [selected]: content });
    await archivePlan({
      cwd: "/repo",
      homeDir: "/home/test",
      planDirectory: "plans",
      id: "plan",
      fs: raw,
      metadataPatch: { finalization: "completed" }
    });
    const updated = new TextDecoder().decode(await readFuseFile(raw, archived));
    expect(updated).toContain("state: archived");
    expect(updated).toContain("finalization: completed");
    expect(updated).toContain("status: done");
    expect(updated).toContain("Keep the completed work.");
    await expect(statFusePath(raw, selected)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not acknowledge a failed archive or overwrite its destination", async () => {
    const raw = await createMemFs({ [selected]: content, [archived]: "Older archive" });
    await expect(
      archivePlan({
        cwd: "/repo",
        homeDir: "/home/test",
        planDirectory: "plans",
        id: "plan",
        fs: raw,
        metadataPatch: { finalization: "completed" }
      })
    ).rejects.toMatchObject({ name: "TaskAlreadyExistsError" });
    expect(new TextDecoder().decode(await readFuseFile(raw, selected))).toBe(content);
    expect(new TextDecoder().decode(await readFuseFile(raw, archived))).toBe("Older archive");
  });
});
