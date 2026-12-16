import { statFuseChildren, statFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { decodeFindName, findPath, joinFindPath } from "./find-path.js";
import { compileFindExpression, type Entry } from "./expression.js";
import { basename,FsError,type CommandDefinition,type CommandHandler,type FuseStat } from "safe-bash-contracts";
import { isSyncResolved } from "safe-bash-contracts/runtime-control";
import { decodeBytes, writeEncodedBytes } from "safe-bash-io-engine/byte-encoding";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { codeOf,define,diagnostic,output } from "safe-bash-io-engine/internal";

const sharedFindPrintBuf = new Uint8Array(8192);
function writeUtf8(buf: Uint8Array, pos: number, s: string): number {
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x80) return writeEncodedBytes(buf, s, pos, "utf8");
    buf[pos + i] = c;
  }
  return len;
}
let sharedFindPrintBufInUse = false;
export function createFindDefinitions(execute: CommandHandler, maxDirectoryEntries?: number): CommandDefinition[] {
  const readDirectory = createByteDirectoryReader(maxDirectoryEntries);
  return [define("find", executeFindSlow)];
  async function executeFindSlow(context: Parameters<Parameters<typeof define>[1]>[0]) {
    const { roots, follow, maxDepth, minDepth, depthFirst, explicitAction, needsStat, evaluate, flushes, status } =
      await compileFindExpression(context, execute, readDirectory);
    const useSharedPrintBuf = !sharedFindPrintBufInUse;
    if (useSharedPrintBuf) sharedFindPrintBufInUse = true;
    const printBuf = useSharedPrintBuf ? sharedFindPrintBuf : new Uint8Array(8192);
    let printPos = 0;
    const flushPrintBuffer = (): Promise<void> | undefined => {
      if (printPos === 0) return undefined;
      const chunk = Uint8Array.prototype.slice.call(printBuf, 0, printPos);
      printPos = 0;
      const p = output(context, chunk);
      return isSyncResolved(p) ? undefined : p;
    };
    const appendPrintLine = async (escaped: string | Uint8Array): Promise<void> => {
      const maxNeed = escaped.length * (typeof escaped === "string" ? 3 : 1) + 1;
      if (printPos + maxNeed > printBuf.length) {
        const fp = flushPrintBuffer();
        if (fp) await fp;
      }
      if (maxNeed > printBuf.length) {
        const p = output(context, escaped);
        if (!isSyncResolved(p)) await p;
        await output(context, "\n");
        return;
      }
      if (typeof escaped === "string") printPos += writeUtf8(printBuf, printPos, escaped);
      else { printBuf.set(escaped, printPos); printPos += escaped.length; }
      printBuf[printPos++] = 10;
    };
    const visit = async (display: string | Uint8Array, depth: number, ancestors: ReadonlySet<string>, root: string | Uint8Array, relative: string | Uint8Array, knownName?: string | Uint8Array, known?: FuseStat, knownType?: FuseStat["type"]): Promise<void> => {
      if (status.quitRequested) return;
      context.signal.throwIfAborted();
      const path = findPath(context, display);
      try {
        // Only regular-file leaves can use the admitted directory observation.
        // Roots, directories, links and metadata-dependent expressions retain real stats.
        let stat = known ?? (knownType === "file" && !needsStat ? undefined
          : await statFusePath(context.fs, path, { signal: context.signal, followFinal: false }));
        const symlink = stat?.type === "symlink";
        if ((follow === "-L" || follow === "-H" && depth === 0) && symlink) {
          try { stat = await statFusePath(context.fs, path, { signal: context.signal }); }
          catch (error) { if (codeOf(error) !== "ENOENT") throw error; }
        }
        const type = stat?.type ?? knownType!;
        let name = knownName;
        if (name === undefined) {
          if (typeof display === "string") name = basename(display) || "/";
          else {
            let end = display.length;
            while (end > 1 && display[end - 1] === 47) end--;
            name = decodeFindName(display.slice(display.lastIndexOf(47, end - 1) + 1, end));
          }
        }
        const entry: Entry = { path, display, name, ...(stat ? { stat } : {}), type, symlink, depth, root, relative, prune: false };
        if (!depthFirst && depth >= minDepth) {
          const res = evaluate(entry);
          const ok = typeof res === "boolean" ? res : await res;
          if (ok && !explicitAction) await appendPrintLine(display);
          if (status.quitRequested) return;
        }
        if (type === "directory" && depth < maxDepth && (!entry.prune || depthFirst)) {
          const resolved = await resolveFusePath(context.fs, path, { signal: context.signal });
          let physical: string;
          try { physical = decodeBytes(resolved.canonicalPath.bytes(), "hex"); }
          finally { await resolved.forget(); }
          if (ancestors.has(physical)) throw new FsError("ELOOP");
          let next: Set<string> | undefined;
          const children = await readDirectory(context, path, true);
          const names = children.map(child => decodeFindName(child.name));
          const stats = needsStat && typeof path === "string" && names.every(name => typeof name === "string")
            ? await statFuseChildren(context.fs, path, names, { signal: context.signal })
            : [];
          for (const [index, child] of children.entries()) {
            if (status.quitRequested) return;
            next ??= new Set(ancestors).add(physical);
            const name = names[index]!;
            const childDisplay = joinFindPath(display, name);
            const childRel = relative.length ? joinFindPath(relative, name) : name;
            await visit(childDisplay, depth + 1, next, root, childRel, name, stats[index], child.type);
          }
        }
        if (status.quitRequested) return;
        if (depthFirst && depth >= minDepth) {
          const res = evaluate(entry);
          const ok = typeof res === "boolean" ? res : await res;
          if (ok && !explicitAction) await appendPrintLine(display);
        }
        if (depth === 0 && printPos > 0) {
          const fp = flushPrintBuffer();
          if (fp) await fp;
        }
      } catch (error) {
        const fp = flushPrintBuffer();
        if (fp) await fp;
        await diagnostic(context, error);
        status.exitCode = 1;
      }
    };
    try {
      for (const root of roots) { if (status.quitRequested) break; await visit(root, 0, new Set(), root, ""); }
      const fp = flushPrintBuffer();
      if (fp) await fp;
      for (const flush of flushes) await flush();
      return { exitCode: status.exitCode };
    } finally {
      if (useSharedPrintBuf) sharedFindPrintBufInUse = false;
    }
  }
}
