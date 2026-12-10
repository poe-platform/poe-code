import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { lineEndingCommands } from "../../src/commands/line-endings/index.js";

const opened: FuseFileSystem[] = [];

afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });


for (const command of ["dos2unix", "unix2dos"]) {
  for (const profile of ["publish", "conflict", "unsupported"] as const) it(`${command} preserves native publication requirements: ${profile}`, async () => {
    const fs = createMemoryFuseFileSystem();
    opened.push(fs);
    await writeFuseFile(fs, "/input", new TextEncoder().encode("a\r\nlast"));
    const publish = fs.publish!;
    const publication = vi.spyOn(fs, "publish").mockImplementation(async (...args) => {
      if (profile === "conflict") await writeFuseFile(fs, "/output", new TextEncoder().encode("competing output"));
      return publish(...args);
    });
    if (profile === "unsupported") delete fs.publish;
    const shell = new Shell({ fs }).use(lineEndingCommands());
    try {
      const result = await shell.exec(`${command} --newfile /input /output`);
      expect(await readFuseFile(fs, "/input")).toEqual(new TextEncoder().encode("a\r\nlast"));
      if (profile === "publish") {
        expect(result.exitCode, result.stderr).toBe(0);
        expect(await readFuseFile(fs, "/output")).toEqual(new TextEncoder().encode(command === "dos2unix" ? "a\nlast" : "a\r\nlast"));
        expect(publication).toHaveBeenCalledOnce();
      } else {
        expect(result.exitCode).toBe(1);
        if (profile === "conflict") {
          expect(publication).toHaveBeenCalledOnce();
          expect(await readFuseFile(fs, "/output")).toEqual(new TextEncoder().encode("competing output"));
        } else {
          expect(publication).not.toHaveBeenCalled();
          await expect(statFusePath(fs, "/output")).rejects.toMatchObject({ code: "ENOENT" });
        }
      }
      expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort())
        .toEqual(profile === "unsupported" ? ["input"] : ["input", "output"]);
    } finally { await shell.dispose(); }
  });
}
