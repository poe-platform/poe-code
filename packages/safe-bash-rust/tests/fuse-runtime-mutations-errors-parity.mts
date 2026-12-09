import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { FsError } from "../../safe-fs/src/contracts/errors.js";
import { mkdirFusePath, removeFusePath, rmdirFusePath } from "../../safe-fs/src/fs/fuse-path-mutations.js";

test("recursive mkdir stops at a missing root", async () => {
  const raw = createMemoryFuseFileSystem();
  let attempts = 0;
  const fs = { ...raw, async getattr() { throw new FsError(++attempts <= 3 ? "ENOENT" : "EIO"); } };
  await assert.rejects(mkdirFusePath(fs, "missing", { recursive: true }), { code: "ENOENT" });
  assert.equal(attempts, 2);
  await raw.destroy();
});
for (const [cleanup, force, path] of [["forget", false, "/tree"], ["releasedir", false, "/tree"], ["forget", true, "/tree/sub"], ["releasedir", true, "/tree/sub"]] as const) test(`vanished target preserves ${cleanup} failure (force=${force})`, async () => {
  const raw = createMemoryFuseFileSystem();
  await mkdirFusePath(raw, "/tree/sub", { recursive: true });
  let sub: Parameters<typeof raw.opendir>[0] | undefined;
  const failure = new FsError("EIO", { message: `${cleanup} failed` });
  const fs = { ...raw,
    async lookup(...args: Parameters<typeof raw.lookup>) { const entry = await raw.lookup(...args); if (new TextDecoder().decode(args[1]) === "sub") sub = entry.ino; return entry; },
    async rmdir(...args: Parameters<NonNullable<typeof raw.rmdir>>) {
      if (new TextDecoder().decode(args[1]) === "sub") await rmdirFusePath(raw, "/tree/sub");
      return raw.rmdir!(...args);
    },
    async readdir(...args: Parameters<typeof raw.readdir>) {
      if (cleanup === "releasedir" && args[0] === sub) { await rmdirFusePath(raw, "/tree/sub"); throw new FsError("ENOENT"); }
      return raw.readdir(...args);
    },
    async forget(...args: Parameters<typeof raw.forget>) { await raw.forget(...args); if (cleanup === "forget" && args[0] === sub) throw failure; },
    async releasedir(...args: Parameters<typeof raw.releasedir>) { await raw.releasedir(...args); if (cleanup === "releasedir" && args[0] === sub) throw failure; },
  };
  await assert.rejects(removeFusePath(fs, path, { recursive: true, force }), error => error === failure);
  await raw.destroy();
});
