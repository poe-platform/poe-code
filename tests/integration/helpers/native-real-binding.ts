import { constants } from "node:os";
import { vi } from "vitest";
import type { NativeRealBinding, NativeRealStat, NativeSeekBinding } from "@poe-code/safe-fs/testing/native";

export function nativeRealStat(changes: Partial<NativeRealStat> = {}): NativeRealStat {
  return { dev: 1n, ino: 1n, mode: 0o040755, uid: 0, gid: 0, size: 0n, nlink: 1n, blocks: 0n,
    atimeSec: 0n, atimeNsec: 0, mtimeSec: 0n, mtimeNsec: 0, ctimeSec: 0n, ctimeNsec: 0, ...changes };
}

/** ABI mocks keep native resource ownership visible without loading an addon. */
export function nativeRealBinding() {
  return {
    seekEnd: vi.fn<NativeSeekBinding["seekEnd"]>(async () => ({ offset: 0n, errno: 0 })),
    realRoot: vi.fn<NativeRealBinding["realRoot"]>(async () => ({ errno: 0, fd: 10, stat: nativeRealStat() })),
    realLookup: vi.fn<NativeRealBinding["realLookup"]>(async () => ({ errno: constants.errno.ENOENT })),
    realGetattr: vi.fn<NativeRealBinding["realGetattr"]>(async () => ({ errno: 0, stat: nativeRealStat() })),
    realAccess: vi.fn<NativeRealBinding["realAccess"]>(async () => ({ errno: 0 })),
    realOpen: vi.fn<NativeRealBinding["realOpen"]>(async () => ({ errno: constants.errno.ENOTSUP })),
    realRead: vi.fn<NativeRealBinding["realRead"]>(async () => ({ errno: constants.errno.EBADF })),
    realReadlink: vi.fn<NativeRealBinding["realReadlink"]>(async () => ({ errno: constants.errno.EINVAL })),
    realClose: vi.fn<NativeRealBinding["realClose"]>(async () => ({ errno: 0 })),
    realOpendir: vi.fn<NativeRealBinding["realOpendir"]>(async () => ({ errno: 0, fd: 20 })),
    realReaddir: vi.fn<NativeRealBinding["realReaddir"]>(async () => ({ errno: 0, entries: [], eof: true })),
    realReleasedir: vi.fn<NativeRealBinding["realReleasedir"]>(async () => ({ errno: 0 })),
  };
}
