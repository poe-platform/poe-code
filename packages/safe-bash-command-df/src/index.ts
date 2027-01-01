import { iterateFuseDirectory, statFusePath, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
import { isFsError } from "safe-bash-contracts/errors";
import { quote } from "safe-bash-command-fmt/quoting";
import { portableWidth } from "safe-bash-command-fold";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface DfMountEntry {
  readonly filesystemId?: string | undefined;
  readonly source: string;
  readonly fstype: string;
  readonly target: string;
  readonly totalBytes: number | null;
  readonly usedBytes?: number | null | undefined;
  readonly availableBytes?: number | null | undefined;
  readonly totalInodes: number | null;
  readonly usedInodes?: number | null | undefined;
  readonly availableInodes?: number | null | undefined;
  readonly pseudo?: boolean | undefined;
}

function listedMounts(
  mounts: readonly DfMountEntry[],
  showAll: boolean,
  includeTypes: ReadonlySet<string>,
  excludeTypes: ReadonlySet<string>,
  checkBudget?: CommandContext["checkBudget"],
): readonly DfMountEntry[] {
  if (showAll) return mounts;
  const filesystems = new Map<string, DfMountEntry>();
  for (const mount of mounts) {
    checkBudget?.();
    if (mount.pseudo || mount.totalBytes === 0) continue;
    if (includeTypes.size > 0 && !includeTypes.has(mount.fstype)) continue;
    if (excludeTypes.has(mount.fstype)) continue;
    const identity = mount.filesystemId ?? mount.source;
    const previous = filesystems.get(identity);
    if (!previous
      || (mount.source.includes("/") && !previous.source.includes("/"))
      || mount.target.length < previous.target.length
      || (mount.source !== previous.source && mount.target === previous.target)) {
      filesystems.set(identity, mount);
    }
  }
  return [...filesystems.values()];
}

export interface DfLimits {
  readonly maxVisitedEntries: number;
  readonly maxArgumentBytes: number;
}

export interface DfCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly mounts?: readonly DfMountEntry[] | undefined;
  readonly totalBytes?: number | undefined;
  readonly totalInodes?: number | undefined;
  readonly limits?: Partial<DfLimits> | undefined;
}

export type DfOptions = DfCommandsOptions;

export function settings(options: DfCommandsOptions = {}): DfLimits {
  const limits: DfLimits = {
    maxVisitedEntries: options.limits?.maxVisitedEntries ?? Infinity,
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: df [OPTION]... [FILE]...
Show information about the file system on which each FILE resides,
or all file systems by default (Sandbox VFS-ish/GNU).

  -a, --all             include pseudo, duplicate, inaccessible file systems
  -B, --block-size=SIZE  scale sizes by SIZE before printing them
  -h, --human-readable  print sizes in powers of 1024 (e.g., 1023M)
  -H, --si              print sizes in powers of 1000 (e.g., 1.1G)
  -i, --inodes          list inode information instead of block usage
  -k                    like --block-size=1K
  -l, --local           limit listing to local file systems
  -m                    like --block-size=1M
      --no-sync         do not invoke sync before getting usage info (default)
      --output[=FIELD_LIST]  use the output format defined by FIELD_LIST
  -P, --portability     use the POSIX output format
      --sync            invoke sync before getting usage info
      --total           elide all entries insignificant to available space,
                          and produce a grand total
  -t, --type=TYPE       limit listing to file systems of type TYPE
  -T, --print-type      print file system type
  -x, --exclude-type=TYPE   limit listing to file systems not of type TYPE
      --help            display this help and exit
      --version         output version information and exit
`;

const VERSION_TEXT = `df (Sandbox VFS-ish/GNU coreutils) 9.7
Packaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)
`;

const outputModes = new Map([["--inodes", "-i"], ["--portability", "-P"], ["--print-type", "-T"]]);
const LONG_OPTIONS = [
  "--all", "--block-size", "--inodes", "--human-readable", "--si", "--local",
  "--output", "--portability", "--print-type", "--sync", "--no-sync", "--total",
  "--type", "--exclude-type", "--help", "--version",
];

function expandOption(arg: string): string | { error: string } {
  if (!arg.startsWith("--") || arg === "--") return arg;
  const equals = arg.indexOf("=");
  const name = equals < 0 ? arg : arg.slice(0, equals);
  const matches = LONG_OPTIONS.includes(name) ? [name] : LONG_OPTIONS.filter(option => option.startsWith(name));
  if (matches.length > 1) {
    return { error: `option '${arg}' is ambiguous; possibilities: ${matches.map(option => `'${option}'`).join(" ")}` };
  }
  const option = matches[0];
  if (!option) return { error: `unrecognized option '${arg}'` };
  if (equals >= 0) {
    if (!["--block-size", "--output", "--type", "--exclude-type"].includes(option)) {
      return { error: `option '${option}' doesn't allow an argument` };
    }
    return option + arg.slice(equals);
  }
  return outputModes.get(option) ?? option;
}

const VALID_OUTPUT_FIELDS = new Set([
  "source",
  "fstype",
  "itotal",
  "iused",
  "iavail",
  "ipcent",
  "size",
  "used",
  "avail",
  "pcent",
  "file",
  "target",
]);

const DEFAULT_OUTPUT_FIELDS = [
  "source",
  "fstype",
  "itotal",
  "iused",
  "iavail",
  "ipcent",
  "size",
  "used",
  "avail",
  "pcent",
  "file",
  "target",
] as const;

const FIELD_HEADERS: Record<string, string> = {
  source: "Filesystem",
  fstype: "Type",
  itotal: "Inodes",
  iused: "IUsed",
  iavail: "IFree",
  ipcent: "IUse%",
  size: "1K-blocks",
  used: "Used",
  avail: "Avail",
  pcent: "Use%",
  file: "File",
  target: "Mounted on",
};

function resolveVfsPath(cwd: string, target: string, checkBudget?: CommandContext["checkBudget"]): string {
  const raw = target.startsWith("/") ? target : (cwd.endsWith("/") ? cwd + target : `${cwd}/${target}`);
  const parts = raw.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    checkBudget?.();
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return "/" + stack.join("/");
}

function parseBlockSize(spec: string): {
  size: bigint; label: string; mode: "blocks" | "human-1024" | "human-1000"; grouping: boolean;
} | undefined {
  let cleaned = spec;
  const grouping = cleaned.startsWith("'");
  if (grouping) cleaned = cleaned.slice(1);
  if (cleaned && ("human-readable".startsWith(cleaned) || "si".startsWith(cleaned))) {
    return { size: 1n, label: "Size", mode: "si".startsWith(cleaned) ? "human-1000" : "human-1024", grouping };
  }
  let start = 0;
  while (start < cleaned.length && " \t\n\v\f\r".includes(cleaned[start]!)) start++;
  if (cleaned[start] === "+") start++;
  let radix = 10;
  if (cleaned[start] === "0") {
    radix = 8;
    if (cleaned[start + 1]?.toLowerCase() === "x") {
      radix = 16;
      start += 2;
    }
  }
  let end = start;
  let count = 0n;
  while (end < cleaned.length) {
    const digit = "0123456789abcdef".indexOf(cleaned[end]!.toLowerCase());
    if (digit < 0 || digit >= radix) break;
    count = count * BigInt(radix) + BigInt(digit);
    if (count > 0xffffffffffffffffn) return undefined;
    end++;
  }
  const hasCount = end > start;
  if (!hasCount && start > 0) return undefined;
  if (!hasCount) count = 1n;
  if (count < 1n) return undefined;
  const unit = cleaned[end]?.toUpperCase() ?? "";
  const hasUnit = unit !== "" && "KMGTPEZYRQ".includes(unit);
  const suffix = cleaned.slice(end + (hasUnit ? 1 : 0));
  if ((!hasCount && !hasUnit) || (suffix !== "" && suffix !== "B" && suffix !== "iB")) return undefined;
  if (!hasUnit && suffix !== "") return undefined;
  const base = suffix === "B" ? 1000 : 1024;
  const exp = hasUnit ? "KMGTPEZYRQ".indexOf(unit) + 1 : 0;
  const size = count * BigInt(base) ** BigInt(exp);
  if (size > 0xffffffffffffffffn) return undefined;
  const label = hasUnit ? `${count}${unit}${suffix === "B" ? "B" : ""}-blocks` : `${size}-blocks`;
  return { size, label, mode: "blocks", grouping };
}

function formatBlockHeader(size: bigint, numeric: Intl.NumberFormat | undefined): string {
  // GNU df prefers the base with more exact successive divisions.
  let q1000 = size, q1024 = size;
  let decimal: boolean, binary: boolean;
  do {
    decimal = q1000 % 1000n === 0n;
    binary = q1024 % 1024n === 0n;
    q1000 /= 1000n;
    q1024 /= 1024n;
  } while (decimal && binary);
  const base = binary ? 1024n : 1000n;
  const units = binary ? " KMGTPEZYRQ" : " kMGTPEZYRQ";
  let unit = 1n, exponent = 0;
  while ((size + unit - 1n) / unit >= base && exponent < units.length - 1) {
    unit *= base;
    exponent++;
  }
  const tenths = (size * 10n + unit - 1n) / unit;
  const count = (size + unit - 1n) / unit;
  let value = numeric ? numeric.format(count) : String(count);
  if (exponent > 0 && tenths < 100n && tenths % 10n !== 0n) {
    const point = numeric?.formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
    value = `${tenths / 10n}${point}${tenths % 10n}`;
  }
  return `${value}${exponent ? units[exponent] : ""}${binary ? "" : "B"}-blocks`;
}

function numericFormat(env: Readonly<Record<string, string | undefined>>, grouping: boolean): Intl.NumberFormat | undefined {
  const selected = env.LC_ALL || env.LC_NUMERIC || env.LANG || "C";
  const language = selected.split(".")[0]!.split("@")[0]!.split("_").join("-");
  if (language === "C" || language === "POSIX") return undefined;
  try {
    if (!Intl.NumberFormat.supportedLocalesOf(language).length) return undefined;
    return new Intl.NumberFormat(language, { useGrouping: grouping, numberingSystem: "latn" });
  } catch { return undefined; }
}

function formatBlocks(bytes: number | bigint | null, size: bigint, numeric: Intl.NumberFormat | undefined): string {
  if (bytes === null) return "-";
  const magnitude = typeof bytes === "bigint" ? (bytes < 0n ? -bytes : bytes) : BigInt(Math.ceil(Math.abs(bytes)));
  const count = (magnitude + size - 1n) / size * (bytes < 0 ? -1n : 1n);
  return numeric ? numeric.format(count) : String(count);
}

function formatHuman(bytes: number | bigint, base: 1000 | 1024, numeric: Intl.NumberFormat | undefined): string {
  if (bytes < 0) return `-${formatHuman(-bytes, base, numeric)}`;
  const units = base === 1024 ? " KMGTPEZYRQ" : " kMGTPEZYRQ";
  if (typeof bytes === "bigint") {
    let unit = 1n, exponent = 0;
    while (bytes >= unit * BigInt(base) && exponent < units.length - 1) {
      unit *= BigInt(base);
      exponent++;
    }
    if ((bytes + unit - 1n) / unit >= BigInt(base) && exponent < units.length - 1) {
      unit *= BigInt(base);
      exponent++;
    }
    const tenths = (bytes * 10n + unit - 1n) / unit;
    if (exponent > 0 && tenths < 100n) {
      const decimal = numeric?.formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
      return `${tenths / 10n}${decimal}${tenths % 10n}${units[exponent]}`;
    }
    const count = (bytes + unit - 1n) / unit;
    return `${numeric ? numeric.format(count) : count}${exponent ? units[exponent] : ""}`;
  }
  let unit = 1;
  let exponent = 0;
  while (bytes >= unit * base && exponent < units.length - 1) {
    unit *= base;
    exponent++;
  }
  // Rounding can promote a value just below the next unit (1023.99K -> 1.0M).
  if (Math.ceil(bytes / unit) >= base && exponent < units.length - 1) {
    unit *= base;
    exponent++;
  }
  const tenths = Math.ceil(bytes * 10 / unit);
  if (exponent > 0 && tenths < 100) {
    const decimal = numeric?.formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
    return `${Math.floor(tenths / 10)}${decimal}${tenths % 10}${units[exponent]}`;
  }
  const count = Math.ceil(bytes / unit);
  return `${numeric ? numeric.format(count) : count}${exponent ? units[exponent] : ""}`;
}

function available(total: number | null, used: number | null, supplied: number | null | undefined): number | null {
  if (supplied !== undefined) return supplied;
  return total === null || used === null ? null : total - used;
}

function formatPct(used: number | bigint | null, available: number | bigint | null): string {
  if (used === null || available === null) return "-";
  if ((typeof used === "bigint" || Number.isInteger(used)) && (typeof available === "bigint" || Number.isInteger(available))) {
    let numerator = BigInt(used) * 100n;
    let denominator = BigInt(used) + BigInt(available);
    if (denominator === 0n) return "-";
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }
    const pct = numerator / denominator + (numerator % denominator > 0n ? 1n : 0n);
    return pct < 0n ? "-" : `${pct}%`;
  }
  const denominator = Number(used) + Number(available);
  if (denominator === 0) return "-";
  const pct = Math.ceil(Number(used) * 100 / denominator);
  return pct < 0 ? "-" : `${pct}%`;
}

function addCounter(sum: number | bigint, value: number | null): number | bigint {
  if (value === null) return sum;
  // Only safe integers carry exact units; retain Number behavior for other providers.
  return typeof sum === "bigint" && Number.isSafeInteger(value) ? sum + BigInt(value) : Number(sum) + value;
}

async function computeVfsUsage(
  context: CommandContext,
  rootPath: string,
  budget: { remaining: number },
  mountTargets: readonly string[]
): Promise<{ usedBytes: number | null; usedInodes: number | null } | undefined> {
  let usedBytes: bigint | null = 0n;
  let usedInodes: number | null = 0;
  const seen = new Map<object, Map<bigint, Set<bigint>>>();
  const queue: string[] = [rootPath];
  for (let index = 0; index < queue.length; index++) {
    context.signal.throwIfAborted();
    if (budget.remaining < 1) return undefined;
    budget.remaining--;
    const current = queue[index]!;
    try {
      const stat = await statFusePath(context.fs, current, { signal: context.signal, followFinal: false });
      const { identityDomain, dev, ino } = stat;
      if (identityDomain !== undefined && dev !== undefined && ino !== undefined) {
        let devices = seen.get(identityDomain);
        if (!devices) { devices = new Map(); seen.set(identityDomain, devices); }
        let inodes = devices.get(dev);
        if (!inodes) { inodes = new Set(); devices.set(dev, inodes); }
        if (inodes.has(ino)) continue;
        inodes.add(ino);
      } else {
        // Without qualified identity, neither unique inodes nor allocation can be summed.
        usedInodes = null;
        usedBytes = null;
      }
      if (usedInodes !== null) usedInodes++;
      usedBytes = usedBytes === null || stat.allocatedBytes === undefined ? null : usedBytes + stat.allocatedBytes;
      if (stat.type !== "directory") continue;
      // Leave room for excluded mount entries and one over-budget entry.
      const capacity = budget.remaining - (queue.length - index - 1);
      const maxEntries = capacity === Infinity ? Infinity
        : Math.min(Number.MAX_SAFE_INTEGER, capacity + mountTargets.length + 1);
      for await (const entry of iterateFuseDirectory(context.fs, current, { signal: context.signal, maxEntries })) {
        const name = new TextDecoder().decode(entry.name);
        const child = current === "/" ? `/${name}` : `${current}/${name}`;
        if (mountTargets.includes(child)) continue;
        // Bound queued paths as well as visited entries, including duplicate hard links.
        if (queue.length - index - 1 >= budget.remaining) return undefined;
        queue.push(child);
      }
    } catch (error) {
      context.signal.throwIfAborted();
      // Synthetic mounts can exist before their backing directory is accessible.
      if (current !== rootPath || rootPath === "/" || !isFsError(error)
        || (error.code !== "ENOENT" && error.code !== "EACCES")) throw error;
      usedBytes = null;
      usedInodes = null;
    }
  }
  context.signal.throwIfAborted();
  return { usedBytes: usedBytes === null ? null : Number(usedBytes), usedInodes };
}

export const dfExecutorOptions = new WeakMap<CommandDefinition["execute"], DfCommandsOptions>();

export interface SyncDfVfsNode {
  readonly path?: string;
  readonly type: "file" | "directory" | "symlink";
  readonly size: number;
  readonly children?: ReadonlyArray<{ readonly name: string; readonly type: "file" | "directory" | "symlink"; readonly size: number }>;
}

function withinArgumentBudget(args: readonly string[], maxBytes: number, checkBudget?: CommandContext["checkBudget"]): boolean {
  if (maxBytes === Infinity) return true;
  let bytes = 0;
  for (const arg of args) {
    checkBudget?.();
    for (const character of arg) {
      checkBudget?.();
      const point = character.codePointAt(0)!;
      bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      if (bytes > maxBytes) return false;
    }
  }
  return true;
}

export function evalSyncDf(
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  inspectNode: (absPath: string) => SyncDfVfsNode | undefined,
  execFn?: unknown,
): string | undefined {
  const options = (execFn ? dfExecutorOptions.get(execFn as never) : undefined) ?? {};
  const limits = settings(options);
  if (!withinArgumentBudget(args, limits.maxArgumentBytes)) return undefined;
  let showAll = false;
  let scaleMode: "blocks" | "human-1024" | "human-1000" | undefined;
  let grouping = false;
  let blockSize = env.POSIXLY_CORRECT !== undefined ? 512n : 1024n;
  let blockHeader = env.POSIXLY_CORRECT !== undefined ? "512-blocks" : "1K-blocks";
  let showInodes = false;
  let portability = false;
  let printType = false;
  let showTotal = false;
  let outputFields: string[] | undefined;
  const includeTypes = new Set<string>();
  const excludeTypes = new Set<string>();
  const operands: string[] = [];
  let endOfOptions = false;

  for (let i = 0; i < args.length; i++) {
    const arg = endOfOptions ? args[i]! : expandOption(args[i]!);
    if (typeof arg !== "string") return undefined;
    if (!endOfOptions && arg === "--") { endOfOptions = true; continue; }
    if (!endOfOptions && arg === "--help") return HELP_TEXT;
    if (!endOfOptions && arg === "--version") return VERSION_TEXT;
    if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
      if (arg === "--all") showAll = true;
      else if (arg === "--human-readable") { scaleMode = "human-1024"; grouping = false; }
      else if (arg === "--si") { scaleMode = "human-1000"; grouping = false; }
      else if (arg === "--local" || arg === "--sync" || arg === "--no-sync") { /* VFS mounts are local and need no host sync. */ }
      else if (arg === "--total") showTotal = true;
      else if (arg === "--output" || arg.startsWith("--output=")) {
        if (showInodes || portability || printType) return undefined;
        outputFields ??= [];
        if (arg !== "--output") {
          for (const field of arg.slice("--output=".length).split(",")) {
            if (!VALID_OUTPUT_FIELDS.has(field) || outputFields.includes(field)) return undefined;
            outputFields.push(field);
          }
        }
      } else if (arg === "--block-size" || arg.startsWith("--block-size=")) {
        const val = arg === "--block-size" ? args[++i] : arg.slice("--block-size=".length);
        const parsed = val ? parseBlockSize(val) : undefined;
        if (!parsed) return undefined;
        scaleMode = parsed.mode; grouping = parsed.grouping; blockSize = parsed.size; blockHeader = parsed.label;
      } else if (arg === "--type" || arg.startsWith("--type=")) {
        const val = arg === "--type" ? args[++i] : arg.slice("--type=".length);
        if (!val) return undefined;
        includeTypes.add(val);
      } else if (arg === "--exclude-type" || arg.startsWith("--exclude-type=")) {
        const val = arg === "--exclude-type" ? args[++i] : arg.slice("--exclude-type=".length);
        if (!val) return undefined;
        excludeTypes.add(val);
      } else return undefined;
      continue;
    }
    if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j]!;
        if (outputFields && "iPT".includes(ch)) return undefined;
        if (ch === "a") showAll = true;
        else if (ch === "h") { scaleMode = "human-1024"; grouping = false; }
        else if (ch === "H") { scaleMode = "human-1000"; grouping = false; }
        else if (ch === "i") showInodes = true;
        else if (ch === "k") { scaleMode = "blocks"; grouping = false; blockSize = 1024n; blockHeader = "1K-blocks"; }
        else if (ch === "m") { scaleMode = "blocks"; grouping = false; blockSize = 1048576n; blockHeader = "1M-blocks"; }
        else if (ch === "l" || ch === "v") { /* VFS mounts are local; -v is ignored for SysV compatibility. */ }
        else if (ch === "P") portability = true;
        else if (ch === "T") printType = true;
        else if (ch === "B") {
          const val = arg.slice(j + 1) || args[++i];
          const parsed = val ? parseBlockSize(val) : undefined;
          if (!parsed) return undefined;
          scaleMode = parsed.mode; grouping = parsed.grouping; blockSize = parsed.size; blockHeader = parsed.label; j = arg.length;
        } else if (ch === "t" || ch === "F") {
          const val = arg.slice(j + 1) || args[++i];
          if (!val) return undefined;
          includeTypes.add(val); j = arg.length;
        } else if (ch === "x") {
          const val = arg.slice(j + 1) || args[++i];
          if (!val) return undefined;
          excludeTypes.add(val); j = arg.length;
        } else return undefined;
      }
      continue;
    }
    operands.push(arg);
    if (env.POSIXLY_CORRECT !== undefined) endOfOptions = true;
  }
  const envBlock = env.DF_BLOCK_SIZE ?? env.BLOCK_SIZE ?? env.BLOCKSIZE;
  if (scaleMode === undefined && !portability && envBlock) {
    const parsed = parseBlockSize(envBlock);
    if (parsed) {
      scaleMode = parsed.mode;
      grouping = parsed.grouping;
      blockSize = parsed.size;
      blockHeader = parsed.label;
    }
  }
  scaleMode ??= "blocks";
  if (portability) blockHeader = `${blockSize}-blocks`;

  for (const t of includeTypes) if (excludeTypes.has(t)) return undefined;

  // The synchronous inspector has no allocation or qualified inode metadata.
  // Let the asynchronous executor read those counters from the filesystem.
  if (!options.mounts) return undefined;
  const mountTable = options.mounts;
  const selected: Array<{ mount: DfMountEntry; fileOperand: string }> = [];
  if (operands.length > 0) {
    for (const op of operands) {
      if ((op.length > 1 && (op.endsWith("/") || op.endsWith("/.") || op.includes("/./"))) || /(?:^|\/)\.\.(?:\/|$)/u.test(op)) return undefined;
      if (!op) return undefined;
      let resolved = resolveVfsPath(cwd, op);
      const isMountTarget = mountTable.some(m => m.target === resolved);
      if (!isMountTarget) {
        const node = inspectNode(resolved);
        if (!node) return undefined;
        resolved = node.path ?? resolved;
      }
      let best: DfMountEntry | undefined;
      for (const m of mountTable) {
        if (m.target === "/" || resolved === m.target || resolved.startsWith(m.target + "/")) {
          if (!best || m.target.length >= best.target.length) best = m;
        }
      }
      if (!best) return undefined;
      selected.push({ mount: best, fileOperand: op });
    }
  } else {
    for (const m of listedMounts(mountTable, showAll, includeTypes, excludeTypes)) {
      selected.push({ mount: m, fileOperand: "-" });
    }
  }
  const filtered = selected.filter(({ mount }) => {
    if (includeTypes.size > 0 && !includeTypes.has(mount.fstype)) return false;
    if (excludeTypes.has(mount.fstype)) return false;
    return true;
  });
  if (filtered.length === 0) return undefined;

  const numeric = numericFormat(env, grouping);
  const formatSizeVal = (bytes: number | bigint | null): string => {
    if (bytes === null) return "-";
    if (scaleMode === "human-1024") return formatHuman(bytes, 1024, numeric);
    if (scaleMode === "human-1000") return formatHuman(bytes, 1000, numeric);
    return formatBlocks(bytes, blockSize, numeric);
  };
  const activeFields = outputFields
    ? (outputFields.length ? outputFields : DEFAULT_OUTPUT_FIELDS)
    : showInodes
      ? (printType ? ["source", "fstype", "itotal", "iused", "iavail", "ipcent", "target"] : ["source", "itotal", "iused", "iavail", "ipcent", "target"])
      : (printType ? ["source", "fstype", "size", "used", "avail", "pcent", "target"] : ["source", "size", "used", "avail", "pcent", "target"]);
  const headerRow = activeFields.map(f => {
    if (f === "size") return (scaleMode === "human-1024" || scaleMode === "human-1000") ? "Size" : portability ? blockHeader : formatBlockHeader(blockSize, numeric);
    if (f === "avail" && scaleMode === "blocks" && !outputFields) return "Available";
    if (f === "pcent" && portability && scaleMode === "blocks" && !outputFields) return "Capacity";
    return FIELD_HEADERS[f] ?? f;
  });
  const dataRows: string[][] = [];
  let sumTotalBytes: number | bigint = 0n, sumUsedBytes: number | bigint = 0n, sumAvailBytes: number | bigint = 0n;
  let sumTotalInodes: number | bigint = 0n, sumUsedInodes: number | bigint = 0n, sumAvailInodes: number | bigint = 0n;
  for (const { mount, fileOperand } of filtered) {
    const usedB = mount.usedBytes === undefined ? 0 : mount.usedBytes;
    const availB = available(mount.totalBytes, usedB, mount.availableBytes);
    const usedI = mount.usedInodes === undefined ? 0 : mount.usedInodes;
    const availI = available(mount.totalInodes, usedI, mount.availableInodes);
    if (showTotal) {
      sumTotalBytes = addCounter(sumTotalBytes, mount.totalBytes); sumUsedBytes = addCounter(sumUsedBytes, usedB); sumAvailBytes = addCounter(sumAvailBytes, availB);
      sumTotalInodes = addCounter(sumTotalInodes, mount.totalInodes); sumUsedInodes = addCounter(sumUsedInodes, usedI); sumAvailInodes = addCounter(sumAvailInodes, availI);
    }
    dataRows.push(activeFields.map(f => {
      switch (f) {
        case "source": return mount.source;
        case "fstype": return mount.fstype;
        case "itotal": return scaleMode === "blocks" ? formatBlocks(mount.totalInodes, 1n, numeric) : formatSizeVal(mount.totalInodes);
        case "iused": return scaleMode === "blocks" ? formatBlocks(usedI, 1n, numeric) : formatSizeVal(usedI);
        case "iavail": return scaleMode === "blocks" ? formatBlocks(availI, 1n, numeric) : formatSizeVal(availI);
        case "ipcent": return formatPct(usedI, availI);
        case "size": return formatSizeVal(mount.totalBytes);
        case "used": return formatSizeVal(usedB);
        case "avail": return formatSizeVal(availB);
        case "pcent": return formatPct(usedB, availB);
        case "file": return fileOperand;
        case "target": return mount.target;
        default: return "";
      }
    }));
  }
  if (showTotal) {
    dataRows.push(activeFields.map(f => {
      switch (f) {
        case "source": return "total";
        case "target": return activeFields.includes("source") ? "-" : "total";
        case "fstype": return "-";
        case "itotal": return scaleMode === "blocks" ? formatBlocks(sumTotalInodes, 1n, numeric) : formatSizeVal(sumTotalInodes);
        case "iused": return scaleMode === "blocks" ? formatBlocks(sumUsedInodes, 1n, numeric) : formatSizeVal(sumUsedInodes);
        case "iavail": return scaleMode === "blocks" ? formatBlocks(sumAvailInodes, 1n, numeric) : formatSizeVal(sumAvailInodes);
        case "ipcent": return formatPct(sumUsedInodes, sumAvailInodes);
        case "size": return formatSizeVal(sumTotalBytes);
        case "used": return formatSizeVal(sumUsedBytes);
        case "avail": return formatSizeVal(sumAvailBytes);
        case "pcent": return formatPct(sumUsedBytes, sumAvailBytes);
        default: return "-";
      }
    }));
  }
  return formatTable(activeFields, headerRow, dataRows);
}

function formatTable(
  fields: readonly string[], header: string[], rows: string[][],
  reserve?: (bytes: number) => void,
  checkBudget?: CommandContext["checkBudget"],
): string {
  // Cell records, row/column slots and sanitized UTF-16 copies coexist with the input rows.
  let tableBytes = (rows.length + 1) * (32 + fields.length * 64) + fields.length * 16;
  for (const row of rows) {
    checkBudget?.();
    for (const value of row) tableBytes += value.length * 2;
  }
  for (const value of header) tableBytes += value.length * 2;
  reserve?.(tableBytes);
  const table = [header, ...rows].map(row => row.map(value => {
    checkBudget?.();
    let text = "", width = 0;
    for (const character of value) {
      checkBudget?.();
      const point = character.codePointAt(0)!;
      const columns = portableWidth(point);
      if (point === 0 || columns < 0) {
        text += "?";
        width++;
      } else {
        text += character;
        width += columns;
      }
    }
    return { text, width };
  }));
  const widths = fields.map((field, col) => {
    let width = field === "source" ? 14 : field === "size" || field === "used" ? 5 : 0;
    for (const row of table) {
      checkBudget?.();
      width = Math.max(width, row[col]!.width);
    }
    return width;
  });
  const rightAligned = new Set(["itotal", "iused", "iavail", "ipcent", "size", "used", "avail", "pcent"]);
  let characters = 0, encodedBytes = 0, paddingCharacters = 0;
  for (const row of table) {
    for (let col = 0; col < row.length; col++) {
      checkBudget?.();
      const { text, width } = row[col]!;
      const padding = rightAligned.has(fields[col]!) || col + 1 < row.length ? widths[col]! - width : 0;
      paddingCharacters += padding;
      characters += text.length + padding + 1; // Separator or final newline.
      encodedBytes += padding + 1;
      for (const character of text) {
        checkBudget?.();
        const point = character.codePointAt(0)!;
        encodedBytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
      }
    }
  }
  // Keep only padding and references to cells until the final join. Include the
  // UTF-8 buffer that writeText will retain alongside that joined UTF-16 string.
  reserve?.(paddingCharacters * 2 + characters * 2 + encodedBytes + table.length * fields.length * 32);
  const chunks: string[] = [];
  for (const row of table) {
    for (let col = 0; col < row.length; col++) {
      checkBudget?.();
      const { text, width } = row[col]!;
      if (rightAligned.has(fields[col]!)) chunks.push(" ".repeat(widths[col]! - width), text);
      else {
        chunks.push(text);
        if (col + 1 < row.length) chunks.push(" ".repeat(widths[col]! - width));
      }
      chunks.push(col + 1 === row.length ? "\n" : " ");
    }
  }
  checkBudget?.();
  return chunks.join("");
}

export function createDfCommand(options: DfCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);

  const def: CommandDefinition = {
    name: "df",
    description: "Report file system disk space usage in the Sandbox VFS",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      if (!withinArgumentBudget(context.args, limits.maxArgumentBytes, context.checkBudget)) {
        await writeText(context.stderr, "df: argument budget exceeded\n");
        return { exitCode: 1 };
      }

      let showAll = false;
      let scaleMode: "blocks" | "human-1024" | "human-1000" | undefined;
      let grouping = false;
      let blockSize = context.env.POSIXLY_CORRECT !== undefined ? 512n : 1024n;
      let blockHeader = context.env.POSIXLY_CORRECT !== undefined ? "512-blocks" : "1K-blocks";
      let showInodes = false;
      let portability = false;
      let printType = false;
      let showTotal = false;
      let outputFields: string[] | undefined;
      const includeTypes = new Set<string>();
      const excludeTypes = new Set<string>();
      const operands: number[] = [];
      let endOfOptions = false;

      const outputConflict = async (flag: string) => {
        await writeText(context.stderr, `df: options -${flag} and --output are mutually exclusive\nTry 'df --help' for more information.\n`);
        return { exitCode: 1 };
      };

      for (let i = 0; i < context.args.length; i++) {
        context.checkBudget?.();
        const arg = endOfOptions ? context.args[i]! : expandOption(context.args[i]!);
        if (typeof arg !== "string") {
          await writeText(context.stderr, `df: ${arg.error}\nTry 'df --help' for more information.\n`);
          return { exitCode: 1 };
        }
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg === "--help") {
          await writeText(context.stdout, HELP_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg === "--version") {
          await writeText(context.stdout, VERSION_TEXT);
          return { exitCode: 0 };
        }
        if (!endOfOptions && arg.startsWith("--") && arg.length > 2) {
          if (arg === "--all") showAll = true;
          else if (arg === "--human-readable") { scaleMode = "human-1024"; grouping = false; }
          else if (arg === "--si") { scaleMode = "human-1000"; grouping = false; }
          else if (arg === "--local" || arg === "--sync" || arg === "--no-sync") {
            // accepted
          } else if (arg === "--total") showTotal = true;
          else if (arg === "--output" || arg.startsWith("--output=")) {
            if (showInodes || portability || printType) return outputConflict(showInodes ? "i" : portability ? "P" : "T");
            outputFields ??= [];
            if (arg !== "--output") {
              let start = getCommandArguments(context).bytes(i)!.indexOf(61) + 1;
              for (const f of arg.slice("--output=".length).split(",")) {
                context.checkBudget?.();
                const reason = !VALID_OUTPUT_FIELDS.has(f) ? "unknown" : outputFields.includes(f) ? "used more than once" : undefined;
                if (reason) {
                  const bytes = getCommandArguments(context).bytes(i)!;
                  const end = bytes.indexOf(44, start);
                  const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
                  const quoted = quote(bytes.subarray(start, end < 0 ? undefined : end), false, locale === "C.UTF-8" || locale === "C.utf8");
                  await writeText(context.stderr, `df: option --output: field ${quoted} ${reason}\nTry 'df --help' for more information.\n`);
                  return { exitCode: 1 };
                }
                start += f.length + 1;
                outputFields.push(f);
              }
            }
          } else if (arg === "--block-size" || arg.startsWith("--block-size=")) {
            const val = arg === "--block-size" ? context.args[++i] : arg.slice("--block-size=".length);
            const parsed = val ? parseBlockSize(val) : undefined;
            if (!parsed) {
              await writeText(context.stderr, `df: invalid --block-size argument '${val ?? ""}'\n`);
              return { exitCode: 1 };
            }
            scaleMode = parsed.mode;
            grouping = parsed.grouping;
            blockSize = parsed.size;
            blockHeader = parsed.label;
          } else if (arg === "--type" || arg.startsWith("--type=")) {
            const val = arg === "--type" ? context.args[++i] : arg.slice("--type=".length);
            if (!val) {
              await writeText(context.stderr, "df: option '--type' requires an argument\n");
              return { exitCode: 1 };
            }
            includeTypes.add(val);
          } else if (arg === "--exclude-type" || arg.startsWith("--exclude-type=")) {
            const val = arg === "--exclude-type" ? context.args[++i] : arg.slice("--exclude-type=".length);
            if (!val) {
              await writeText(context.stderr, "df: option '--exclude-type' requires an argument\n");
              return { exitCode: 1 };
            }
            excludeTypes.add(val);
          } else {
            await writeText(context.stderr, `df: unrecognized option '${arg}'\n`);
            return { exitCode: 1 };
          }
          continue;
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            context.checkBudget?.();
            const ch = arg[j]!;
            if (outputFields && "iPT".includes(ch)) return outputConflict(ch);
            switch (ch) {
              case "a":
                showAll = true;
                break;
              case "h":
                scaleMode = "human-1024";
                grouping = false;
                break;
              case "H":
                scaleMode = "human-1000";
                grouping = false;
                break;
              case "i":
                showInodes = true;
                break;
              case "k":
                scaleMode = "blocks";
                grouping = false;
                blockSize = 1024n;
                blockHeader = "1K-blocks";
                break;
              case "m":
                scaleMode = "blocks";
                grouping = false;
                blockSize = 1048576n;
                blockHeader = "1M-blocks";
                break;
              case "l":
              case "v":
                break;
              case "P":
                portability = true;
                break;
              case "T":
                printType = true;
                break;
              case "B": {
                const rest = arg.slice(j + 1);
                const val = rest || context.args[++i];
                const parsed = val ? parseBlockSize(val) : undefined;
                if (!parsed) {
                  await writeText(context.stderr, `df: invalid -B argument '${val ?? ""}'\n`);
                  return { exitCode: 1 };
                }
                scaleMode = parsed.mode;
                grouping = parsed.grouping;
                blockSize = parsed.size;
                blockHeader = parsed.label;
                j = arg.length;
                break;
              }
              case "F":
              case "t": {
                const rest = arg.slice(j + 1);
                const val = rest || context.args[++i];
                if (!val) {
                  await writeText(context.stderr, `df: option requires an argument -- '${ch}'\n`);
                  return { exitCode: 1 };
                }
                includeTypes.add(val);
                j = arg.length;
                break;
              }
              case "x": {
                const rest = arg.slice(j + 1);
                const val = rest || context.args[++i];
                if (!val) {
                  await writeText(context.stderr, "df: option requires an argument -- 'x'\n");
                  return { exitCode: 1 };
                }
                excludeTypes.add(val);
                j = arg.length;
                break;
              }
              default:
                await writeText(context.stderr, `df: invalid option -- '${ch}'\n`);
                return { exitCode: 1 };
            }
          }
          continue;
        }
        operands.push(i);
        if (context.env.POSIXLY_CORRECT !== undefined) endOfOptions = true;
      }

      const envBlock = context.env.DF_BLOCK_SIZE ?? context.env.BLOCK_SIZE ?? context.env.BLOCKSIZE;
      if (scaleMode === undefined && !portability && envBlock) {
        const parsed = parseBlockSize(envBlock);
        if (parsed) {
          scaleMode = parsed.mode;
          grouping = parsed.grouping;
          blockSize = parsed.size;
          blockHeader = parsed.label;
        }
      }
      scaleMode ??= "blocks";
      if (portability) blockHeader = `${blockSize}-blocks`;

      for (const t of includeTypes) {
        context.checkBudget?.();
        if (excludeTypes.has(t)) {
          await writeText(context.stderr, `df: file system type '${t}' both selected and excluded\n`);
          return { exitCode: 1 };
        }
      }

      let activeFields: string[];
      if (outputFields) {
        activeFields = outputFields.length ? outputFields : [...DEFAULT_OUTPUT_FIELDS];
      } else if (showInodes) {
        activeFields = printType
          ? ["source", "fstype", "itotal", "iused", "iavail", "ipcent", "target"]
          : ["source", "itotal", "iused", "iavail", "ipcent", "target"];
      } else {
        activeFields = printType
          ? ["source", "fstype", "size", "used", "avail", "pcent", "target"]
          : ["source", "size", "used", "avail", "pcent", "target"];
      }

      const rootTotalBytes = options.totalBytes ?? 1024 * 1024 * 1024; // 1 GiB
      const rootTotalInodes = options.totalInodes ?? 1048576;

      const defaultMounts: DfMountEntry[] = [
        {
          source: "sandbox-vfs",
          fstype: "vfs",
          target: "/",
          totalBytes: rootTotalBytes,
          totalInodes: rootTotalInodes,
        },
        {
          source: "tmpfs",
          fstype: "tmpfs",
          target: "/tmp",
          totalBytes: 256 * 1024 * 1024,
          totalInodes: 262144,
        },
        {
          source: "proc",
          fstype: "proc",
          target: "/proc",
          totalBytes: 0,
          usedBytes: 0,
          totalInodes: 0,
          usedInodes: 0,
          pseudo: true,
        },
      ];

      if (!options.mounts && activeFields.some(field => ["used", "avail", "pcent", "iused", "iavail", "ipcent"].includes(field))) {
        const budget = { remaining: limits.maxVisitedEntries };
        const mountTargets = defaultMounts.map(mount => mount.target);
        for (let index = 0; index < defaultMounts.length; index++) {
          context.checkBudget?.();
          const mount = defaultMounts[index]!;
          if (mount.pseudo) continue;
          const usage = await computeVfsUsage(context, mount.target, budget, mountTargets);
          if (!usage) {
            await writeText(context.stderr, "df: visited entry budget exceeded\n");
            return { exitCode: 1 };
          }
          defaultMounts[index] = {
            ...mount,
            usedBytes: usage.usedBytes,
            usedInodes: usage.usedInodes,
          };
        }
      }
      const mountTable = options.mounts ?? defaultMounts;
      let exitCode = 0;

      interface SelectedRow {
        mount: DfMountEntry;
        fileOperand: string;
      }

      const releases: Array<() => void> = [];
      const reserve = (bytes: number) => {
        context.signal.throwIfAborted();
        const release = context.memoryBudget?.reserve(bytes);
        if (release) releases.push(release);
      };
      try {
        // Selection records, deduplication map and filtered/listed array slots.
        reserve(128 * (mountTable.length + operands.length + 1));
        const selected: SelectedRow[] = [];

        if (operands.length > 0) {
          for (const index of operands) {
            context.checkBudget?.();
            const op = context.args[index]!;
            const needsRawCheck = (op.length > 1 && (op.endsWith("/") || op.endsWith("/.") || op.includes("/./"))) || /(?:^|\/)\.\.(?:\/|$)/u.test(op);
            const rawTarget = op.startsWith("/") ? op : (context.cwd.endsWith("/") ? context.cwd + op : `${context.cwd}/${op}`);
            let resolved = resolveVfsPath(context.cwd, op, context.checkBudget);
            const isMountTarget = !needsRawCheck && mountTable.some((m) => {
              context.checkBudget?.();
              return m.target === resolved;
            });
            let reason = op ? undefined : "No such file or directory";
            if (!reason && !isMountTarget) {
              try {
                resolved = await realpathFusePath(context.fs, rawTarget, { signal: context.signal });
              } catch (error) {
                if (!isFsError(error)) throw error;
                if (error.code === "ENOENT") reason = "No such file or directory";
                else if (error.code === "ENOTDIR") reason = "Not a directory";
                else if (error.code === "ELOOP") reason = "Too many levels of symbolic links";
                else if (error.code === "EACCES") reason = "Permission denied";
                else throw error;
              }
            }
            let best: DfMountEntry | undefined;
            for (const m of mountTable) {
              context.checkBudget?.();
              if (m.target === "/" || resolved === m.target || resolved.startsWith(m.target + "/")) {
                if (!best || m.target.length >= best.target.length) best = m;
              }
            }
            if (reason || !best) {
              const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
              const name = quote(getCommandArguments(context).bytes(index)!, "filename", locale === "C.UTF-8" || locale === "C.utf8");
              await writeText(context.stderr, `df: ${name}: ${reason ?? "cannot find mount point"}\n`);
              exitCode = 1;
              continue;
            }
            selected.push({ mount: best, fileOperand: op });
          }
        } else {
          for (const m of listedMounts(mountTable, showAll, includeTypes, excludeTypes, context.checkBudget)) {
            context.checkBudget?.();
            selected.push({ mount: m, fileOperand: "-" });
          }
        }

        const filtered = selected.filter(({ mount }) => {
          context.checkBudget?.();
          if (includeTypes.size > 0 && !includeTypes.has(mount.fstype)) return false;
          if (excludeTypes.has(mount.fstype)) return false;
          return true;
        });

        if (filtered.length === 0) {
          if (exitCode === 0) {
            await writeText(context.stderr, "df: no file systems processed\n");
            exitCode = 1;
          }
          return { exitCode };
        }

        const numeric = numericFormat(context.env, grouping);
        const formatSize = (bytes: number | bigint | null): string => {
          if (bytes === null) return "-";
          if (scaleMode === "human-1024") return formatHuman(bytes, 1024, numeric);
          if (scaleMode === "human-1000") return formatHuman(bytes, 1000, numeric);
          return formatBlocks(bytes, blockSize, numeric);
        };

        // Include locale grouping in numeric cells; names remain borrowed.
        // Include row arrays, cell slots and temporary numeric formatting strings.
        reserve((filtered.length + 2) * (32 + activeFields.length * 128));
        const headerRow = activeFields.map(f => {
          if (f === "size") {
            if (scaleMode === "human-1024" || scaleMode === "human-1000") return "Size";
            return portability ? blockHeader : formatBlockHeader(blockSize, numeric);
          }
          if (f === "avail" && scaleMode === "blocks" && !outputFields) return "Available";
          if (f === "pcent" && portability && scaleMode === "blocks" && !outputFields) return "Capacity";
          return FIELD_HEADERS[f] ?? f;
        });

        const dataRows: string[][] = [];
        let sumTotalBytes: number | bigint = 0n;
        let sumUsedBytes: number | bigint = 0n;
        let sumAvailBytes: number | bigint = 0n;
        let sumTotalInodes: number | bigint = 0n;
        let sumUsedInodes: number | bigint = 0n;
        let sumAvailInodes: number | bigint = 0n;

        for (const { mount, fileOperand } of filtered) {
          context.checkBudget?.();
          const usedB = mount.usedBytes === undefined ? 0 : mount.usedBytes;
          const availB = available(mount.totalBytes, usedB, mount.availableBytes);
          const usedI = mount.usedInodes === undefined ? 0 : mount.usedInodes;
          const availI = available(mount.totalInodes, usedI, mount.availableInodes);

          if (showTotal) {
            sumTotalBytes = addCounter(sumTotalBytes, mount.totalBytes);
            sumUsedBytes = addCounter(sumUsedBytes, usedB);
            sumAvailBytes = addCounter(sumAvailBytes, availB);
            sumTotalInodes = addCounter(sumTotalInodes, mount.totalInodes);
            sumUsedInodes = addCounter(sumUsedInodes, usedI);
            sumAvailInodes = addCounter(sumAvailInodes, availI);
          }

          const row = activeFields.map(f => {
            switch (f) {
              case "source":
                return mount.source;
              case "fstype":
                return mount.fstype;
              case "itotal":
                return scaleMode === "blocks" ? formatBlocks(mount.totalInodes, 1n, numeric) : formatSize(mount.totalInodes);
              case "iused":
                return scaleMode === "blocks" ? formatBlocks(usedI, 1n, numeric) : formatSize(usedI);
              case "iavail":
                return scaleMode === "blocks" ? formatBlocks(availI, 1n, numeric) : formatSize(availI);
              case "ipcent":
                return formatPct(usedI, availI);
              case "size":
                return formatSize(mount.totalBytes);
              case "used":
                return formatSize(usedB);
              case "avail":
                return formatSize(availB);
              case "pcent":
                return formatPct(usedB, availB);
              case "file":
                return fileOperand;
              case "target":
                return mount.target;
              default:
                return "";
            }
          });
          dataRows.push(row);
        }

        if (showTotal) {
          const totalRow = activeFields.map(f => {
            switch (f) {
              case "source":
                return "total";
              case "fstype":
                return "-";
              case "itotal":
                return scaleMode === "blocks" ? formatBlocks(sumTotalInodes, 1n, numeric) : formatSize(sumTotalInodes);
              case "iused":
                return scaleMode === "blocks" ? formatBlocks(sumUsedInodes, 1n, numeric) : formatSize(sumUsedInodes);
              case "iavail":
                return scaleMode === "blocks" ? formatBlocks(sumAvailInodes, 1n, numeric) : formatSize(sumAvailInodes);
              case "ipcent":
                return formatPct(sumUsedInodes, sumAvailInodes);
              case "size":
                return formatSize(sumTotalBytes);
              case "used":
                return formatSize(sumUsedBytes);
              case "avail":
                return formatSize(sumAvailBytes);
              case "pcent":
                return formatPct(sumUsedBytes, sumAvailBytes);
              case "target":
                return activeFields.includes("source") ? "-" : "total";
              default:
                return "-";
            }
          });
          dataRows.push(totalRow);
        }

        const table = formatTable(activeFields, headerRow, dataRows, reserve, context.checkBudget);
        context.signal.throwIfAborted();
        context.checkBudget?.();
        await writeText(context.stdout, table);
        context.signal.throwIfAborted();
        return { exitCode };
      } finally {
        for (const release of releases) release();
      }
    },
  };
  dfExecutorOptions.set(def.execute, options);
  return def;
}

export function createDfCommands(options: DfCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createDfCommand(options)]);
}

export function dfCommands(options: DfCommandsOptions = {}): VirtualShellPlugin {
  const commands = createDfCommands(options);
  return {
    name: "df-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncDf = evalSyncDf;
