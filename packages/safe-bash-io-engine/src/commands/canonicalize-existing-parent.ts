import { resolveFusePath, realpathFusePath, type FusePath } from "@poe-code/safe-fs/runtime-core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { codeOf } from "../internal.js";

export async function readlinkBytes(context: CommandContext, path: FusePath): Promise<Uint8Array> {
  const entry = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: false });
  try {
    context.signal.throwIfAborted();
    return await context.fs.readlink(entry.ino, { signal: context.signal });
  } finally { await entry.forget(); }
}

function splitPath(path: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let start = 0;
  for (let end = 0; end <= path.length; end++) {
    if (end !== path.length && path[end] !== 47) continue;
    parts.push(path.subarray(start, end));
    start = end + 1;
  }
  return parts;
}

function absolutePath(parts: readonly Uint8Array[]): BytePath {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length + 1, 0) || 1);
  bytes[0] = 47;
  let offset = 0;
  for (const part of parts) { bytes[offset++] = 47; bytes.set(part, offset); offset += part.length; }
  return new BytePath(bytes);
}

/** GNU canonicalization follows byte names and permits long acyclic link chains. */
export async function canonicalizePath(context: CommandContext, path: BytePath, mode: "f" | "e" | "m"): Promise<Uint8Array> {
  if (mode !== "m") {
    try {
      const entry = await resolveFusePath(context.fs, path, { signal: context.signal });
      try { return entry.canonicalPath.bytes(); }
      finally { await entry.forget(); }
    } catch (error) {
      context.signal.throwIfAborted();
      if (codeOf(error) !== "ELOOP" && (mode === "e" || codeOf(error) !== "ENOENT")) throw error;
    }
  }
  const pending: (Uint8Array | { readonly link: string })[] = splitPath(path.bytes()).reverse();
  const expanding = new Set<string>();
  const resolved: Uint8Array[] = [];
  let remaining = pending.length;
  let steps = 0;
  while (pending.length > 0) {
    context.signal.throwIfAborted();
    if (++steps % 32 === 0) await yieldTurn(context.signal);
    const component = pending.pop()!;
    if (!(component instanceof Uint8Array)) { expanding.delete(component.link); continue; }
    remaining--;
    if (!component.length || component.length === 1 && component[0] === 46) continue;
    if (component.length === 2 && component[0] === 46 && component[1] === 46) { resolved.pop(); continue; }
    const candidate = absolutePath([...resolved, component]);
    const key = candidate.bytes().toString();
    let target: Uint8Array | undefined;
    try {
      const entry = await resolveFusePath(context.fs, candidate, { signal: context.signal, followFinal: false });
      try {
        if (entry.attr.type === "symlink") {
          if (expanding.has(key)) {
            if (mode !== "m") throw new FsError("ELOOP");
          } else {
            context.signal.throwIfAborted();
            const bytes = await context.fs.readlink(entry.ino, { signal: context.signal });
            // Link targets obey the same byte-path contract as operands.
            target = new BytePath(bytes).bytes();
          }
        } else if (mode !== "m" && remaining > 0 && entry.attr.type !== "directory") {
          throw new FsError("ENOTDIR");
        }
      } finally { await entry.forget(); }
    } catch (error) {
      context.signal.throwIfAborted();
      const code = codeOf(error);
      if (mode === "m") {
        // CAN_MISSING keeps unresolvable components, but preserves capability/resource failures.
        if (!["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM", "EIO", "ENAMETOOLONG", "EINVAL"].some(value => value === code)) throw error;
      } else if (!(mode === "f" && code === "ENOENT" && !pending.some(part => part instanceof Uint8Array && part.length))) {
        throw error;
      }
    }
    if (target === undefined) { resolved.push(component); continue; }
    expanding.add(key);
    pending.push({ link: key });
    const components = splitPath(target);
    remaining += components.length;
    for (let index = components.length - 1; index >= 0; index--) pending.push(components[index]!);
    if (target[0] === 47) resolved.length = 0;
  }
  return absolutePath(resolved).bytes();
}

export async function canonicalizeExistingParent(context: CommandContext, path: string, requireFinal = false): Promise<string> {
  try { return await realpathFusePath(context.fs, path, { signal: context.signal }); }
  catch (error) {
    context.signal.throwIfAborted();
    if (codeOf(error) !== "ELOOP" && (requireFinal || codeOf(error) !== "ENOENT")) throw error;
  }
  const result = await canonicalizePath(context, new BytePath(new TextEncoder().encode(path)), requireFinal ? "e" : "f");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result);
}
