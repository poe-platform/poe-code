import type { FusePath } from "@poe-code/safe-fs";
import { decodeFindName } from "./find-path.js";
import { statFusePath, accessFusePath, resolveFuseParent } from "@poe-code/safe-fs/runtime-core";
import { basename, FsError, getCommandArguments, type CommandContext, type CommandHandler } from "safe-bash-contracts";
import { shellValueBytes } from "safe-bash-contracts/value";
import { decodeBytes } from "safe-bash-io-engine/byte-encoding";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import type { ByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { modeChange } from "safe-bash-io-engine/commands/mode-change";
import { touchTimes } from "safe-bash-io-engine/commands/touch-times";
import { codeOf, diagnostic, integer, output, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { compilePattern } from "safe-bash-io-engine/shell/pattern";
import { compileFindFormat, FindFormatBudget, type FindFormatEntry } from "./find-format.js";
import type { FuseStat } from "safe-bash-contracts";
import { createFindInvocation } from "./invocation.js";
export interface Entry extends FindFormatEntry { path: FusePath; name: string | Uint8Array; type: FuseStat["type"]; symlink: boolean; prune: boolean }
type Expression = (entry: Entry) => boolean | Promise<boolean>;
const timeFields: Readonly<Record<string, "atimeNs" | "ctimeNs" | "mtimeNs" | "birthtimeNs">> = {
  a: "atimeNs", c: "ctimeNs", m: "mtimeNs", B: "birthtimeNs",
};

/** Compile actions before traversal, preserving their left-to-right lazy evaluation. */
export async function compileFindExpression(context: CommandContext, execute: CommandHandler, readDirectory: ByteDirectoryReader) {
    const startedAt = Date.now();
    const rawArgumentValues = context.argumentValues ? getCommandArguments(context) : undefined;
    const args = rawArgumentValues ? [...rawArgumentValues.args] : [...context.args];
    const values = rawArgumentValues ? [...rawArgumentValues.values] : [...context.args];
    let follow = "-P";
    let debugTree = false;
    while (["-P", "-L", "-H", "-D"].includes(args[0] ?? "")) {
      const option = args.shift()!;
      values.shift();
      if (option !== "-D") { follow = option; continue; }
      const debug = args.shift();
      values.shift();
      if (debug === undefined) throw new UsageError("-D requires a debug option");
      if (debug !== "tree") throw new UsageError(`unsupported debug option '${debug}' (supported: tree)`);
      debugTree = true;
    }
    if (args[0] === "--") { args.shift(); values.shift(); }
    const roots: (string | Uint8Array)[] = [];
    while (args.length && !args[0]!.startsWith("-") && !["!", "("].includes(args[0]!)) { args.shift(); const root = values.shift()!; roots.push(typeof root === "string" ? root : decodeFindName(shellValueBytes(root))); }
    if (!roots.length) roots.push(".");
    let maxDepth = Infinity;
    let minDepth = 0;
    let depthFirst = false;
    let explicitDepth = false;
    let offset = 0;
    let explicitAction = false;
    // Traversal supplies real metadata whenever any predicate or action needs it.
    let needsStat = false;
    const status = { quitRequested: false, exitCode: 0, metadataVersion: 0 };
    let execs = false;
    let deletes = false;
    let prunes = false;
    const references = new Map<string, { stat?: FuseStat; needsBirthTime: boolean }>();
    const flushes: (() => Promise<void>)[] = [];
    const formats: (() => Promise<void>)[] = [];
    let formatBudget: FindFormatBudget | undefined;
    const trees = new Map<Expression, string>();
    const primary = (): Expression => {
      const start = offset;
      const expression = parsePrimary();
      if (debugTree && !trees.has(expression)) trees.set(expression, JSON.stringify(args.slice(start, offset)));
      return expression;
    };
    const parsePrimary = (): Expression => {
      const token = args[offset++];
      if (token === undefined) throw new UsageError("missing expression");
      if (token === "!" || token === "-not") {
        const inner = primary();
        const expression: Expression = entry => {
          const res = inner(entry);
          return typeof res === "boolean" ? !res : res.then(v => !v);
        };
        if (debugTree) trees.set(expression, `NOT(${trees.get(inner)})`);
        return expression;
      }
      if (token === "(") {
        const inner = listExpression();
        if (args[offset++] !== ")") throw new UsageError("missing ')'");
        return inner;
      }
      if (token === "-depth") {
        depthFirst = true;
        explicitDepth = true;
        return () => true;
      }
      if (token === "-regextype") {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError("-regextype requires an argument");
        if (operand !== "posix-extended") throw new UsageError(`unsupported -regextype '${operand}' (supported: posix-extended)`);
        return () => true;
      }
      if (token === "-maxdepth" || token === "-mindepth") {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires a number`);
        const number = integer(operand);
        if (token === "-maxdepth") maxDepth = number; else minDepth = number;
        return () => true;
      }
      if (token === "-newer" || token === "-anewer" || token === "-cnewer" || token.length === 8 && token.startsWith("-newer")
        && timeFields[token[6]!] && (timeFields[token[7]!] || token[7] === "t")) {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        const field = timeFields[token === "-anewer" ? "a" : token === "-cnewer" ? "c" : token[6] ?? "m"]!;
        if (token[7] === "t") {
          const now = BigInt(startedAt) * 1_000_000n;
          const timestamp = touchTimes(operand, undefined, context.env.TZ ?? "UTC", { atimeNs: now, mtimeNs: now }).mtimeNs;
          return entry => entry.stat![field] !== undefined && entry.stat![field]! > timestamp;
        }
        const referenceField = timeFields[token[7] ?? "m"]!;
        const reference = references.get(operand) ?? { needsBirthTime: false };
        if (referenceField === "birthtimeNs") reference.needsBirthTime = true;
        references.set(operand, reference);
        return entry => entry.stat![field] !== undefined && entry.stat![field]! > reference.stat![referenceField]!;
      }
      if (["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-type", "-perm", "-links", "-size", "-mtime", "-atime", "-ctime", "-mmin", "-amin", "-cmin"].includes(token)) {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        if (token === "-regex" || token === "-iregex") {
          let regex: RegExp;
          try { regex = new RegExp(`^(?:${operand})$`, token === "-iregex" ? "iu" : "u"); }
          catch { throw new UsageError(`invalid regular expression '${operand}'`); }
          const bytePattern = decodeBytes(shellValueBytes(values[offset - 1]!), "latin1");
          let byteRegex: RegExp | undefined;
          return entry => {
            if (typeof entry.display === "string") return regex.test(entry.display);
            try { byteRegex ??= new RegExp(`^(?:${bytePattern})$`, token === "-iregex" ? "iu" : "u"); }
            catch { throw new UsageError(`invalid byte regular expression '${operand}'`); }
            return byteRegex.test(decodeBytes(entry.display, "latin1"));
          };
        }
        if (["-mtime", "-atime", "-ctime", "-mmin", "-amin", "-cmin"].includes(token)) {
          needsStat = true;
          const match = /^([+-]?)([0-9]+)$/u.exec(operand);
          if (!match) throw new UsageError(`invalid time '${operand}'`);
          const amount = integer(match[2]!);
          const days = token.endsWith("time");
          const field = timeFields[token[1]!]!;
          const unit = days ? 86_400_000 : 60_000;
          const origin = startedAt - (days ? match[1] === "-" ? 1000 : unit : 0);
          const reference = origin - amount * unit;
          if (!Number.isSafeInteger(amount * unit) || !Number.isSafeInteger(reference) || !Number.isSafeInteger(reference + unit)) {
            throw new UsageError(`invalid time '${operand}': comparison is out of range`);
          }
          return entry => {
            const stamp = entry.stat![field] ?? entry.stat!.mtimeNs;
            if (stamp === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "timestamp unavailable" });
            const delta = stamp - BigInt(reference) * 1_000_000n;
            return match[1] === "+" ? delta < 0 : match[1] === "-" ? delta > 0 : delta > 0 && delta <= BigInt(unit) * 1_000_000n;
          };
        }
        if (token === "-type") {
          const types: Record<string, string> = { f: "file", d: "directory", l: "symlink", c: "character" };
          const specialModes: Record<string, number> = { b: 0o060000, p: 0o010000, s: 0o140000 };
          const requested = operand.split(",");
          if (requested.some(type => !types[type] && !specialModes[type])) throw new UsageError(`unsupported file type '${operand}'`);
          if (requested.length === 1 && types[requested[0]!]) {
            const expectedType = types[requested[0]!]!;
            return entry => entry.type === expectedType;
          }
          if (requested.includes("b")) needsStat = true;
          return entry => requested.some(type => type === "p" ? entry.type === "fifo" : type === "s" ? entry.type === "socket" : specialModes[type]
            ? entry.stat!.mode !== undefined && (entry.stat!.mode & 0o170000) === specialModes[type] : entry.type === types[type]);
        }
        if (token === "-perm") {
          needsStat = true;
          const comparison = operand[0] === "-" || operand[0] === "/" || (operand[0] === "+" && /^[0-7]/u.test(operand.slice(1))) ? operand[0] : "";
          const spec = comparison ? operand.slice(1) : operand;
          const evalMode = modeChange(spec, 0);
          return async entry => {
            const bits = evalMode({ mode: 0, type: entry.type });
            if (entry.stat!.mode === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "file mode unavailable" });
            const permissions = entry.stat!.mode & 0o7777;
            return comparison === "-" ? (permissions & bits) === bits
              : (comparison === "/" || comparison === "+") ? bits === 0 || (permissions & bits) !== 0 : permissions === bits;
          };
        }
        if (token === "-links") {
          needsStat = true;
          const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
          const digits = comparison ? operand.slice(1) : operand;
          if (!digits || [...digits].some(digit => digit < "0" || digit > "9")) throw new UsageError(`invalid link count '${operand}'`);
          const count = BigInt(digits);
          return async entry => {
            if (entry.stat!.nlink === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "link count unavailable" });
            return comparison === "+" ? entry.stat!.nlink > count : comparison === "-" ? entry.stat!.nlink < count : entry.stat!.nlink === count;
          };
        }
        if (token === "-size") {
          needsStat = true;
          const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
          const units: Record<string, number> = { c: 1, w: 2, b: 512, k: 1024, M: 1048576, G: 1073741824 };
          const suffix = operand.at(-1)!;
          const unit = units[suffix] ?? 512;
          const digits = operand.slice(comparison ? 1 : 0, units[suffix] === undefined ? undefined : -1);
          if (!digits || [...digits].some(digit => digit < "0" || digit > "9")) throw new UsageError(`invalid size '${operand}'`);
          const size = BigInt(digits);
          return async entry => comparison === "+" ? ((entry.stat!.size + BigInt(unit) - 1n) / BigInt(unit)) > size : comparison === "-" ? ((entry.stat!.size + BigInt(unit) - 1n) / BigInt(unit)) < size : ((entry.stat!.size + BigInt(unit) - 1n) / BigInt(unit)) === size;
        }
        const ignoreCase = token === "-iname" || token === "-ipath" || token === "-iwholename";
        const work = {
          remaining: Infinity,
          signal: context.signal,
          exhausted(): never { throw new UsageError(`pattern work limit exceeded for '${operand}'`); },
        };
        const rawOperand = values[offset - 1]!;
        const bytes = shellValueBytes(rawOperand);
        const decoded = decodeFindName(bytes);
        const matcherPromise = compilePattern(typeof decoded === "string" ? decoded : "", work, ignoreCase);
        const byteMatcherPromise = compilePattern(decodeBytes(bytes, "latin1"), work, ignoreCase);
        let compiledMatcher: Awaited<typeof matcherPromise>;
        let byteMatcher: Awaited<typeof byteMatcherPromise>;
        formats.push(async () => { compiledMatcher = await matcherPromise; byteMatcher = await byteMatcherPromise; });
        const useName = token === "-name" || token === "-iname";
        return entry => {
          const value = useName ? entry.name : entry.display;
          if (typeof value === "string" && typeof decoded === "string") return compiledMatcher(value);
          const octets = typeof value === "string" ? new TextEncoder().encode(value) : value;
          return byteMatcher(decodeBytes(octets, "latin1"));
        };
      }
      if (token === "-readable" || token === "-writable" || token === "-executable") {
        needsStat = true;
        const mode = token === "-readable" ? 4 : token === "-writable" ? 2 : 1;
        return async entry => {
          try {
            await accessFusePath(context.fs, entry.path, mode, { signal: context.signal });
            context.signal.throwIfAborted();
            return true;
          } catch (error) {
            context.signal.throwIfAborted();
            if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "EROFS"].includes(codeOf(error) ?? "")) return false;
            throw error;
          }
        };
      }
      if (token === "-true" || token === "-false") return () => token === "-true";
      if (token === "-empty") { needsStat = true; return async entry => {
        if (entry.type !== "directory") return entry.type === "file" && entry.stat!.size === 0n;
        using entries = await readDirectory(context, entry.path);
        return entries.length === 0;
      }; }
      if (token === "-prune") { prunes = true; return entry => { entry.prune = true; return true; }; }
      if (token === "-quit") { explicitAction = true; return () => { status.quitRequested = true; return true; }; }
      if (token === "-delete") {
        explicitAction = true;
        depthFirst = true;
        deletes = true;
        needsStat = true;
        return async entry => {
          context.signal.throwIfAborted();
          if (typeof entry.display === "string" && basename(entry.display) === ".") return true;
          try {
            const directory = entry.type === "directory" && !entry.symlink;
            const target = await resolveFuseParent(context.fs, entry.path, { signal: context.signal });
            try {
              if (directory) {
                if (!context.fs.rmdir || target.attr.snapshotRmdir) throw new FsError("ENOTSUP", { syscall: "rmdir", ...(typeof entry.path === "string" ? { path: entry.path } : {}) });
                status.metadataVersion++;
                await context.fs.rmdir(target.ino, target.name, { signal: context.signal });
              } else {
                if (!context.fs.unlink) throw new FsError("ENOTSUP", { syscall: "unlink", ...(typeof entry.path === "string" ? { path: entry.path } : {}) });
                status.metadataVersion++;
                await context.fs.unlink(target.ino, target.name, { signal: context.signal });
              }
            } finally { await target.forget(); }
            context.signal.throwIfAborted();
            return true;
          } catch (error) { await diagnostic(context, error); status.exitCode = 1; return false; }
        };
      }
      if (token === "-print" || token === "-print0") {
        explicitAction = true;
        return async entry => {
          const delimiter = token === "-print0" ? "\0" : "\n";
          if (typeof entry.display === "string") await output(context, entry.display + delimiter);
          else {
            const bytes = new Uint8Array(entry.display.length + 1);
            bytes.set(entry.display); bytes[entry.display.length] = delimiter.charCodeAt(0);
            await output(context, bytes);
          }
          return true;
        };
      }
      if (token === "-printf") {
        if (args[offset] === undefined) throw new UsageError("-printf requires a format");
        const operand = values[offset++]!;
        let render: ((entry: FindFormatEntry) => Promise<void>) | undefined;
        formats.push(async () => {
          const format = await compileFindFormat(operand, formatBudget ??= new FindFormatBudget(context));
          needsStat ||= format.needsStat;
          render = format;
        });
        explicitAction = true;
        return async entry => { await render!(entry); return true; };
      }
      if (token === "-exec" || token === "-execdir") {
        execs = true;
        explicitAction = true;
        needsStat = true;
        const command: string[] = [];
        const start = offset;
        while (args[offset] !== undefined && args[offset] !== ";" && !(args[offset] === "+" && args[offset - 1] === "{}")) command.push(args[offset++]!);
        const commandArguments = (rawArgumentValues ?? getCommandArguments(context)).withValues(values.slice(start, offset));
        const terminator = args[offset++];
        if (!command.length || terminator === undefined) throw new UsageError(`${token} requires a command terminated by ';' or '+'`);
        return createFindInvocation(context, child => {
          status.metadataVersion++;
          return execute(child);
        }, commandArguments, command, terminator, flushes, () => { status.exitCode = 1; }, token === "-execdir");
      }
      throw new UsageError(`unsupported expression '${token}'`);
    };
    const conjunction = (): Expression => {
      let predicate = primary();
      while (offset < args.length && !["-o", "-or", ",", ")"].includes(args[offset]!)) {
        if (args[offset] === "-a" || args[offset] === "-and") offset++;
        const left = predicate;
        const right = primary();
        predicate = entry => {
          const l = left(entry);
          return typeof l === "boolean" ? (l && !status.quitRequested ? right(entry) : false)
            : l.then(lv => lv && !status.quitRequested ? right(entry) : false);
        };
        if (debugTree) trees.set(predicate, `AND(${trees.get(left)}, ${trees.get(right)})`);
      }
      return predicate;
    };
    const disjunction = (): Expression => {
      let predicate = conjunction();
      while (args[offset] === "-o" || args[offset] === "-or") {
        offset++;
        const left = predicate;
        const right = conjunction();
        predicate = entry => {
          const l = left(entry);
          return typeof l === "boolean" ? (l || status.quitRequested ? true : right(entry))
            : l.then(lv => lv || status.quitRequested ? true : right(entry));
        };
        if (debugTree) trees.set(predicate, `OR(${trees.get(left)}, ${trees.get(right)})`);
      }
      return predicate;
    };
    const listExpression = (): Expression => {
      let predicate = disjunction();
      while (args[offset] === ",") {
        offset++;
        const left = predicate;
        const right = disjunction();
        predicate = entry => {
          const l = left(entry);
          return typeof l === "boolean" ? !status.quitRequested && right(entry)
            : l.then(() => !status.quitRequested && right(entry));
        };
        if (debugTree) trees.set(predicate, `LIST(${trees.get(left)}, ${trees.get(right)})`);
      }
      return predicate;
    };
    const evaluate: Expression = args.length ? listExpression() : () => true;
    if (offset !== args.length) throw new UsageError(`unexpected expression '${args[offset]}'`);
    try {
      for (const prepare of formats) await prepare();
      if (deletes && prunes && !explicitDepth) throw new PublicDiagnostic("-delete implies -depth; -prune is ineffective unless -depth is explicitly supplied");
      if (debugTree) {
        const tree = trees.get(evaluate) ?? "true";
        await context.stderr.write(new TextEncoder().encode(`find: virtual expression tree (evaluation order; no optimizer)\n${explicitAction ? tree : `AND(${tree}, implicit -print)`}\n`));
      }
      for (const [reference, metadata] of references) {
        context.signal.throwIfAborted();
        const path = pathOf(context, reference);
        let stat: FuseStat;
        try { stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: follow !== "-P" }); }
        catch (error) {
          context.signal.throwIfAborted();
          if (follow === "-P" || codeOf(error) !== "ENOENT") throw error;
          stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
        }
        context.signal.throwIfAborted();
        if (metadata.needsBirthTime && stat.birthtimeNs === undefined) {
          throw new PublicDiagnostic(`cannot determine birth time of '${reference}'`);
        }
        metadata.stat = stat;
      }
      return { roots, follow, maxDepth, minDepth, depthFirst, explicitAction, needsStat, canScan: follow === "-P" && !depthFirst && !prunes && !execs, evaluate, flushes, status,
        [Symbol.dispose]() { formatBudget?.[Symbol.dispose](); },
      };
    } catch (error) {
      formatBudget?.[Symbol.dispose]();
      throw error;
    }
}
