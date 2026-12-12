import { createFs, readText } from "../../../../tests/helpers/fuse-filesystem.js";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { expect, it } from "vitest";
import { writeTaskStatus } from "./writer.js";
it("updates status without creating or consulting disk locks", async () => {
  const planPath = "/repo/plan.md";
  const raw = await createFs({
    [planPath]:
      "---\nkind: pipeline\nversion: 1\ntasks:\n  - id: work\n    title: Work\n    prompt: work\n    status: open\n---\n",
    "/repo/.plan.md.pipeline-status.lock": "abandoned"
  });
  const fs: FuseFileSystem = {
    ...raw,
    async create(parent, name, options) {
      if (new TextDecoder().decode(name).endsWith(".lock"))
        throw new Error("Disk locks are forbidden");
      return raw.create!(parent, name, options);
    }
  };
  await writeTaskStatus({ fs, planPath, taskId: "work", status: "done" });
  expect(await readText(raw, planPath)).toContain("status: done");
  expect(await readText(raw, "/repo/.plan.md.pipeline-status.lock")).toBe("abandoned");
});
