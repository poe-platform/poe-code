import { BytePath, type FusePath } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { pathOf as stringPathOf } from "safe-bash-contracts/path";
import { concatenate } from "safe-bash-io-engine/internal";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function pathOf(context: Pick<CommandContext, "cwd">, bytes: Uint8Array): FusePath {
  let text: string;
  try { text = decoder.decode(bytes); }
  catch {
    stringPathOf(context, "/");
    return new BytePath(bytes[0] === 47 ? bytes : concatenate([new TextEncoder().encode(context.cwd.endsWith("/") ? context.cwd : `${context.cwd}/`), bytes]));
  }
  return stringPathOf(context, text);
}

export function basename(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end && bytes[end - 1] === 47) end--;
  return bytes.slice(bytes.lastIndexOf(47, end - 1) + 1, end);
}

export function dirname(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  while (end && bytes[end - 1] === 47) end--;
  const slash = end ? bytes.lastIndexOf(47, end - 1) : -1;
  if (slash < 0) return Uint8Array.of(bytes[0] === 47 ? 47 : 46);
  end = slash;
  while (end > 1 && bytes[end - 1] === 47) end--;
  return bytes.slice(0, end || 1);
}
