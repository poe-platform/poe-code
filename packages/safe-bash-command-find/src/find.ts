import { BytePath, type ResolvedFusePath } from "@poe-code/safe-fs";
import { yieldTurn } from "safe-bash-contracts/yield";
import { readFuseDirectory, statFuseChildren, statFusePath, resolveFusePath, readFuseTree, type FuseTreeNode as FindTree } from "@poe-code/safe-fs/runtime-core";
import { decodeFindName, findPath, joinFindPath } from "./find-path.js";
import { readFindRoots } from "./roots.js";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { compileFindExpression, type Entry } from "./expression.js";
import { basename,FsError,type CommandDefinition,type CommandHandler,type FuseStat } from "safe-bash-contracts";
import { builtInDirectContextExecutors, isSyncResolved } from "safe-bash-contracts/runtime-control";
import { decodeBytes, writeEncodedBytes } from "safe-bash-io-engine/byte-encoding";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { codeOf,define,diagnostic,output } from "safe-bash-io-engine/internal";

const encoder = new TextEncoder();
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
// The page-size seam keeps traversal boundary tests small; providers accept at most 1000 names.
export function createFindDefinitions(execute: CommandHandler, maxDirectoryEntries?: number, metadataPageSize = 1000): CommandDefinition[] {
  if (!Number.isSafeInteger(metadataPageSize) || metadataPageSize < 1 || metadataPageSize > 1000) {
    throw new RangeError("metadataPageSize must be an integer from 1 to 1000");
  }
  const readDirectory = createByteDirectoryReader(maxDirectoryEntries);
  const definition = define("find", executeFindSlow);
  const command: CommandDefinition = { ...definition, async execute(context) {
    if (!context.checkBudget && !context.memoryBudget) return definition.execute(context);
    // Owning budget failures must escape the command's filesystem diagnostics.
    const termination = new AbortController();
    let denied: { reason: unknown } | undefined;
    const stop = (reason: unknown): never => {
      denied = { reason };
      termination.abort(reason);
      throw reason;
    };
    try {
      return await definition.execute({ ...context,
        signal: AbortSignal.any([context.signal, termination.signal]),
        checkBudget() {
          try { context.checkBudget?.(); } catch (reason) { stop(reason); }
        },
        ...(context.memoryBudget ? { memoryBudget: { reserve(bytes: number) {
          try { return context.memoryBudget!.reserve(bytes); } catch (reason) { return stop(reason); }
        } } } : {}),
      });
    } catch (error) {
      if (denied) throw denied.reason;
      throw error;
    }
  } };
  builtInDirectContextExecutors.add(command.execute);
  return [command];
  async function executeFindSlow(context: Parameters<Parameters<typeof define>[1]>[0]) {
    await using expression = await compileFindExpression(context, execute, readDirectory);
    if (!expression) return { exitCode: 0 };
    const { debugMetadata, roots, files0From, follow, maxDepth, minDepth, depthFirst, oneFileSystem, ignoreReaddirRace, explicitAction, needsStat, canScan, evaluate, flushes, status } = expression;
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
    const ancestors = new Set<string>();
    let rootDevice: FuseStat["dev"];
    let rootIdentityDomain: FuseStat["identityDomain"];
    const visit = async (display: string | Uint8Array, depth: number, root: string | Uint8Array, relative: string | Uint8Array, knownName?: string | Uint8Array, known?: FuseStat, knownType?: FuseStat["type"], parent?: ResolvedFusePath, tree?: FindTree): Promise<void> => {
      if (status.quitRequested) return;
      context.signal.throwIfAborted();
      context.checkBudget?.();
      const path = findPath(context, display);
      const childPath = parent && knownType !== "file"
        ? new BytePath(typeof knownName === "string" ? encoder.encode(knownName) : knownName!) : undefined;
      try {
        let retained: ResolvedFusePath | undefined;
        let ancestor: string | undefined;
        let releaseAncestor: (() => void) | undefined;
        let failed = false;
        try {
          let stat: FuseStat | undefined;
          try {
            if (!tree && (!needsStat || canScan) && follow === "-P" && depth < maxDepth && (knownType === undefined || knownType === "directory")) {
              const bytes = typeof path === "string" ? encoder.encode(path) : path.bytes();
              if (parent) {
                const limits = context.fs.pathLimits;
                let components = 0;
                for (let index = 0; index < bytes.length; index++) if (bytes[index] !== 47 && (index === 0 || bytes[index - 1] === 47)) components++;
                if (bytes.length > (limits?.maxPathBytes ?? Infinity) || components > (limits?.maxPathComponents ?? Infinity)) throw new FsError("ENAMETOOLONG", { syscall: "resolve", ...(typeof path === "string" ? { path } : {}) });
                if (debugMetadata) await debugMetadata("lstat (resolve)", display);
                retained = await resolveFusePath(context.fs, childPath!, { root: parent.ino, followFinal: false, signal: context.signal });
              } else {
                if (debugMetadata) await debugMetadata("lstat (resolve)", display);
                retained = await resolveFusePath(context.fs, path, { followFinal: false, signal: context.signal });
                const canonical = retained.canonicalPath.bytes();
                // A symlink in the starting path needs the full resolver's follow
                // confirmation on every descendant, rather than a borrowed root.
                if (canonical.length !== bytes.length || canonical.some((byte, index) => byte !== bytes[index])) {
                  const discarded = retained;
                  retained = undefined;
                  await discarded.forget();
                }
              }
            }
            // Scans can supply metadata; unscanned entries keep ordinary stat checks.
            stat = known ?? retained?.attr;
            if (!stat && !tree && !(knownType === "file" && !needsStat)) {
              if (debugMetadata) await debugMetadata("lstat", display);
              stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
            }
          } catch (error) {
            context.signal.throwIfAborted();
            if (ignoreReaddirRace && codeOf(error) === "ENOENT") return;
            throw error;
          }
          const symlink = (stat?.type ?? knownType) === "symlink";
          if ((follow === "-L" || follow === "-H" && depth === 0) && symlink) {
            try {
              if (debugMetadata) await debugMetadata("stat", display);
              stat = await statFusePath(context.fs, path, { signal: context.signal }); }
            catch (error) {
              context.signal.throwIfAborted();
              const code = codeOf(error);
              if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "EACCES" && code !== "EPERM") throw error;
            }
          }
          const type = stat?.type ?? knownType!;
          let crossesDevice = false;
          if (oneFileSystem && type === "directory") {
            if (stat?.dev === undefined || stat.identityDomain === undefined) {
              throw new FsError("ENOTSUP", { ...(typeof path === "string" ? { path } : {}), message: "device identity unavailable" });
            }
            if (depth === 0) {
              rootDevice = stat.dev;
              rootIdentityDomain = stat.identityDomain;
            }
            crossesDevice = stat.dev !== rootDevice || stat.identityDomain !== rootIdentityDomain;
          }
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
          if (type === "directory" && !crossesDevice && depth < maxDepth && (!entry.prune || depthFirst)) {
            if (debugMetadata && !tree && !retained) await debugMetadata("stat (resolve)", display);
            const resolved = tree ? undefined : retained ?? await resolveFusePath(context.fs, path, { signal: context.signal });
            let physical: string;
            try {
              const canonical = tree || retained && parent ? path : resolved!.canonicalPath;
              const bytes = typeof canonical === "string" ? encoder.encode(canonical) : canonical.bytes();
              context.checkBudget?.();
              // A set slot plus the retained hex key (two UTF-16 characters per byte).
              releaseAncestor = context.memoryBudget?.reserve(64 + bytes.length * 4);
              physical = decodeBytes(bytes, "hex");
            }
            finally { if (resolved && !retained) await resolved.forget(); }
            if (ancestors.has(physical)) throw new FsError("ELOOP");
            ancestors.add(physical);
            ancestor = physical;
            if (debugMetadata && !tree && canScan && retained && needsStat) await debugMetadata("stat (tree scan)", display);
            const scanned = tree ?? (canScan && retained ? await readFuseTree(context.fs, retained.ino, path, maxDepth - depth, { signal: context.signal, stat: needsStat, ...(maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries }) }) : undefined);
            using listing = scanned || retained && parent ? undefined : await readDirectory(context, path, true);
            const children = scanned?.children ?? (retained && parent
              ? await readFuseDirectory(context.fs, childPath!, { root: parent.ino, signal: context.signal, ...(maxDirectoryEntries === undefined ? {} : { maxEntries: maxDirectoryEntries }) })
              : listing!);
            if (!scanned && retained && parent) {
              await yieldTurn(context.signal);
              children.sort((left, right) => {
                for (let index = 0; index < Math.min(left.name.length, right.name.length); index++) {
                  const difference = left.name[index]! - right.name[index]!;
                  if (difference) return difference;
                }
                return left.name.length - right.name.length;
              });
            }
            const metadataVersion = status.metadataVersion;
            for (let start = 0; start < children.length; start += metadataPageSize) {
              if (status.quitRequested) return;
              context.signal.throwIfAborted();
              context.checkBudget?.();
              const end = Math.min(start + metadataPageSize, children.length);
              const batchStats = !scanned && needsStat && typeof path === "string"
                && metadataVersion === status.metadataVersion && !!context.fs.statChildren;
              // Array capacity, decoded names, encoded request names and overlapping
              // provider/copied stat records. Admit before any page allocation.
              let bytes = 128 + (end - start) * (batchStats ? 1024 : 96);
              for (let index = start; index < end; index++) bytes += children[index]!.name.length * 4;
              const release = context.memoryBudget?.reserve(bytes);
              let names: (string | Uint8Array)[] | undefined;
              let stats: (FuseStat | undefined)[] | undefined;
              try {
                names = [];
                for (let index = start; index < end; index++) names.push(decodeFindName(children[index]!.name));
                if (batchStats && typeof path === "string" && names.every(name => typeof name === "string")) {
                  if (debugMetadata) await debugMetadata(`lstat (children: ${names.length})`, display);
                  stats = await statFuseChildren(context.fs, path, names, { signal: context.signal });
                }
                for (let index = start; index < end; index++) {
                  if (status.quitRequested) return;
                  const child = children[index]!;
                  const name = names[index - start]!;
                  const childDisplay = joinFindPath(display, name);
                  const childRel = relative.length ? joinFindPath(relative, name) : name;
                  const childTree = scanned ? child as FindTree : undefined;
                  // An executed action can replace or remove any unvisited sibling.
                  const current = metadataVersion === status.metadataVersion;
                  await visit(childDisplay, depth + 1, root, childRel, name, !current || childTree?.fallback ? undefined : childTree?.attr ?? stats?.[index - start], current ? child.type : undefined, retained, childTree?.fallback ? undefined : childTree);
                }
              } finally {
                if (names) names.length = 0;
                if (stats) stats.length = 0;
                release?.();
              }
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
          failed = true;
          throw error;
        } finally {
          if (ancestor !== undefined) ancestors.delete(ancestor);
          releaseAncestor?.();
          if (retained) await retained.forget().catch(error => { if (!failed) throw error; });
        }
      } catch (error) {
        if (codeOf(error) === "EPIPE") throw error;
        const fp = flushPrintBuffer();
        if (fp) await fp;
        await diagnostic(context, error, parent && typeof path === "string" ? path : undefined);
        status.exitCode = 1;
      }
    };
    try {
      for await (const root of files0From === undefined ? roots : readFindRoots(context, files0From)) {
        if (files0From !== undefined && !root.length) {
          await diagnostic(context, new PublicDiagnostic("-files0-from: invalid zero-length file name"));
          status.exitCode = 1;
          continue;
        }
        await visit(root, 0, root, "");
        // Break before requesting another record or chunk from the input reader.
        if (status.quitRequested) break;
      }
      const fp = flushPrintBuffer();
      if (fp) await fp;
      for (const flush of flushes) await flush();
      return { exitCode: status.exitCode };
    } finally {
      if (useSharedPrintBuf) sharedFindPrintBufInUse = false;
    }
  }
}
