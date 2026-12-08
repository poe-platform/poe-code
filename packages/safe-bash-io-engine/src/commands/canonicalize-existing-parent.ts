import { statFusePath, readlinkFusePath, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { dirname, FsError, joinPath, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { codeOf } from "safe-bash-io-engine/internal";

export async function canonicalizeExistingParent(context: CommandContext, path: string, requireFinal = false): Promise<string> {
  try { return await realpathFusePath(context.fs, path, { signal: context.signal }); }
  catch (error) {
    context.signal.throwIfAborted();
    if (codeOf(error) !== "ELOOP" && (requireFinal || codeOf(error) !== "ENOENT")) throw error;
  }
  // Walk components ourselves: filesystem realpath limits link traversals, while
  // GNU canonicalization permits arbitrarily long chains that are not cycles.
  const pending: (string | { readonly link: string })[] = path.split("/").reverse();
  const expanding = new Set<string>();
  let remaining = pending.length;
  let resolved = "/";
  let steps = 0;
  while (pending.length > 0) {
    context.signal.throwIfAborted();
    if (++steps % 32 === 0) await yieldTurn(context.signal);
    const component = pending.pop()!;
    if (typeof component !== "string") { expanding.delete(component.link); continue; }
    remaining--;
    if (component === "" || component === ".") continue;
    if (component === "..") { resolved = dirname(resolved); continue; }
    const candidate = joinPath(resolved, component);
    let stat;
    try { stat = await statFusePath(context.fs, candidate, { signal: context.signal, followFinal: false }); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!requireFinal && codeOf(error) === "ENOENT" && !pending.some(part => typeof part === "string" && part !== "")) return candidate;
      throw error;
    }
    if (stat.type !== "symlink") {
      if (remaining > 0 && stat.type !== "directory") throw new FsError("ENOTDIR", { path: candidate });
      resolved = candidate;
      continue;
    }
    if (expanding.has(candidate)) throw new FsError("ELOOP", { path: candidate });
    context.signal.throwIfAborted();
    const target = await readlinkFusePath(context.fs, candidate, { signal: context.signal });
    expanding.add(candidate);
    pending.push({ link: candidate });
    const components = target.split("/");
    remaining += components.length;
    for (let index = components.length - 1; index >= 0; index--) pending.push(components[index]!);
    if (target.startsWith("/")) resolved = "/";
  }
  return resolved;
}
