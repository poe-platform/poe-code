import { statFuseChildren, statFusePath, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { compileFindExpression, type Entry } from "./expression.js";
import { basename,FsError,type CommandDefinition,type CommandHandler,type FuseStat } from "safe-bash-contracts";
import { isSyncResolved } from "safe-bash-contracts/runtime-control";
import { writeEncodedBytes } from "safe-bash-io-engine/byte-encoding";
import { createDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { codeOf,define,diagnostic,output,pathOf } from "safe-bash-io-engine/internal";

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
  const readDirectory = createDirectoryReader(maxDirectoryEntries);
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
    const appendPrintLine = async (escaped: string): Promise<void> => {
      const maxNeed = escaped.length * 3 + 1;
      if (printPos + maxNeed > printBuf.length) {
        const fp = flushPrintBuffer();
        if (fp) await fp;
      }
      if (maxNeed > printBuf.length) {
        const p = output(context, `${escaped}\n`);
        if (!isSyncResolved(p)) await p;
        return;
      }
      printPos += writeUtf8(printBuf, printPos, escaped);
      printBuf[printPos++] = 10;
    };
    const visit = async (display: string, depth: number, ancestors: ReadonlySet<string>, root: string, relative: string, knownName?: string, known?: FuseStat, knownType?: FuseStat["type"]): Promise<void> => {
      if (status.quitRequested) return;
      context.signal.throwIfAborted();
      const path = pathOf(context, display);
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
        const entry: Entry = { path, display, name: knownName ?? (basename(display) || "/"), ...(stat ? { stat } : {}), type, symlink, depth, root, relative, prune: false };
        if (!depthFirst && depth >= minDepth) {
          const res = evaluate(entry);
          const ok = typeof res === "boolean" ? res : await res;
          if (ok && !explicitAction) await appendPrintLine(display);
          if (status.quitRequested) return;
        }
        if (type === "directory" && depth < maxDepth && (!entry.prune || depthFirst)) {
          const physical = await realpathFusePath(context.fs, path, { signal: context.signal });
          if (ancestors.has(physical)) throw new FsError("ELOOP", { path });
          let next: Set<string> | undefined;
          let parent = display;
          while (parent.endsWith("/")) parent = parent.slice(0, -1);
          const children = await readDirectory(context, path, true);
          const stats = needsStat
            ? await statFuseChildren(context.fs, path, children.map(child => child.name), { signal: context.signal })
            : [];
          for (const [index, child] of children.entries()) {
            if (status.quitRequested) return;
            next ??= new Set(ancestors).add(physical);
            const childDisplay = `${parent}/${child.name}`;
            const childRel = relative ? `${relative}/${child.name}` : child.name;
            await visit(childDisplay, depth + 1, next, root, childRel, child.name, stats[index], child.type);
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
