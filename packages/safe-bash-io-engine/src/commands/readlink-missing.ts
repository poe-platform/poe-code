import { BytePath } from "@poe-code/safe-fs/contracts";
import type { CommandContext } from "safe-bash-contracts";
import { canonicalizePath } from "./canonicalize-existing-parent.js";

export async function canonicalizeReadlinkMissing(context: CommandContext, path: string): Promise<string> {
  const result = await canonicalizePath(context, new BytePath(new TextEncoder().encode(path)), "m");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result);
}
