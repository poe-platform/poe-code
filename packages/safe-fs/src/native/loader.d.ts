export interface NativeSeekBinding {
  seekEnd(descriptor: number): Promise<{ offset: bigint; errno: number }>;
}

export function loadBinding(): Promise<NativeSeekBinding>;

export interface NativeRealStat {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: bigint;
  readonly nlink: bigint;
  readonly blocks: bigint;
  readonly ioBlockSize?: bigint;
  readonly rdevMajor?: bigint;
  readonly rdevMinor?: bigint;
  readonly birthtimeSec?: bigint;
  readonly birthtimeNsec?: number;
  readonly atimeSec: bigint;
  readonly atimeNsec: number;
  readonly mtimeSec: bigint;
  readonly mtimeNsec: number;
  readonly ctimeSec: bigint;
  readonly ctimeNsec: number;
}
export interface NativeRealResult {
  readonly errno: number;
  readonly fd?: number;
  readonly count?: number;
  readonly position?: bigint;
  readonly stat?: NativeRealStat;
  readonly bytes?: Uint8Array;
  readonly entries?: readonly { readonly name: Uint8Array; readonly mode: number; readonly nextOffset: bigint }[];
  readonly eof?: boolean;
}
export interface NativeRealBinding {
  realRoot(path: Uint8Array): Promise<NativeRealResult>;
  realLookup(parent: number, name: Uint8Array): Promise<NativeRealResult>;
  realGetattr(fd: number): Promise<NativeRealResult>;
  realAccess(fd: number, mask: number): Promise<NativeRealResult>;
  realOpen(fd: number, access: number): Promise<NativeRealResult>;
  realSetIoFlags(fd: number, flags: number): Promise<NativeRealResult>;
  realAdvise(fd: number, offset: bigint, length: bigint): Promise<NativeRealResult>;
  realRead(fd: number, offset: bigint, size: number): Promise<NativeRealResult>;
  realReadlink(fd: number): Promise<NativeRealResult>;
  realGetpath(fd: number): Promise<NativeRealResult>;
  realCreate(parent: number, name: Uint8Array, mode: number, access: number): Promise<NativeRealResult>;
  realCreateAnonymous(parent: number, mode: number): Promise<NativeRealResult>;
  realMkdir(parent: number, name: Uint8Array, mode: number): Promise<NativeRealResult>;
  realUnlink(parent: number, name: Uint8Array, directory: number): Promise<NativeRealResult>;
  realRename(parent: number, name: Uint8Array, destination: number, newName: Uint8Array, noReplace: number): Promise<NativeRealResult>;
  realLink(fd: number, parent: number, name: Uint8Array): Promise<NativeRealResult>;
  realSymlink(parent: number, name: Uint8Array, target: Uint8Array): Promise<NativeRealResult>;
  realRetain(fd: number): Promise<NativeRealResult>;
  realWrite(fd: number, offset: bigint, bytes: Uint8Array): Promise<NativeRealResult>;
  realAppend(fd: number, bytes: Uint8Array): Promise<NativeRealResult>;
  realSetattr(fd: number, changes: {
    readonly mode?: number;
    readonly uid?: number;
    readonly gid?: number;
    readonly size?: bigint;
    readonly atimeNs?: bigint;
    readonly mtimeNs?: bigint;
  }): Promise<NativeRealResult>;
  realFsyncdir(fd: number, dataOnly: number): Promise<NativeRealResult>;
  realFsync(fd: number, dataOnly: number): Promise<NativeRealResult>;
  realClose(fd: number): Promise<NativeRealResult>;
  realOpendir(fd: number): Promise<NativeRealResult>;
  realReaddir(fd: number, offset: bigint, maximum: number): Promise<NativeRealResult>;
  realReleasedir(fd: number): Promise<NativeRealResult>;
}

export interface NativeKernelEvent {
  readonly op: string; readonly id: bigint; readonly ino: bigint; readonly fh?: bigint;
  readonly name?: Uint8Array; readonly offset: bigint; readonly count: bigint;
  readonly size: number; readonly flags: number; readonly mask: number; readonly code: number; readonly interrupted: boolean;
}
export interface NativeKernelSession {
  reply(id: bigint, result: object): { errno: number; entries: number };
  stop(): void;
}
export interface NativeKernelBinding {
  mount(fd: number, callback: (event: NativeKernelEvent) => void): NativeKernelSession;
  socketPair(): [number, number];
  receiveDescriptor(fd: number): number;
  sendDescriptor(socket: number, fd: number): void;
  closeDescriptor(fd: number): void;
  mountDescriptor(path: Uint8Array, nonce: Uint8Array): number;
}

export const kernelMountOwnerEntry: string;
export function unmountOwnedKernelMount(nonce: string, mountId?: string): Promise<void>;
