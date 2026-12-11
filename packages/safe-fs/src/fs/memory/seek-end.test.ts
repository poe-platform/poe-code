import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "./index.js";

for (const access of ["read", "write", "snapshot"] as const) {
  for (const unlinked of [false, true]) {
    test(`seekEnd retains admitted ${access} handle across options-triggered release, unlinked=${unlinked}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const name = new TextEncoder().encode("input");
        const entry = await fs.create!(fs.root, name, { flag: "wx" });
        await fs.write!(entry.ino, entry.fh, 0n, Uint8Array.of(1, 2, 3));
        await fs.release(entry.ino, entry.fh);
        const fh = access === "snapshot" ? await fs.openSnapshot!(entry.ino) : await fs.open(entry.ino, { access });
        if (unlinked) await fs.unlink!(fs.root, name);
        await fs.forget(entry.ino, 1);
        const signal = new AbortController().signal;
        let released: Promise<void> | undefined;
        const length = await fs.seekEnd!(entry.ino, fh, {
          get signal() { released = fs.release(entry.ino, fh); return signal; },
        });
        expect(length).toBe(3n);
        expect(released).toBeDefined();
        await released;
        await expect(fs.seekEnd!(entry.ino, fh)).rejects.toMatchObject({ code: "EBADF", syscall: "lseek" });
      } finally { await fs.destroy(); }
    });
  }
}
