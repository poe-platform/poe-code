import { FsError } from "../contracts/errors.js";
import type { FsOptions } from "../contracts/filesystem.js";
import type { ScopedTransportBudgetFrame } from "./transport-budget.js";
import { chargeTransportOptions } from "./transport-budget.js";

export type PlatformErrno = number | undefined;

export const platform = Object.freeze({
  nativeFileSystem: Object.freeze({ open: false, permissions: false, timestamps: false, conditionalChmod: false, trustedOwnedStaging: false, atomicRename: false }),
  maxCollectionBytes: Infinity,
  errno(_code: string): PlatformErrno {
    return undefined;
  },
  randomUUID(): string {
    const crypto = globalThis.crypto;
    if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
    if (typeof crypto?.getRandomValues !== "function") {
      throw new FsError("ENOTSUP", { message: "secure crypto is required for overlay staging" });
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
});

// Browser operations carry request budgets in their options, including streams.
export function getScopedTransportBudget(): readonly ScopedTransportBudgetFrame[] | undefined {
  return undefined;
}

export function withScopedTransportBudget<Result>(
  frames: readonly ScopedTransportBudgetFrame[] | undefined,
  action: () => Result,
): Result {
  if (frames !== undefined) throw new FsError("ENOTSUP", { message: "S3 transport budget contexts require Node" });
  return action();
}

export function runScopedTransportBudget<Result>(
  _admit: (options?: FsOptions) => void,
  action: () => Result,
  _credit = 1,
): Result {
  return action();
}

export function chargeScopedTransportCall(options?: FsOptions): void {
  options?.signal?.throwIfAborted();
  chargeTransportOptions(options);
}
