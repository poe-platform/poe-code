import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, removeFusePath, symlinkFusePath } from "@poe-platform/safe-fs/core";
import { createFs } from "../../test/native-files.js";
import { makeFsModule } from "./fs.js";

let adapter: ReturnType<typeof createMemoryFuseFileSystem>;
beforeEach(async () => {
  adapter = await createFs({ "/grant/input": "allowed", "/outside/input": "outside" });
});
afterEach(async () => { vi.restoreAllMocks(); await adapter.destroy(); });

it("rejects an escaping symlink present during root checks", async () => {
  await removeFusePath(adapter, "/grant/input");
  await symlinkFusePath(adapter, "/outside/input", "/grant/input");
  await expect(makeFsModule({ adapter, root: "/grant" }).readFile("input", "utf8"))
    .rejects.toMatchObject({ code: "EACCES" });
});

it("keeps the opened file identity when its path is replaced by an escaping symlink", async () => {
  const read = adapter.read.bind(adapter);
  vi.spyOn(adapter, "read").mockImplementationOnce(async (...args) => {
    await removeFusePath(adapter, "/grant/input");
    await symlinkFusePath(adapter, "/outside/input", "/grant/input");
    return read(...args);
  });
  const fs = makeFsModule({ adapter, root: "/grant" });
  await expect(fs.readFile("input", "utf8")).resolves.toBe("allowed");
  await expect(fs.readFile("input", "utf8")).rejects.toMatchObject({ code: "EACCES" });
});
