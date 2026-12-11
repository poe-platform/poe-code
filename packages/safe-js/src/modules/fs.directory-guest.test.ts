import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath } from "@poe-platform/safe-fs/core";
import { run } from "../core.js";
import { makeFsModule } from "./fs.js";

it("SafeJS guest readdir uses the native directory core", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dir/nested", { recursive: true });
    await writeFuseFile(fs, "/dir/note", Uint8Array.of(1));
    await writeFuseFile(fs, "/dir/nested/leaf", Uint8Array.of(2));
    await symlinkFusePath(fs, "nested", "/dir/link");
    const result = await run('import {readdir} from "fs"; return (await readdir("/dir", {recursive:true})).sort();', { modules: { fs: makeFsModule({ adapter: fs }) } });
    expect(result).toMatchObject({ ok: true, returnValue: ["link", "nested", "nested/leaf", "note"] });
  } finally {
    await fs.destroy();
  }
});
