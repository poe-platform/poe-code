import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/contracts";

export function trackFileOpens(core: FuseFileSystem, reads: string[]): FuseFileSystem {
  const paths = new Map<FuseInode, string>([[core.root, ""]]);
  return {
    ...core,
    async lookup(parent, name, options) {
      const entry = await core.lookup(parent, name, options);
      paths.set(entry.ino, `${paths.get(parent)}/${new TextDecoder().decode(name)}`);
      return entry;
    },
    async open(inode, options) {
      const path = paths.get(inode);
      if (path === undefined) throw new Error("Opened an inode without an observed lookup");
      reads.push(path);
      return core.open(inode, options);
    }
  };
}
