import type { FuseInode, FusePath } from "@poe-code/safe-fs";
import { decodeFindName, findPath } from "./find-path.js";
import { statFusePath, accessFusePath, resolveFuseParent, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { basename, FsError, getCommandArguments, toByteSource, type CommandContext, type CommandHandler } from "safe-bash-contracts";
import { openFileOutput, type FileOutput } from "safe-bash-contracts/filesystem-output";
import { yieldTurn } from "safe-bash-contracts/yield";
import { shellValueByteLength, shellValueBytes } from "safe-bash-contracts/value";
import { decodeBytes } from "safe-bash-io-engine/byte-encoding";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { writeDiagnostic } from "safe-bash-contracts/escaping";
import type { ByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { modeChange } from "safe-bash-io-engine/commands/mode-change";
import { touchTimes } from "safe-bash-io-engine/commands/touch-times";
import { millisecondsInstant, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";
import { codeOf, diagnostic, integer, output, UsageError } from "safe-bash-io-engine/internal";
import { compilePattern } from "safe-bash-io-engine/shell/pattern";
import { compileFindFormat, FindFormatBudget, type FindFormatEntry } from "./find-format.js";
import type { FuseStat } from "safe-bash-contracts";
import { createFindInvocation } from "./invocation.js";
import { FindConfirmation } from "./confirmation.js";
import { FindAccounts } from "./accounts.js";
import { createFindListing } from "./listing.js";
import { FindRegexBudget } from "./regex.js";
import { findType } from "./find-mode.js";
import { findRegexTypes } from "./regex-syntax.js";
export interface Entry extends FindFormatEntry { path: FusePath; name: string | Uint8Array; type: FuseStat["type"]; symlink: boolean; prune: boolean }
type Expression = (entry: Entry) => boolean | Promise<boolean>;
type Operator = "NOT" | "AND" | "OR" | "LIST";
type Node = { kind: "primary"; evaluate: Expression; start: number; end: number; rates?: { successes: number; failures: number } }
  | { kind: Operator; left: number; right: number };
const precedence = { "(": 0, LIST: 1, OR: 2, AND: 3, NOT: 4 };
const timeFields: Readonly<Record<string, "atimeNs" | "ctimeNs" | "mtimeNs" | "birthtimeNs">> = {
  a: "atimeNs", c: "ctimeNs", m: "mtimeNs", B: "birthtimeNs",
};

/** Compile actions before traversal, preserving their left-to-right lazy evaluation. */
export async function compileFindExpression(context: CommandContext, execute: CommandHandler, readDirectory: ByteDirectoryReader) {
    let untilYield = 1024;
    const step = (): void | Promise<void> => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      if (--untilYield > 0) return;
      untilYield = 1024;
      return yieldTurn(context.signal);
    };
    { const pending = step(); if (pending) await pending; }
    const startedAt = Date.now();
    const rawArgumentValues = context.argumentValues ? getCommandArguments(context) : undefined;
    // Borrow the caller's argv. One admission covers nodes, parser/evaluator/debug
    // stacks, predicate counters, roots, reference metadata and action closures (512 bytes per token),
    // plus encoded argument and debug copies. Formats admit their own parts.
    const args = rawArgumentValues?.args ?? context.args;
    const values = rawArgumentValues?.values ?? context.args;
    let bytes = 512 + args.length * 512;
    for (let index = 0; index < args.length; index++) {
      { const pending = step(); if (pending) await pending; }
      const value = values[index]!;
      bytes += (typeof value === "string" ? value.length * 3 : shellValueByteLength(value)) * 16;
    }
    if (!Number.isSafeInteger(bytes)) throw new RangeError("find expression allocation is too large");
    const formatContext: CommandContext & { stdout: CommandContext["stdout"] } = Object.create(context, {
      stdout: { value: context.stdout, writable: true },
    });
    const files = new Map<FuseInode, FileOutput>();
    let confirmation: FindConfirmation | undefined;
    const closeFiles = async (failure?: { reason: unknown }) => {
      let failed = failure;
      try { await confirmation?.[Symbol.asyncDispose](); }
      catch (reason) { failed ??= { reason }; }
      for (const file of files.values()) {
        try { if (failure) await file.abort(failure.reason); else await file.finish(); }
        catch (reason) { failed ??= { reason }; }
      }
      files.clear();
      if (failed && !failure) throw failed.reason;
    };
    let accounts: FindAccounts | undefined;
    let formatBudget: FindFormatBudget | undefined;
    let listingRenderer: ((entry: Entry) => Promise<void>) | undefined;
    let regexBudget: FindRegexBudget | undefined;
    let metadataDebugBudget: FindFormatBudget | undefined;
    let release = context.memoryBudget?.reserve(bytes);
    const patternReleases: (() => void)[] = [];
    const dispose = () => { if (!formatBudget) accounts?.[Symbol.dispose](); while (patternReleases.length) patternReleases.pop()!(); regexBudget?.[Symbol.dispose](); metadataDebugBudget?.[Symbol.dispose](); formatBudget?.[Symbol.dispose](); const owned = release; release = undefined; owned?.(); };
    try {
    { const pending = step(); if (pending) await pending; }
    let offset = 0;
    let follow = "-P";
    let debugTree = false;
    let debugRates = false;
    let debugStat = false;
    while (["-P", "-L", "-H", "-D", "-O0"].includes(args[offset] ?? "")) {
      { const pending = step(); if (pending) await pending; }
      const option = args[offset++]!;
      if (option === "-O0") continue;
      if (option !== "-D") { follow = option; continue; }
      const debug = args[offset++];
      if (debug === undefined) throw new UsageError("-D requires a debug option");
      const modes = debug.split(",");
      if (modes.includes("help")) {
        await output(context, "find: supported virtual diagnostic modes (-D MODE):\n"
          + "  help  Show this help without accessing the filesystem.\n"
          + "  tree  Print the expression tree to stderr in evaluation order (no optimizer).\n"
          + "  stat  Trace virtual metadata requests to stderr (not host syscalls).\n"
          + "  rates Print predicate successes and failures to stderr after traversal.\n"
          + "Combine modes with commas, for example: -D tree,stat.\n");
        context.signal.throwIfAborted();
        context.checkBudget?.();
        dispose();
        return;
      }
      for (const mode of modes) {
        { const pending = step(); if (pending) await pending; }
        if (mode === "tree") debugTree = true;
        else if (mode === "stat") debugStat = true;
        else if (mode === "rates") debugRates = true;
        else throw new UsageError(`unsupported debug option '${mode}' (supported: help, tree, stat, rates)`);
      }
    }
    const debugMetadata = debugStat ? async (operation: string, path: string | Uint8Array) => {
      metadataDebugBudget ??= new FindFormatBudget({ ...context, stdout: context.stderr });
      const debug = metadataDebugBudget;
      await debug.text(`find: virtual ${operation} "`);
      // Escape bounded chunks so raw filenames cannot forge diagnostic records.
      for (let start = 0; start < path.length;) {
        let end = Math.min(path.length, start + 256);
        if (typeof path === "string") {
          if (end < path.length && path.charCodeAt(end - 1) >= 0xd800 && path.charCodeAt(end - 1) <= 0xdbff) end--;
          await debug.text(JSON.stringify(path.slice(start, end)).slice(1, -1));
        } else {
          let chunk = "";
          for (const byte of path.subarray(start, end)) chunk += byte >= 32 && byte < 127
            ? byte === 34 || byte === 92 ? `\\${String.fromCharCode(byte)}` : String.fromCharCode(byte)
            : `\\x${byte.toString(16).padStart(2, "0")}`;
          await debug.text(chunk);
        }
        start = end;
      }
      await debug.text('"\n');
      await debug.flush();
    } : undefined;
    if (args[offset] === "--") offset++;
    const roots: (string | Uint8Array)[] = [];
    while (offset < args.length && !args[offset]!.startsWith("-") && !["!", "("].includes(args[offset]!)) {
      { const pending = step(); if (pending) await pending; }
      const root = values[offset++]!;
      roots.push(typeof root === "string" ? root : decodeFindName(shellValueBytes(root)));
    }
    let files0From: string | Uint8Array | undefined;
    let regexType = "findutils-default";
    let maxDepth = Infinity;
    let minDepth = 0;
    let depthFirst = false;
    let oneFileSystem = false;
    let explicitDepth = false;
    let ignoreReaddirRace = false;
    let warnings = context.env.POSIXLY_CORRECT === undefined && context.shellPredicates?.terminal(0) === true;
    let firstNonOption: string | undefined;
    let explicitAction = false;
    let dayStartOrigin: number | undefined;
    // Traversal supplies real metadata whenever any predicate or action needs it.
    let needsStat = false;
    const status = { quitRequested: false, exitCode: 0, metadataVersion: 0 };
    let execs = false;
    let deletes = false;
    let prunes = false;
    const references = new Map<string | Uint8Array, { stat?: FuseStat; needsBirthTime: boolean; needsIdentity?: boolean }>();
    const followedReferences: typeof references = new Map();
    const flushes: (() => Promise<void>)[] = [];
    const ownershipChecks: (() => Promise<void>)[] = [];
    const formats: (() => Promise<void>)[] = [];
    const parsePrimary = async (): Promise<Expression> => {
      const token = args[offset++];
      if (token === undefined) throw new UsageError("missing expression");
      if (token === "-warn" || token === "-nowarn") {
        warnings = token === "-warn";
        return () => true;
      }
      if (["-depth", "-maxdepth", "-mindepth", "-xdev", "-mount", "-noleaf", "-ignore_readdir_race", "-noignore_readdir_race", "-files0-from"].includes(token)) {
        if (warnings && firstNonOption !== undefined) {
          await writeDiagnostic(context.stderr, `find: warning: ${token} follows ${firstNonOption}, but global options are not positional; place them before tests and actions.\n`, context.signal);
        }
      } else if (!["-follow", "-daystart", "-regextype"].includes(token)) {
        firstNonOption ??= token;
      }
      // The walker never relies on Unix directory link counts.
      if (token === "-noleaf") return () => true;
      if (token === "-follow") {
        follow = "-L";
        return () => true;
      }
      if (token === "-ignore_readdir_race" || token === "-noignore_readdir_race") {
        ignoreReaddirRace = token === "-ignore_readdir_race";
        return () => true;
      }
      if (token === "-xdev" || token === "-mount") {
        oneFileSystem = true;
        return () => true;
      }
      if (token === "-daystart") {
        if (dayStartOrigin === undefined) {
          try {
            const fields = new TimeZone(context.env.TZ ?? "UTC").fields(millisecondsInstant(startedAt));
            // GNU find subtracts the current local time, even across a DST
            // transition. Age predicates retain fixed 24-hour intervals.
            dayStartOrigin = Math.floor(startedAt / 1000) * 1000
              - (fields.hour * 3600 + fields.minute * 60 + fields.second) * 1000 + 86_400_000;
          } catch (error) {
            if (error instanceof CommandFailure) throw new PublicDiagnostic(error.message);
            throw error;
          }
        }
        return () => true;
      }
      if (token === "-files0-from") {
        const value = values[offset++];
        if (value === undefined) throw new UsageError("-files0-from requires an argument");
        if (roots.length) throw new UsageError("starting points cannot be combined with -files0-from");
        files0From = typeof value === "string" ? value : decodeFindName(shellValueBytes(value));
        return () => true;
      }
      if (token === "-depth" || token === "-d") {
        depthFirst = true;
        explicitDepth = true;
        return () => true;
      }
      if (token === "-regextype") {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError("-regextype requires an argument");
        if (!findRegexTypes.includes(operand)) throw new UsageError(`unsupported -regextype '${operand}' (supported: ${findRegexTypes.join(", ")})`);
        regexType = operand;
        return () => true;
      }
      if (token === "-maxdepth" || token === "-mindepth") {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires a number`);
        const number = integer(operand);
        if (token === "-maxdepth") maxDepth = number; else minDepth = number;
        return () => true;
      }
      if (token === "-fstype") {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError("-fstype requires an argument");
        return entry => {
          const type = entry.stat!.filesystemType;
          if (type === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "filesystem type unavailable" });
          return type === operand;
        };
      }
      if (token === "-user" || token === "-group") {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        accounts ??= new FindAccounts(context);
        let id: number | undefined;
        ownershipChecks.push(async () => {
          const { names } = await accounts!.load(token === "-user" ? "/etc/passwd" : "/etc/group");
          id = names.get(operand);
          if (id === undefined) {
            id = 0;
            if (!operand) throw new UsageError(`unknown ${token} '${operand}'`);
            for (const character of operand) {
              { const pending = step(); if (pending) await pending; }
              const digit = character.charCodeAt(0) - 48;
              id = id * 10 + digit;
              if (digit < 0 || digit > 9 || !Number.isSafeInteger(id)) throw new UsageError(`unknown ${token} '${operand}'`);
            }
          }
        });
        const field = token === "-user" ? "uid" : "gid";
        return entry => {
          const actual = entry.stat![field];
          if (actual === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: `${field} unavailable` });
          return actual === id;
        };
      }
      if (token === "-nouser" || token === "-nogroup") {
        needsStat = true;
        const field = token === "-nouser" ? "uid" : "gid";
        accounts ??= new FindAccounts(context);
        let ids: Map<number, string>;
        ownershipChecks.push(async () => {
          ({ ids } = await accounts!.load(field === "uid" ? "/etc/passwd" : "/etc/group"));
        });
        return entry => {
          const id = entry.stat![field];
          if (id === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: `${field} unavailable` });
          return !ids.has(id);
        };
      }
      if (token === "-uid" || token === "-gid") {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
        const start = comparison ? 1 : 0;
        let id = 0;
        if (start === operand.length) throw new UsageError(`invalid ${token} '${operand}'`);
        for (let index = start; index < operand.length; index++) {
          { const pending = step(); if (pending) await pending; }
          const digit = operand.charCodeAt(index) - 48;
          id = id * 10 + digit;
          if (digit < 0 || digit > 9 || !Number.isSafeInteger(id)) throw new UsageError(`invalid ${token} '${operand}'`);
        }
        const field = token === "-uid" ? "uid" : "gid";
        return entry => {
          const actual = entry.stat![field];
          if (actual === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: `${field} unavailable` });
          return comparison === "+" ? actual > id : comparison === "-" ? actual < id : actual === id;
        };
      }
      if (token === "-inum") {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
        const digits = comparison ? operand.slice(1) : operand;
        if (!digits) throw new UsageError(`invalid inode number '${operand}'`);
        for (const digit of digits) {
          { const pending = step(); if (pending) await pending; }
          if (digit < "0" || digit > "9") throw new UsageError(`invalid inode number '${operand}'`);
        }
        const inode = BigInt(digits);
        return entry => {
          const actual = entry.stat!.ino;
          if (actual === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "inode number unavailable" });
          return comparison === "+" ? actual > inode : comparison === "-" ? actual < inode : actual === inode;
        };
      }
      if (token === "-samefile") {
        needsStat = true;
        const value = values[offset++];
        if (value === undefined) throw new UsageError("-samefile requires an argument");
        const operand = typeof value === "string" ? value : decodeFindName(shellValueBytes(value));
        const cache = follow === "-P" ? references : followedReferences;
        const reference = cache.get(operand) ?? { needsBirthTime: false, needsIdentity: true };
        reference.needsIdentity = true;
        cache.set(operand, reference);
        return entry => {
          const stat = entry.stat!;
          if (stat.identityDomain === undefined || stat.dev === undefined || stat.ino === undefined) {
            throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "file identity unavailable" });
          }
          return stat.identityDomain === reference.stat!.identityDomain
            && stat.dev === reference.stat!.dev && stat.ino === reference.stat!.ino;
        };
      }
      if (token === "-used") {
        needsStat = true;
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError("-used requires an argument");
        const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
        const digits = comparison ? operand.slice(1) : operand;
        if (!digits) throw new UsageError(`invalid time '${operand}'`);
        for (const digit of digits) {
          { const pending = step(); if (pending) await pending; }
          if (digit < "0" || digit > "9") throw new UsageError(`invalid time '${operand}'`);
        }
        const day = 86_400_000_000_000n;
        const threshold = BigInt(digits) * day;
        return entry => {
          const { atimeNs, ctimeNs } = entry.stat!;
          if (atimeNs === undefined || ctimeNs === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "timestamp unavailable" });
          const age = atimeNs - ctimeNs;
          // GNU -used excludes negative ages and uses [n - 1, n) for unsigned n.
          return age >= 0n && (comparison === "+" ? age > threshold : comparison === "-" ? age < threshold
            : age >= threshold - day && age < threshold);
        };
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
        const cache = follow === "-P" ? references : followedReferences;
        const reference = cache.get(operand) ?? { needsBirthTime: false };
        if (referenceField === "birthtimeNs") reference.needsBirthTime = true;
        cache.set(operand, reference);
        return entry => entry.stat![field] !== undefined && entry.stat![field]! > reference.stat![referenceField]!;
      }
      if (["-name", "-iname", "-lname", "-ilname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-type", "-xtype", "-perm", "-links", "-size", "-mtime", "-atime", "-ctime", "-mmin", "-amin", "-cmin"].includes(token)) {
        const operand = args[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires an argument`);
        if (token === "-regex" || token === "-iregex") {
          regexBudget ??= new FindRegexBudget(context);
          const matches = await regexBudget.compile(operand, values[offset - 1]!, token === "-iregex", regexType);
          return entry => matches(entry.display);
        }
        if (["-mtime", "-atime", "-ctime", "-mmin", "-amin", "-cmin"].includes(token)) {
          needsStat = true;
          const comparison = operand[0] === "+" || operand[0] === "-" ? operand[0] : "";
          const days = token.endsWith("time");
          const field = timeFields[token[1]!]!;
          const unit = days ? 86_400_000_000_000n : 60_000_000_000n;
          const limit = BigInt(Number.MAX_SAFE_INTEGER) * 1_000_000n;
          let index = comparison ? 1 : 0;
          let digits = 0;
          let amount = 0n;
          for (; index < operand.length && operand[index] !== "."; index++) {
            { const pending = step(); if (pending) await pending; }
            const digit = operand.charCodeAt(index) - 48;
            if (digit < 0 || digit > 9) throw new UsageError(`invalid time '${operand}'`);
            amount = amount * 10n + BigInt(digit) * unit;
            if (amount > limit) throw new UsageError(`invalid time '${operand}': comparison is out of range`);
            digits++;
          }
          let fraction = 0n;
          let subNanosecond = false;
          // Fold the decimal backwards: intermediates stay below one unit even
          // for long operands. A sticky remainder preserves strict boundaries
          // between nanoseconds without floating point or growing big integers.
          for (let end = operand.length - 1; end > index; end--) {
            { const pending = step(); if (pending) await pending; }
            const digit = operand.charCodeAt(end) - 48;
            if (digit < 0 || digit > 9) throw new UsageError(`invalid time '${operand}'`);
            fraction += BigInt(digit) * unit;
            subNanosecond ||= fraction % 10n !== 0n;
            fraction /= 10n;
            digits++;
          }
          if (!digits) throw new UsageError(`invalid time '${operand}'`);
          amount += fraction;
          const origin = BigInt(dayStartOrigin ?? startedAt) * 1_000_000n - (days ? comparison === "-" ? 1_000_000_000n : unit : 0n);
          const reference = origin - amount;
          const lower = reference + (subNanosecond ? 0n : 1n);
          const upper = reference + unit - (subNanosecond ? 1n : 0n);
          if (amount > limit || amount === limit && subNanosecond || lower - 1n < -limit || upper > limit) {
            throw new UsageError(`invalid time '${operand}': comparison is out of range`);
          }
          return entry => {
            const stamp = entry.stat![field] ?? entry.stat!.mtimeNs;
            if (stamp === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "timestamp unavailable" });
            return comparison === "+" ? stamp < reference : comparison === "-" ? stamp >= lower : stamp >= lower && stamp <= upper;
          };
        }
        if (token === "-type" || token === "-xtype") {
          const requested = operand.split(",");
          if (requested.some(type => type.length !== 1 || !"fdlcpsb".includes(type))) throw new UsageError(`unsupported file type '${operand}'`);
          if (requested.includes("b")) needsStat = true;
          const matches = (type: FuseStat["type"], mode?: number) => requested.includes(findType(type, mode));
          if (token === "-type") return entry => matches(entry.type, entry.stat?.mode);
          return async entry => {
            if (!entry.symlink) return matches(entry.type, entry.stat?.mode);
            if (follow === "-L" || follow === "-H" && entry.depth === 0) return matches("symlink");
            context.signal.throwIfAborted();
            context.checkBudget?.();
            try {
              if (debugMetadata) await debugMetadata("stat", entry.display);
              const target = await statFusePath(context.fs, entry.path, { signal: context.signal });
              context.signal.throwIfAborted();
              context.checkBudget?.();
              return matches(target.type, target.mode);
            } catch (error) {
              context.signal.throwIfAborted();
              if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") throw error;
              return matches("symlink");
            }
          };
        }
        if (token === "-perm") {
          needsStat = true;
          if (operand[0] === "+" && operand.charAt(1) >= "0" && operand.charAt(1) <= "9") throw new PublicDiagnostic(`invalid mode '${operand}'`);
          const comparison = operand[0] === "-" || operand[0] === "/" ? operand[0] : "";
          const spec = comparison ? operand.slice(1) : operand;
          const evalMode = modeChange(spec, 0);
          return async entry => {
            const bits = evalMode({ mode: 0, type: entry.type });
            if (entry.stat!.mode === undefined) throw new FsError("ENOTSUP", { ...(typeof entry.path === "string" ? { path: entry.path } : {}), message: "file mode unavailable" });
            const permissions = entry.stat!.mode & 0o7777;
            return comparison === "-" ? (permissions & bits) === bits
              : comparison === "/" ? bits === 0 || (permissions & bits) !== 0 : permissions === bits;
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
        const linkName = token === "-lname" || token === "-ilname";
        const ignoreCase = token === "-ilname" || token === "-iname" || token === "-ipath" || token === "-iwholename";
        let remaining = Infinity;
        const work = {
          get remaining() { return remaining; },
          set remaining(value: number) { context.signal.throwIfAborted(); context.checkBudget?.(); context.signal.throwIfAborted(); remaining = value; },
          signal: context.signal,
          allocation: {
            assertOpen() { context.signal.throwIfAborted(); },
            reserve(bytes: number) {
              context.signal.throwIfAborted();
              let owned = context.memoryBudget?.reserve(bytes);
              const release = () => { const current = owned; owned = undefined; current?.(); };
              if (owned) patternReleases.push(release);
              // The expression owns compiled tokens until traversal finishes.
              return { commit() {}, release };
            },
          },
          exhausted(): never { throw new UsageError(`pattern work limit exceeded for '${operand}'`); },
        };
        const rawOperand = values[offset - 1]!;
        const bytes = shellValueBytes(rawOperand);
        const decoded = decodeFindName(bytes);
        const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
        const byteMode = locale === "C" || locale === "POSIX";
        let compiledMatcher: Awaited<ReturnType<typeof compilePattern>>;
        let byteMatcher: Awaited<ReturnType<typeof compilePattern>>;
        formats.push(async () => {
          if (!byteMode && typeof decoded === "string") compiledMatcher = await compilePattern(decoded, work, ignoreCase, false, false, false, true);
          byteMatcher = await compilePattern(decodeBytes(bytes, "latin1"), work, ignoreCase);
        });
        const useName = token === "-name" || token === "-iname";
        if (warnings && useName && operand !== "/" && operand.includes("/")) {
          await writeDiagnostic(context.stderr, `find: warning: ${token} matches basenames only, but the pattern contains '/'; use -path to match a pathname.\n`, context.signal);
        }
        const matches = (value: string | Uint8Array) => {
          if (!byteMode && typeof value === "string" && typeof decoded === "string") return compiledMatcher(value);
          const octets = typeof value === "string" ? new TextEncoder().encode(value) : value;
          return byteMatcher(decodeBytes(octets, "latin1"));
        };
        if (linkName) return async entry => {
          if (entry.type !== "symlink") return false;
          context.signal.throwIfAborted();
          context.checkBudget?.();
          if (debugMetadata) await debugMetadata("lstat (resolve)", entry.display);
          const link = await resolveFusePath(context.fs, entry.path, { signal: context.signal, followFinal: false });
          let release: (() => void) | undefined;
          try {
            context.signal.throwIfAborted();
            context.checkBudget?.();
            // Admit the target bytes and decoded matching strings before readlink.
            const bytes = 128 + Number(link.attr.size) * 8;
            if (!Number.isSafeInteger(bytes) || link.attr.size < 0n) throw new RangeError("find link target allocation is too large");
            release = context.memoryBudget?.reserve(bytes);
            const target = await context.fs.readlink(link.ino, { signal: context.signal });
            context.signal.throwIfAborted();
            context.checkBudget?.();
            if (BigInt(target.length) > link.attr.size) throw new FsError("EIO", { syscall: "readlink", message: "link target exceeds reported size" });
            return await matches(decodeFindName(target));
          } finally {
            release?.();
            await link.forget();
          }
        };
        return entry => matches(useName ? entry.name : entry.display);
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
          } catch (error) {
            context.signal.throwIfAborted();
            if (ignoreReaddirRace && codeOf(error) === "ENOENT") return true;
            await diagnostic(context, error); status.exitCode = 1; return false;
          }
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
      if (token === "-ls" || token === "-fls" || token === "-printf" || token === "-fprintf" || token === "-fprint" || token === "-fprint0") {
        let sink = context.stdout;
        if (token !== "-printf" && token !== "-ls") {
          const target = values[offset++];
          if (target === undefined) throw new UsageError(`${token} requires a file`);
          const path = findPath(context, typeof target === "string" ? target : decodeFindName(shellValueBytes(target)));
          formats.push(async () => {
            const opened = await openFileOutput(context, path, { flag: "w" });
            let file = files.get(opened.descriptor.ino);
            if (file) await opened.finish();
            else { file = opened; files.set(file.descriptor.ino, file); }
            sink = file.sink;
          });
        }
        const listing = token === "-ls" || token === "-fls";
        const operand = listing ? "" : token === "-fprint" ? "%p\n" : token === "-fprint0" ? "%p\0" : values[offset++];
        if (operand === undefined) throw new UsageError(`${token} requires a format`);
        let render: ((entry: Entry) => Promise<void>) | undefined;
        formats.push(async () => {
          const budget = formatBudget ??= new FindFormatBudget(formatContext, accounts ??= new FindAccounts(context));
          if (listing) { needsStat = true; render = listingRenderer ??= createFindListing(budget, startedAt); return; }
          const format = await compileFindFormat(operand, budget);
          needsStat ||= format.needsStat;
          render = format;
        });
        explicitAction = true;
        return async entry => {
          // Every action flushes before switching sinks; all targets share one buffer.
          formatContext.stdout = sink;
          await render!(entry);
          status.exitCode ||= formatBudget!.exitCode;
          return true;
        };
      }
      if (token === "-exec" || token === "-execdir" || token === "-ok" || token === "-okdir") {
        const confirm = token === "-ok" || token === "-okdir";
        if (confirm) confirmation ??= new FindConfirmation(context);
        execs = true;
        explicitAction = true;
        needsStat = true;
        const command: string[] = [];
        const start = offset;
        while (args[offset] !== undefined && args[offset] !== ";" && !(args[offset] === "+" && args[offset - 1] === "{}")) {
          { const pending = step(); if (pending) await pending; }
          command.push(args[offset++]!);
        }
        const commandArguments = (rawArgumentValues ?? getCommandArguments(context)).withValues(values.slice(start, offset));
        const terminator = args[offset++];
        if (!command.length || terminator === undefined || confirm && terminator !== ";") throw new UsageError(`${token} requires a command terminated by ${confirm ? "';'" : "';' or '+'"}`);
        const invoke = createFindInvocation(context, child => {
          status.metadataVersion++;
          return execute(confirm ? { ...child, stdin: toByteSource("") } : child);
        }, commandArguments, command, terminator, flushes, () => { status.exitCode = 1; }, token === "-execdir" || token === "-okdir");
        return confirm ? async entry => await confirmation!.confirm(command[0]!, entry.display) && await invoke(entry) : invoke;
      }
      throw new UsageError(`unsupported expression '${token}'`);
    };
    const nodes: Node[] = [];
    const operands: number[] = [];
    const operators: (Operator | "(")[] = [];
    const reduce = () => {
      const kind = operators.pop()!;
      if (kind === "(") throw new UsageError("missing ')'");
      const right = operands.pop();
      const left = kind === "NOT" ? right : operands.pop();
      if (right === undefined || left === undefined) throw new UsageError("missing expression");
      operands.push(nodes.length);
      nodes.push({ kind, left, right });
    };
    let expectingPrimary = true;
    const expressionStart = offset;
    while (offset < args.length) {
      { const pending = step(); if (pending) await pending; }
      const token = args[offset]!;
      // Only inspect primary positions: parsePrimary consumes predicate operands
      // and complete child commands, where these spellings remain literal.
      if (token === "-help" || token === "--help" || token === "-version" || token === "--version") {
        await output(context, token === "-help" || token === "--help"
          ? "Usage: find [-H|-L|-P] [-O0] [-D MODE] [--] [PATH...] [EXPRESSION]\n"
            + "Search the virtual filesystem; PATH defaults to '.'.\n"
            + "Expressions use implicit -and; matching paths print unless an action is given.\n\n"
            + "Information (exit without filesystem access):\n"
            + "  -help, --help        Show this usage.\n"
            + "  -version, --version  Show the safe-bash virtual implementation identity.\n\n"
            + "Common tests:   -name PATTERN, -path PATTERN, -type TYPE, -size N,\n"
            + "                -mtime N, -newer FILE, -user NAME, -group NAME\n"
            + "Traversal:      -maxdepth N, -mindepth N, -depth, -xdev, -follow,\n"
            + "                -files0-from FILE, -ignore_readdir_race\n"
            + "Actions:        -print, -print0, -printf FORMAT, -ls, -fprint FILE,\n"
            + "                -delete, -prune, -quit, -exec COMMAND ... ;\n"
            + "                -exec COMMAND ... {} +, -execdir, -ok, -okdir\n"
            + "Operators:      ( EXPR ), ! EXPR, -not, -a, -and, -o, -or, ,\n"
            + "Diagnostics:    -D help,tree,stat,rates (before paths)\n"
          : "find (safe-bash virtual implementation)\n");
        context.signal.throwIfAborted();
        context.checkBudget?.();
        await closeFiles();
        dispose();
        return;
      }
      if (expectingPrimary) {
        if (token === "!" || token === "-not" || token === "(") {
          firstNonOption ??= token;
          operators.push(token === "(" ? "(" : "NOT");
          offset++;
          continue;
        }
        const start = offset;
        const evaluate = await parsePrimary();
        operands.push(nodes.length);
        nodes.push({ kind: "primary", evaluate, start, end: offset, ...(debugRates ? { rates: { successes: 0, failures: 0 } } : {}) });
        expectingPrimary = false;
      } else if (token === ")") {
        while (operators.length && operators.at(-1) !== "(") {
          { const pending = step(); if (pending) await pending; }
          reduce();
        }
        if (operators.pop() !== "(") throw new UsageError(`unexpected expression '${token}'`);
        offset++;
      } else {
        const kind = token === "," ? "LIST" : token === "-o" || token === "-or" ? "OR" : "AND";
        while (operators.length && precedence[operators.at(-1)!] >= precedence[kind]) {
          { const pending = step(); if (pending) await pending; }
          reduce();
        }
        operators.push(kind);
        if (kind !== "AND" || token === "-a" || token === "-and") {
          firstNonOption ??= token;
          offset++;
        }
        expectingPrimary = true;
      }
    }
    if (expectingPrimary && offset !== expressionStart) throw new UsageError("missing expression");
    while (operators.length) {
      { const pending = step(); if (pending) await pending; }
      reduce();
    }
    const root = operands.pop();
    // Reuse admitted frames across sequential directory entries, and clear them
    // on every outcome. No recursive closure calls, even for deeply nested input.
    const frames: number[] = [];
    const evaluate = async (entry: Entry): Promise<boolean> => {
      let current = root;
      let result = true;
      try {
        do {
          { const pending = step(); if (pending) await pending; }
          if (current !== undefined) {
            const node = nodes[current]!;
            if (node.kind !== "primary") {
              frames.push(current);
              current = node.left;
              continue;
            }
            const value = node.evaluate(entry);
            result = typeof value === "boolean" ? value : await value;
            if (node.rates) {
              if (result) node.rates.successes++;
              else node.rates.failures++;
            }
            current = undefined;
          } else if (frames.length) {
            const node = nodes[frames.pop()!]!;
            if (node.kind === "NOT") result = !result;
            else if (node.kind === "AND") {
              if (result && !status.quitRequested) current = node.right;
              else result = false;
            } else if (node.kind === "OR") {
              if (!result && !status.quitRequested) current = node.right;
              else result = true;
            } else if (node.kind === "LIST") {
              if (!status.quitRequested) current = node.right;
              else result = false;
            }
          }
        } while (current !== undefined || frames.length);
        context.signal.throwIfAborted();
        context.checkBudget?.();
        return result;
      } finally { frames.length = 0; }
    };
      if (confirmation && files0From === "-") throw new UsageError("cannot combine -files0-from - with -ok or -okdir");
      for (const check of ownershipChecks) {
        { const pending = step(); if (pending) await pending; }
        await check();
      }
      for (const prepare of formats) {
        { const pending = step(); if (pending) await pending; }
        await prepare();
      }
      if (deletes && prunes && !explicitDepth) throw new PublicDiagnostic("-delete implies -depth; -prune is ineffective unless -depth is explicitly supplied");
      const writePrimary = async (debug: FindFormatBudget, node: Extract<Node, { kind: "primary" }>) => {
        await debug.text("[");
        for (let index = node.start; index < node.end; index++) {
          { const wait = step(); if (wait) await wait; }
          if (index > node.start) await debug.text(",");
          const argument = args[index]!;
          await debug.text('"');
          for (let start = 0; start < argument.length;) {
            { const wait = step(); if (wait) await wait; }
            let end = Math.min(start + 1024, argument.length);
            if (end < argument.length && argument.charCodeAt(end - 1) >= 0xd800 && argument.charCodeAt(end - 1) <= 0xdbff) end--;
            await debug.text(JSON.stringify(argument.slice(start, end)).slice(1, -1));
            start = end;
          }
          await debug.text('"');
        }
        await debug.text("]");
      };
      if (debugTree) {
        // Emit the tree once in bounded chunks instead of copying each subtree
        // into all its ancestors. Stack items are node indexes or punctuation.
        using debug = new FindFormatBudget({ ...context, stdout: context.stderr });
        await debug.text("find: virtual expression tree (evaluation order; no optimizer)\n");
        if (!explicitAction) await debug.text("AND(");
        const pending: (number | string)[] = [root ?? "true"];
        while (pending.length) {
          { const wait = step(); if (wait) await wait; }
          const item = pending.pop()!;
          if (typeof item === "string") { await debug.text(item); continue; }
          const node = nodes[item]!;
          if (node.kind === "primary") {
            await writePrimary(debug, node);
          } else {
            await debug.text(`${node.kind}(`);
            pending.push(")");
            if (node.kind !== "NOT") pending.push(node.right, ", ");
            pending.push(node.left);
          }
        }
        if (!explicitAction) await debug.text(", implicit -print)");
        await debug.text("\n");
        await debug.flush();
      }
      if (debugRates) flushes.push(async () => {
        using debug = new FindFormatBudget({ ...context, stdout: context.stderr });
        await debug.text("find: predicate success rates\n");
        for (const node of nodes) {
          { const pending = step(); if (pending) await pending; }
          if (node.kind !== "primary") continue;
          await writePrimary(debug, node);
          await debug.text(`: successes=${node.rates!.successes} failures=${node.rates!.failures}\n`);
        }
        await debug.flush();
      });
      for (const [followFinal, cache] of [[false, references], [true, followedReferences]] as const) for (const [reference, metadata] of cache) {
        { const pending = step(); if (pending) await pending; }
        const path = findPath(context, reference);
        let stat: FuseStat;
        try {
          if (debugMetadata) await debugMetadata(followFinal ? "stat" : "lstat", reference);
          stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal }); }
        catch (error) {
          context.signal.throwIfAborted();
          if (!followFinal || codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") throw error;
          if (debugMetadata) await debugMetadata("lstat", reference);
          stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: false });
        }
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (metadata.needsIdentity && (stat.identityDomain === undefined || stat.dev === undefined || stat.ino === undefined)) {
          throw new FsError("ENOTSUP", { ...(typeof path === "string" ? { path } : {}), message: "file identity unavailable" });
        }
        if (metadata.needsBirthTime && stat.birthtimeNs === undefined) {
          throw new PublicDiagnostic(`cannot determine birth time of '${reference}'`);
        }
        metadata.stat = stat;
      }
      if (!roots.length && files0From === undefined) roots.push(".");
      return { debugMetadata, roots, files0From, follow, maxDepth, minDepth, depthFirst, oneFileSystem, ignoreReaddirRace, explicitAction, needsStat, canScan: !oneFileSystem && follow === "-P" && !depthFirst && !prunes && !execs, evaluate, flushes, status, [Symbol.asyncDispose]: async () => { try { await closeFiles(); } finally { dispose(); } } };
      } catch (error) { try { await closeFiles({ reason: error }); } finally { dispose(); } throw error; }
}
