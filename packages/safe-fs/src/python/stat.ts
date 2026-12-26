import { FsError } from "../contracts/errors.js";
import type { FuseEntry, FuseInode } from "../contracts/fuse.js";

export interface PythonWireStat {
  readonly type: FuseEntry["attr"]["type"];
  readonly size: number;
  readonly allocatedBytes?: number;
  readonly nlink?: number;
  readonly mode?: number;
  readonly uid?: number;
  readonly gid?: number;
  readonly atimeMs?: number;
  readonly mtimeMs?: number;
  readonly ctimeMs?: number;
  /** Decimal nanoseconds survive JSON replies without floating-point rounding. */
  readonly atimeNs?: string;
  readonly mtimeNs?: string;
  readonly ctimeNs?: string;
  readonly dev: number;
  readonly ino: number;
  readonly rdev?: number;
}

/** Guest ABI numbers are invocation-local; retained FUSE tokens never cross RPC. */
export class PythonStatTranslator {
  readonly #inodes = new Map<FuseInode, number>();
  readonly #domains = new Map<object, Map<bigint, { dev: number; inodes: Map<bigint, number> }>>();
  #next = 0;
  #nextDevice = 1;
  readonly #limit: number;
  constructor(maxInodes = Infinity) {
    if (maxInodes !== Infinity && (!Number.isSafeInteger(maxInodes) || maxInodes < 1)) throw new FsError("EINVAL");
    this.#limit = maxInodes;
  }
  translate({ ino: inode, attr }: Pick<FuseEntry, "attr"> & { readonly ino?: FuseInode }): PythonWireStat {
    let identities: Map<FuseInode,number> | Map<bigint,number> = this.#inodes;
    let key: FuseInode | bigint | undefined = inode;
    let device = 1;
    if(attr.identityDomain && attr.ino !== undefined){
      let devices=this.#domains.get(attr.identityDomain);
      if(!devices){devices=new Map();this.#domains.set(attr.identityDomain,devices);}
      const dev=attr.dev??0n;
      let numbers=devices.get(dev);
      if(!numbers){
        if(this.#nextDevice>=0x7fffffff)throw new FsError("EFBIG",{syscall:"stat"});
        numbers={dev:++this.#nextDevice,inodes:new Map()};devices.set(dev,numbers);
      }
      device=numbers.dev;identities=numbers.inodes;key=attr.ino;
    }
    if(key===undefined)throw new FsError("EIO",{syscall:"stat",message:"canonical inode identity unavailable"});
    const map=identities as Map<FuseInode|bigint,number>;
    let ino=map.get(key);
    if(ino===undefined){
      ino=this.#next+1;
      if(ino>this.#limit||!Number.isSafeInteger(ino))throw new FsError("EFBIG",{syscall:"stat"});
      this.#next=ino;map.set(key,ino);
    }
    const exact = (value: bigint): number => {
      if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) throw new FsError("EFBIG", { syscall: "stat" });
      return Number(value);
    };
    let rdev: number | undefined;
    if (attr.rdevMajor !== undefined && attr.rdevMinor !== undefined) {
      const major = attr.rdevMajor, minor = attr.rdevMinor;
      // Pinned wasm32 musl dev_t retains 12 major bits and 20 minor bits.
      if (major < 0n || major > 0xfffn || minor < 0n || minor > 0xfffffn) throw new FsError("EFBIG", { syscall: "stat" });
      rdev = Number((major << 8n) | (minor & 0xffn) | ((minor & 0xfff00n) << 12n));
    }
    return {
      type: attr.type, size: exact(attr.size), dev: device, ino,
      ...(rdev === undefined ? {} : { rdev }),
      ...(attr.mode === undefined ? {} : { mode: attr.mode }),
      ...(attr.uid === undefined ? {} : { uid: attr.uid }),
      ...(attr.gid === undefined ? {} : { gid: attr.gid }),
      ...(attr.allocatedBytes === undefined ? {} : { allocatedBytes: exact(attr.allocatedBytes) }),
      ...(attr.nlink === undefined ? {} : { nlink: exact(attr.nlink) }),
      ...(attr.atimeNs === undefined ? {} : { atimeNs: attr.atimeNs.toString(), atimeMs: exact(attr.atimeNs / 1000000n) + Number(attr.atimeNs % 1000000n) / 1e6 }),
      ...(attr.mtimeNs === undefined ? {} : { mtimeNs: attr.mtimeNs.toString(), mtimeMs: exact(attr.mtimeNs / 1000000n) + Number(attr.mtimeNs % 1000000n) / 1e6 }),
      ...(attr.ctimeNs === undefined ? {} : { ctimeNs: attr.ctimeNs.toString(), ctimeMs: exact(attr.ctimeNs / 1000000n) + Number(attr.ctimeNs % 1000000n) / 1e6 }),
    };
  }
}
