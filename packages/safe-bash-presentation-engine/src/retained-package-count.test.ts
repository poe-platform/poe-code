import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { RetainedValues } from "./retained-values.js";
import { RetainedOrder } from "./retained-order.js";
import { stageRetainedPackage } from "./retained-package-packing.js";

it("admits descriptor counts past classic ZIP before opening payloads", async () => {
  // Sorting and persistent string storage have their own suites. Keep this
  // descriptor-admission boundary independent of 65,535 database insertions.
  vi.spyOn(RetainedValues.prototype, "find").mockResolvedValue(undefined);
  vi.spyOn(RetainedValues.prototype, "store").mockResolvedValue({ start: 0, length: 0 });
  vi.spyOn(RetainedValues.prototype, "insert").mockResolvedValue(false);
  vi.spyOn(RetainedOrder.prototype, "add").mockResolvedValue(undefined);
  const fs = createMemoryFuseFileSystem(), openMember = vi.fn();
  async function* members() {
    for (let index = 0; index < 65535; index++) yield {
      part: `/part-${index}`, sha256: index === 65534 ? "invalid" : "0".repeat(64)
    };
  }
  try {
    await expect(stageRetainedPackage(members(), openMember, {
      archiveLimits: { maxMembers: 65535 }, workingStorage: { fs, directory: "/", cacheBytes: 16384 }
    })).rejects.toMatchObject({ code: "invalid-value", message: "A lowercase SHA-256 digest is required." });
    expect(openMember).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { vi.restoreAllMocks(); }
});
