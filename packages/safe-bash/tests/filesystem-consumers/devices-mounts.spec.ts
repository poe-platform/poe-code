import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs";
import { afterEach, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createMountFuseFileSystem } from "@poe-code/safe-fs/fs/mount";
import { Shell } from "../../src/shell/index.js";


const bytes = (value: string) => new TextEncoder().encode(value);

const owned: FuseFileSystem[] = [];

afterEach(async () => { for (const fs of owned.splice(0).reverse()) await fs.destroy(); });


async function fixture(historical = true) {
  const root = createMemoryFuseFileSystem();
  owned.push(root);
  if (historical) {
    await mkdirFusePath(root, "/dev");
    await writeFuseFile(root, "/dev/null", bytes("historical"));
  }
  await writeFuseFile(root, "/ordinary", bytes("ordinary"));
  await symlinkFusePath(root, "/dev/null", "/alias");
  await symlinkFusePath(root, "dev/null", "/relative");
  await symlinkFusePath(root, "/dev", "/devices");
  const other = createMemoryFuseFileSystem();
  owned.push(other);
  await writeFuseFile(other, "/ordinary", bytes("readonly"));
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/other", core: other, readOnly: true }]);
  owned.push(mounted);
  const mutations = ["create", "write", "append", "unlink", "rmdir", "rename", "mkdir", "symlink", "link", "setattr"] as const;
  const spies = mutations.map(method => vi.spyOn(root, method));
  return { root, mounted, untouched() { for (const spy of spies) expect(spy).not.toHaveBeenCalled(); } };
}


it("protects mixed-mount aliases at the actual Shell filesystem boundary", async () => {
  const { root, mounted, untouched } = await fixture();
  const shell = new Shell({ fs: mounted });
  shell.register({ name: "probe", async execute({ fs, stdout }) {
    await stdout.write(await readFuseFile(fs, "/alias"));
    await writeFuseFile(fs, "/alias", bytes("must-discard"));
    return { exitCode: 0 };
  } });
  shell.register({ name: "emit", async execute({ stdout }) { await stdout.write(bytes("must-discard")); return { exitCode: 0 }; } });
  try {
    const result = await shell.exec("probe; emit >> /alias");
    expect(result.exitCode).toBe(0); expect(result.stdout).toBe(""); expect(result.stderr).toBe("");
    untouched();
    expect(await readFuseFile(root, "/dev/null")).toEqual(bytes("historical"));
  } finally { await shell.dispose(); }
});
