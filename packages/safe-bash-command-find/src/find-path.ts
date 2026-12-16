import { BytePath, type FusePath } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { concatenate, pathOf } from "safe-bash-io-engine/internal";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Keep native names as bytes whenever decoding would lose their identity. */
export function decodeFindName(name: Uint8Array): string | Uint8Array {
  try { return decoder.decode(name); }
  catch { return name; }
}

export function joinFindPath(parent: string | Uint8Array, name: string | Uint8Array): string | Uint8Array {
  let end = parent.length;
  while (end && (parent[end - 1] === "/" || parent[end - 1] === 47)) end--;
  parent = parent.slice(0, end);
  if (typeof parent === "string" && typeof name === "string") return `${parent}/${name}`;
  return concatenate([typeof parent === "string" ? encoder.encode(parent) : parent, Uint8Array.of(47), typeof name === "string" ? encoder.encode(name) : name]);
}

export function findPath(context: Pick<CommandContext, "cwd">, display: string | Uint8Array): FusePath {
  if (typeof display === "string") return pathOf(context, display);
  // Validate the string cwd even for an absolute byte operand, as pathOf does.
  pathOf(context, "/");
  return new BytePath(display[0] === 47 ? display : joinFindPath(context.cwd, display) as Uint8Array);
}
