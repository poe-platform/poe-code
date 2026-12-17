import { statFusePath, readlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { dirname, joinPath, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { codeOf } from "../internal.js";

export async function canonicalizeReadlinkMissing(context: CommandContext, path: string): Promise<string> {
  const pending: (string | { readonly link: string })[] = path.split("/").reverse();
  const expanding = new Set<string>();
  let resolved = "/";
  let steps = 0;
  while (pending.length > 0) {
    context.signal.throwIfAborted();
    if (++steps % 32 === 0) await yieldTurn(context.signal);
    const component = pending.pop()!;
    if (typeof component !== "string") { expanding.delete(component.link); continue; }
    if (component === "" || component === ".") continue;
    if (component === "..") { resolved = dirname(resolved); continue; }
    const candidate = joinPath(resolved, component);
    let link: string | undefined;
    try {
      const stat = await statFusePath(context.fs, candidate, { signal: context.signal, followFinal: false });
      if (stat.type === "symlink" && !expanding.has(candidate)) {
        link = await readlinkFusePath(context.fs, candidate, { signal: context.signal });
      }
    } catch (error) {
      context.signal.throwIfAborted();
      // CAN_MISSING keeps unresolvable components, without swallowing resource or capability failures.
      if (!["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM", "EIO", "ENAMETOOLONG", "EINVAL"].some(code => code === codeOf(error))) throw error;
    }
    if (link === undefined) { resolved = candidate; continue; }
    expanding.add(candidate);
    pending.push({ link: candidate });
    const components = link.split("/");
    for (let index = components.length - 1; index >= 0; index--) pending.push(components[index]!);
    if (link.startsWith("/")) resolved = "/";
  }
  return resolved;
}
