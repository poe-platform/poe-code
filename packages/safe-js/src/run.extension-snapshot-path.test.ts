import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-platform/safe-fs/core";
import {readText} from "../test/native-files.js";

let fs: ReturnType<typeof createMemoryFuseFileSystem>;
vi.mock("#safe-js-platform", async importOriginal => ({
  ...await importOriginal(), openHostSourceFileSystem: vi.fn(async () => ({...fs, destroy: async () => {}}))
}));
const {run} = await import("./core.js");
const {declareHostOperation} = await import("./interp/host-bridge.js");

it("writes an extension checkpoint through the file backend", async () => {
  fs = createMemoryFuseFileSystem();
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  const mark = vi.fn(() => {now.mockReturnValue(100);});
  const source = "mark(); return 42;";
  try {
    expect(await run(source, {extensions: [], bindings: {mark: declareHostOperation(mark, "re-issue")},
      snapshotPath: "/state.json", snapshotIntervalMs: 10, snapshotWriteMaxAttempts: 1, snapshotWriteRetryDelayMs: 0
    })).toMatchObject({ok: true, returnValue: 42});
    const snapshot = JSON.parse(await readText(fs, "/state.json"));
    expect(await run(source, {extensions: [], snapshot, bindings: {mark: declareHostOperation(mark, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 42});
    expect(mark).toHaveBeenCalledOnce();
  } finally {now.mockRestore(); await fs.destroy();}
});
