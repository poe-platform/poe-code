import type { FuseDirectoryHandle, FuseFileHandle, FuseFileSystem, FuseInode } from "../src/contracts/fuse.js";

function staticTokenContract(core: FuseFileSystem, ino: FuseInode, fh: FuseFileHandle, dh: FuseDirectoryHandle) {
  void core.getattr(ino, fh);
  void core.read(ino, fh, 0n, 1);
  void core.readdir(ino, dh, 0n, 1);
  // @ts-expect-error A file handle is not an inode and an inode is not a file handle.
  void core.read(fh, ino, 0n, 1);
  // @ts-expect-error File and directory handles cannot be swapped.
  void core.readdir(ino, fh, 0n, 1);
  // @ts-expect-error A directory handle cannot be released as a file handle.
  void core.release(ino, dh);
  // @ts-expect-error Symbols cannot construct native identities.
  const symbol: FuseInode = Symbol.for("inode");
  // @ts-expect-error A caller cannot construct a branded inode from an empty object.
  const object: FuseInode = {};
  void symbol; void object;
}
void staticTokenContract;
