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
  realOpen(fd: number): Promise<NativeRealResult>;
  realRead(fd: number, offset: bigint, size: number): Promise<NativeRealResult>;
  realReadlink(fd: number): Promise<NativeRealResult>;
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
