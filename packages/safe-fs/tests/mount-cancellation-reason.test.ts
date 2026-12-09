import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";

for (const reason of [null, false, 0, -0, "", Number.NaN]) {
  it(`mount metadata query preserves cancellation reason ${Object.is(reason, -0) ? "-0" : String(reason)}`, async () => {
    const backing = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const query = vi.fn(async (...args: Parameters<typeof backing.getattr>) => {
      const stat = await backing.getattr(...args);
      controller.abort(reason);
      return stat;
    });
    const fs = createMountFuseFileSystem([{ path: "/", core: { ...backing, getattr: query }, readOnly: false }]);
    try {
      try { await fs.getattr(fs.root, undefined, { signal: controller.signal }); expect.fail("expected cancellation"); }
      catch (error) { expect(Object.is(error, reason)).toBe(true); }
      expect(query).toHaveBeenCalledTimes(1);
      try { await fs.getattr(fs.root, undefined, { signal: controller.signal }); expect.fail("expected pre-abort"); }
      catch (error) { expect(Object.is(error, reason)).toBe(true); }
      expect(query).toHaveBeenCalledTimes(1);
    } finally { await fs.destroy(); await backing.destroy(); }
  });
}
