import type { CommandInput } from "./command.js";
import type { FuseStat } from "./filesystem.js";
import type { FuseFileInfo, FuseReadiness, FuseRevision } from "@poe-code/safe-fs/runtime-core";

export type DescriptorRight = "read" | "write" | "seek" | "stat";

/** Borrow one admitted open description. Closing a lease drains its work without
 * closing the shell descriptor. Duplicates retain one identity and cursor. */
export interface DescriptorLease {
  readonly identity: object;
  readonly position?: number;
  readonly consumerClosed?: AbortSignal;
  read?: CommandInput["read"];
  write?(bytes: Uint8Array, signal: AbortSignal): Promise<number>;
  seek?: NonNullable<CommandInput["seek"]>;
  /** Validate an expected revision through the owner of this retained description. */
  stat?(signal: AbortSignal, expected?: FuseRevision): Promise<FuseStat>;
  fileInfo?(signal: AbortSignal): Promise<FuseFileInfo | undefined>;
  seekEnd?(signal: AbortSignal): Promise<bigint>;
  probeRead?(signal: AbortSignal): Promise<FuseReadiness>;
  close(): Promise<void>;
}

export interface AdmittedHandles {
  acquire(fd: number, rights: readonly DescriptorRight[], signal: AbortSignal): Promise<DescriptorLease>;
}
