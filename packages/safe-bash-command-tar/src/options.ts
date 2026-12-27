import { createOptionsParser, formats, profiles, type CompressionOptions } from "safe-bash-compression-engine/options";
import { xzProfile } from "safe-bash-command-xz/options";
import { modeChange } from "safe-bash-io-engine/commands/mode-change";
import { matchBackupMode, normalizeBackupSuffix, type CopyBackup } from "safe-bash-io-engine/commands/copy-backup";
import { realpathFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { parseDate, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { ownEnvironment } from "safe-bash-calendar-engine/time-env/shared";
import { quotingStyles } from "./listing.js";
import { parseTransform,type NameTransform } from "./transform.js";
import { collectBytes,type CommandContext } from "safe-bash-contracts";
import { byteLength,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { checkPath,fail,operation,smallFile,text,vfsPath,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";

interface NamePattern {
  readonly name: string;
  readonly wildcards: boolean;
  readonly anchored: boolean;
  readonly ignoreCase: boolean;
  readonly pathname: boolean;
  readonly recursion: boolean;
}
export interface Operand extends NamePattern { readonly cwd: string; readonly excludeCount?: number }
export interface TarOptions {
  mode: "c" | "t" | "x" | "r" | "u" | "d" | "delete" | "A";
  archive: string;
  compression?: "gzip" | "bzip2" | "xz" | "zstd" | "compress" | "lzip" | "lzma" | "lzop";
  compressionOptions?: CompressionOptions;
  verbose: boolean;
  toStdout: boolean;
  utc: boolean;
  recordSize: number;
  ignoreZeros: boolean;
  ignoreFailedRead: boolean;
  totals: boolean;
  quotingStyle: typeof quotingStyles[number];
  showTransformedNames: boolean;
  transforms: NameTransform[];
  strip: number;
  oneTopLevel?: string;
  format: "pax" | "ustar" | "gnu" | "v7";
  cwd: string;
  operands: Operand[];
  excludes: NamePattern[];
  sort: "none" | "name";
  dereference: boolean;
  excludeCaches: boolean;
  excludeVcsIgnores?: boolean;
  recursion: boolean;
  occurrence?: number;
  metadata: { mtime?: number; uid?: number; gid?: number; mode?: ReturnType<typeof modeChange>; uname?: string; gname?: string; sameOwner?: boolean; numericOwner?: boolean; touch?: boolean; permissions?: boolean; fullTime?: boolean; delayDirectories?: boolean; preserveAtime?: boolean };
  overwrite: "replace" | "keep" | "skip" | "newer";
  backup?: CopyBackup;
  newer?: { seconds: number; ctime: boolean };
  oneFileSystem?: boolean;
  sparse?: boolean;
  verify?: boolean;
  incremental?: boolean;
  snapshot?: string;
  level?: number;
  volumes?: string[];
  volumeSize?: number;
}

export async function parseOptions(context: CommandContext, limits: ArchiveLimits): Promise<TarOptions | "help"> {
  const environmentOptions = ownEnvironment(context, "TAR_OPTIONS") ?? "";
  if (byteLength(environmentOptions) + context.args.reduce((total, argument) => total + byteLength(argument), 0) > limits.maxArgumentBytes) fail("argument byte limit exceeded");
  let mode: TarOptions["mode"] | undefined;
  let archive = "-";
  const archives: string[] = [];
  let multiVolume = false;
  let volumeSize: number | undefined;
  let incremental = false;
  let snapshot: string | undefined;
  let level: number | undefined;
  let sparse = false, verify = false, oneFileSystem = false;
  let newer: TarOptions["newer"];
  let backupMode: CopyBackup["mode"] | "none" = "none";
  let backupSuffix = normalizeBackupSuffix(ownEnvironment(context, "SIMPLE_BACKUP_SUFFIX"));
  let explicitFormat = false;
  let compression: TarOptions["compression"];
  let compressionOptions: CompressionOptions | undefined;
  let autoCompress = false;
  let verbose = false;
  let toStdout = false;
  let utc = false;
  let recordSize = 20 * 512;
  let ignoreZeros = false;
  let ignoreFailedRead = false;
  let totals = false;
  let quotingStyle: TarOptions["quotingStyle"] = "escape";
  let sort: TarOptions["sort"] = "none";
  let dereference = false;
  let excludeCaches = false;
  let excludeVcsIgnores = false;
  let recursion = true;
  let showTransformedNames = false;
  const transforms: NameTransform[] = [];
  let overwrite: TarOptions["overwrite"] = "replace";
  let strip = 0;
  let oneTopLevel: string | undefined;
  let format: TarOptions["format"] = "gnu";
  let cwd = context.cwd;
  let nullFiles: boolean | undefined;
  let verbatim: boolean | undefined;
  let filesFrom = false;
  let stdinUsed = false;
  let filesFromBytes = 0;
  let wildcards: boolean | undefined;
  let anchored: boolean | undefined;
  let ignoreCase = false;
  let pathname = false;
  let occurrence: number | undefined;
  const metadata: TarOptions["metadata"] = {};
  const operands: Operand[] = [];
  const excludes: NamePattern[] = [];
  const exclude = (pattern: string) => {
    checkPath(pattern, limits);
    if (excludes.length >= limits.maxMembers) fail("exclude pattern limit exceeded");
    excludes.push({ name: pattern, wildcards: wildcards ?? true, anchored: anchored ?? false, ignoreCase, pathname, recursion });
  };
  const operand = (name: string) => {
    checkPath(name, limits);
    if (operands.length >= limits.maxMembers) fail("operand limit exceeded");
    operands.push({ name, cwd, excludeCount: excludes.length, recursion, wildcards: wildcards ?? false, anchored: anchored ?? true, ignoreCase, pathname });
  };
  const directory = async (name: string) => {
    checkPath(name, limits);
    const path = await operation(context, () => realpathFusePath(context.fs, vfsPath(cwd, name), { signal: context.signal }));
    const stat = await operation(context, () => statFusePath(context.fs, path, { signal: context.signal }));
    if (stat.type !== "directory") fail(`not a directory: ${name}`);
    cwd = path;
  };
  const names = async (path: string, listNull = nullFiles, listVerbatim = verbatim) => {
    filesFrom = true;
    if (path === "-" && stdinUsed) fail("standard input file list can only be read once");
    const bytes = path === "-"
      ? await collectBytes(context.stdin, { ...(Number.isFinite(limits.maxFilesFromBytes) ? { maxBytes: limits.maxFilesFromBytes } : {}), signal: context.signal })
      : await smallFile(context, vfsPath(context.cwd, path), limits);
    if (path === "-") stdinUsed = true;
    filesFromBytes += bytes.length;
    if (filesFromBytes > limits.maxFilesFromBytes) fail("files-from byte limit exceeded");
    const contents = text(bytes);
    if (!listNull && contents.includes("\0")) fail("NUL in newline file list; use --null");
    const lines = contents.split(listNull ? "\0" : "\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      if (!line) continue;
      if (!listNull && !listVerbatim && /^[ \t\r\v\f]*-/u.test(line)) {
        const args = optionArguments(line, "file list");
        const flag = args[0]!;
        if ((flag === "-C" || flag === "--directory") && args.length === 2) await directory(args[1]!);
        else if (flag === "-C" && args.length === 1) {
          const next = lines[++index];
          if (!next) fail("missing -C argument in file list");
          await directory(next);
        } else if (args.length === 1 && flag.startsWith("-C")) await directory(flag.slice(2));
        else if (args.length === 1 && flag.startsWith("--directory=")) await directory(flag.slice(12));
        else fail(`unsupported option in file list: ${line}; use --verbatim-files-from for literal names`);
      } else {
        operand(!listNull && !listVerbatim ? unquoteFileName(line) : line);
      }
    }
  };
  const apply = async (flag: string, value?: string) => {
    if (flag === "c" || flag === "t" || flag === "x" || flag === "r" || flag === "u" || flag === "d" || flag === "delete" || flag === "A") {
      if (mode) fail("exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)");
      mode = flag;
    } else if (["z", "j", "J", "Z", "zstd", "lzip", "lzma", "lzop"].includes(flag)) {
      const selected = ({ z: "gzip", j: "bzip2", J: "xz", Z: "compress" } as const)[flag as "z" | "j" | "J" | "Z"] ?? flag as NonNullable<TarOptions["compression"]>;
      if (compression && compression !== selected) fail("conflicting compression options");
      compression = selected;
    } else if (flag === "I") {
      const [program, ...args] = value!.split(" ").flatMap(word => word.split("\t")).filter(Boolean);
      if (!["gzip", "bzip2", "xz", "zstd", "compress", "lzip", "lzma", "lzop"].includes(program!)) fail(`unsupported compression program: ${value}`);
      if (compression && compression !== program) fail("conflicting compression options");
      compression = program as NonNullable<TarOptions["compression"]>;
      if (["compress", "lzip", "lzop"].includes(program!)) {
        if (args.length) fail(`unsupported compression program arguments: ${value}`);
      } else {
        // Only codec options: no operands, alternate output, or host execution.
        for (const arg of args) {
          if (!(arg.startsWith("--") ? ["--fast", "--best", "--no-name", "--small", "--extreme", "--check=none", "--check=crc32", "--check=crc64", "--check=sha256", "--no-check", "--check"].includes(arg)
            : arg.startsWith("-") && arg.length > 1 && [...arg.slice(1)].every(c => "0123456789esn".includes(c)))) fail(`unsupported compression program arguments: ${value}`);
        }
        compressionOptions = createOptionsParser([...profiles, xzProfile, { ...formats.xz, format: "xz", names: ["lzma"] }])(program!, args);
        if (program === "lzma") compressionOptions.xzFormat = "lzma";
      }
    } else if (flag === "a") autoCompress = true;
    else if (flag === "v") verbose = true;
    else if (flag === "O" || flag === "to-stdout") toStdout = true;
    else if (flag === "utc") { utc = true; verbose = true; }
    else if (flag === "totals") totals = true;
    else if (flag === "i") ignoreZeros = true;
    else if (flag === "ignore-failed-read") ignoreFailedRead = true;
    else if (flag === "B" || flag === "n" || flag === "no-seek" || flag === "force-local") {
      // VFS archives are always local byte streams; Reader already joins short reads
      // and consumes member bodies sequentially without requiring device seeking.
    }
    else if (flag === "b" || flag === "record-size") {
      let digits = value!;
      let multiplier = flag === "b" ? 512 : 1;
      if (flag === "record-size") {
        const suffixes: Record<string, number> = { c: 1, w: 2, b: 512, k: 1024, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
        const suffix = suffixes[digits.at(-1) ?? ""];
        if (suffix !== undefined) { multiplier = suffix; digits = digits.slice(0, -1); }
      }
      if (digits.startsWith("+")) digits = digits.slice(1);
      const size = Number(digits) * multiplier;
      if (!digits || ![...digits].every(character => "0123456789".includes(character)) || !Number.isSafeInteger(size) || size <= 0 || size % 512 !== 0) fail("record size must be a positive multiple of 512");
      if (size > limits.maxArchiveBytes) fail("record size exceeds archive byte limit");
      recordSize = size;
    }
    else if (flag === "quoting-style") {
      const style = quotingStyles.find(style => style === value);
      if (!style) fail(`unsupported quoting style: ${value}`);
      quotingStyle = style;
    }
    else if (flag === "sort") {
      if (value !== "name" && value !== "none") fail(`unsupported sort order: ${value}`);
      sort = value;
    }
    else if (flag === "h" || flag === "dereference") dereference = true;
    else if (flag === "exclude-vcs") {
      for (const pattern of ["CVS", "RCS", "SCCS", ".git", ".gitignore", ".gitmodules", ".gitattributes", ".cvsignore", ".svn", ".arch-ids", "{arch}", "=RELEASE-ID", "=meta-update", "=update", ".bzr", ".bzrignore", ".bzrtags", ".hg", ".hgignore", ".hgtags", "_darcs"]) exclude(pattern);
    }
    else if (flag === "exclude-backups") {
      for (const pattern of [".#*", "*~", "#*#"]) exclude(pattern);
    }
    else if (flag === "exclude-vcs-ignores") excludeVcsIgnores = true;
    else if (flag === "exclude-caches") excludeCaches = true;
    else if (flag === "no-recursion") recursion = false;
    else if (flag === "recursion") recursion = true;
    else if (flag === "show-transformed-names") showTransformedNames = true;
    else if (flag === "transform") transforms.push(...parseTransform(value!));
    else if (flag === "atime-preserve") {
      if (value !== "replace") fail("only --atime-preserve=replace is supported; filesystem has no no-atime read capability");
      metadata.preserveAtime = true;
    }
    else if (flag === "full-time") metadata.fullTime = true;
    else if (flag === "numeric-owner") metadata.numericOwner = true;
    else if (flag === "no-same-owner") metadata.sameOwner = false;
    else if (flag === "same-owner") metadata.sameOwner = true;
    else if (flag === "m" || flag === "touch") metadata.touch = true;
    else if (flag === "p" || flag === "same-permissions" || flag === "preserve-permissions") metadata.permissions = true;
    else if (flag === "no-same-permissions") metadata.permissions = false;
    else if (flag === "delay-directory-restore") metadata.delayDirectories = true;
    else if (flag === "no-delay-directory-restore") metadata.delayDirectories = false;
    else if (flag === "mode") metadata.mode = modeChange(value!, 0);
    else if (flag === "owner" || flag === "group") {
      const parts = value!.split(":");
      const id = parts.at(-1)!;
      if (parts.length > 2 || !id || ![...id].every(character => "0123456789".includes(character))) fail(`invalid ${flag}: ${value}; use ID or NAME:ID (account lookup is unavailable)`);
      const number = Number(id);
      if (!Number.isSafeInteger(number)) fail(`invalid numeric ${flag}: ${value}`);
      const name = parts.length === 2 ? parts[0]! : "";
      if (name.includes("\0")) fail(`invalid ${flag} name`);
      if (flag === "owner") { metadata.uid = number; metadata.uname = name; }
      else { metadata.gid = number; metadata.gname = name; }
    } else if (flag === "mtime") {
      if (!value?.trim()) fail(`invalid mtime: ${value}`);
      let seconds: number;
      try {
        seconds = value!.startsWith("@") ? Number(value!.slice(1))
          : Number(parseDate(value!, new TimeZone(ownEnvironment(context, "TZ") ?? "UTC"), () => BigInt(Date.now()) * 1000000n)) / 1e9;
      } catch { fail(`invalid mtime: ${value}`); }
      if (!value || value === "@" || !Number.isFinite(seconds) || Math.abs(seconds * 1000) > 8.64e15) fail(`invalid mtime: ${value}`);
      metadata.mtime = seconds;
    }
    else if (flag === "S") sparse = true;
    else if (flag === "W") verify = true;
    else if (flag === "one-file-system") oneFileSystem = true;
    else if (flag === "M") multiVolume = true;
    else if (flag === "L") {
      const size = Number(value) * 1024;
      if (!value || ![...value].every(char => "0123456789".includes(char)) || !Number.isSafeInteger(size) || size < 1024 || size > limits.maxArchiveBytes) fail("invalid tape length in KiB");
      volumeSize = size; multiVolume = true;
    }
    else if (flag === "G") incremental = true;
    else if (flag === "g") { checkPath(value!, limits); snapshot = value; incremental = true; }
    else if (flag === "level") {
      if (!value || ![...value].every(char => "0123456789".includes(char)) || !Number.isSafeInteger(Number(value))) fail("invalid incremental level");
      level = Number(value);
    }
    else if (flag === "backup") backupMode = matchBackupMode(value ?? ownEnvironment(context, "VERSION_CONTROL") ?? "existing");
    else if (flag === "suffix") backupSuffix = normalizeBackupSuffix(value);
    else if (flag === "N" || flag === "newer-mtime") {
      let seconds: number;
      try {
        seconds = value!.startsWith("@") ? Number(value!.slice(1)) : Number(parseDate(value!, new TimeZone(ownEnvironment(context, "TZ") ?? "UTC"), () => BigInt(Date.now()) * 1000000n)) / 1e9;
      } catch { fail(`invalid date: ${value}`); }
      if (!value?.trim() || value === "@" || !Number.isFinite(seconds) || Math.abs(seconds * 1000) > 8.64e15) fail(`invalid date: ${value}`);
      newer = { seconds, ctime: flag === "N" };
    }
    else if (flag === "keep-newer-files") overwrite = "newer";
    else if (flag === "k" || flag === "keep-old-files") overwrite = "keep";
    else if (flag === "skip-old-files") overwrite = "skip";
    else if (flag === "overwrite") overwrite = "replace";
    else if (flag === "f") { if (!value) fail("empty archive name"); archive = value; archives.push(value); }
    else if (flag === "C") await directory(value!);
    else if (flag === "T") await names(value!);
    else if (flag === "exclude") exclude(value!);
    else if (flag === "X") {
      if (value === "-" && stdinUsed) fail("standard input file list can only be read once");
      const bytes = value === "-"
        ? await collectBytes(context.stdin, { ...(Number.isFinite(limits.maxFilesFromBytes) ? { maxBytes: limits.maxFilesFromBytes } : {}), signal: context.signal })
        : await smallFile(context, vfsPath(context.cwd, value!), limits);
      if (value === "-") stdinUsed = true;
      filesFromBytes += bytes.length;
      if (filesFromBytes > limits.maxFilesFromBytes) fail("files-from byte limit exceeded");
      const contents = text(bytes);
      if (contents.includes("\0")) fail("NUL in exclusion file");
      for (const pattern of contents.split("\n")) if (pattern) exclude(pattern);
    }
    else if (flag === "anchored") anchored = true;
    else if (flag === "no-anchored") anchored = false;
    else if (flag === "ignore-case") ignoreCase = true;
    else if (flag === "no-ignore-case") ignoreCase = false;
    else if (flag === "wildcards-match-slash") pathname = false;
    else if (flag === "no-wildcards-match-slash") pathname = true;
    else if (flag === "wildcards") wildcards = true;
    else if (flag === "no-wildcards") wildcards = false;
    else if (flag === "occurrence") {
      const count = value ?? "1";
      if (!count || ![...count].every(character => "0123456789".includes(character)) || !Number.isSafeInteger(Number(count)) || Number(count) < 1) fail("invalid occurrence count");
      occurrence = Number(count);
    }
    else if (flag === "one-top-level") oneTopLevel = value === "" ? undefined : value ?? "";
    else if (flag === "strip-components") {
      if (!/^[0-9]+$/u.test(value!) || !Number.isSafeInteger(Number(value))) fail("invalid strip-components count");
      strip = Number(value);
    } else if (flag === "format") {
      if (value !== "ustar" && value !== "pax" && value !== "posix" && value !== "gnu" && value !== "v7") fail(`unsupported archive format: ${value}`);
      format = value === "posix" ? "pax" : value; explicitFormat = true;
    } else if (flag === "null") { nullFiles = true; verbatim = true; }
    else if (flag === "no-null") nullFiles = false;
    else if (flag === "verbatim-files-from") verbatim = true;
    else if (flag === "no-verbatim-files-from") verbatim = false;
    else fail(`unsupported option: ${flag}`);
  };
  const long: Record<string, string> = { sparse: "S", verify: "W", "multi-volume": "M", "tape-length": "L", "listed-incremental": "g", incremental: "G", newer: "N", "after-date": "N", "use-compress-program": "I", create: "c", list: "t", extract: "x", get: "x", append: "r", update: "u", compare: "d", diff: "d", catenate: "A", concatenate: "A", file: "f", compress: "Z", uncompress: "Z", gzip: "z", bzip2: "j", xz: "J", "auto-compress": "a", verbose: "v", directory: "C", "files-from": "T", "exclude-from": "X", xform: "transform", "blocking-factor": "b", "read-full-records": "B", "ignore-zeros": "i", seek: "n" };
  const values = new Set(["L", "g", "level", "N", "newer-mtime", "suffix","I", "f", "C", "T", "X", "exclude", "strip-components", "format", "transform", "mtime", "owner", "group", "mode", "sort", "b", "record-size", "quoting-style"]);
  // Lists without an explicit decoding mode also accept trailing mode flags.
  // Explicit mode changes, directories and operands retain their original order.
  const actions: (() => void | Promise<void>)[] = [];
  const schedule = async (flag: string, value?: string) => {
    if (["null", "no-null", "verbatim-files-from", "no-verbatim-files-from"].includes(flag)) await apply(flag, value);
    else if (flag === "T") {
      const listNull = nullFiles, listVerbatim = verbatim;
      actions.push(() => names(value!, listNull ?? nullFiles, listVerbatim ?? verbatim));
    }
    else actions.push(() => apply(flag, value));
  };
  const defaults = optionArguments(environmentOptions, "TAR_OPTIONS");
  for (const args of [defaults, context.args]) {
    let end = false;
    for (let index = 0; index < args.length; index++) {
      const argument = args[index]!;
      if (!end && argument === "--") { end = true; continue; }
      if (!end && argument.startsWith("--")) {
        const equals = argument.indexOf("=");
        const name = argument.slice(2, equals < 0 ? undefined : equals);
        const flag = long[name] ?? name;
        let value = equals < 0 ? undefined : argument.slice(equals + 1);
        if (values.has(flag) && value === undefined) value = args[++index];
        if (values.has(flag) && value === undefined) fail(`missing argument for --${name}`);
        if (flag === "atime-preserve" && value === undefined) value = "replace";
        if (!values.has(flag) && flag !== "atime-preserve" && flag !== "occurrence" && flag !== "one-top-level" && flag !== "backup" && value !== undefined) fail(`option --${name} does not take an argument`);
        if (flag === "help") return "help";
        await schedule(flag, value);
      } else if (!end && ((argument.startsWith("-") && argument !== "-") || (args !== defaults && index === 0 && argument.length > 0 && [...argument].every(flag => "ctxrudAzjJavfCTXmpkhbBinOISWMGLgN".includes(flag))))) {
        const old = !argument.startsWith("-");
        const cluster = old ? argument : argument.slice(1);
        for (let offset = 0; offset < cluster.length; offset++) {
          const flag = cluster[offset]!;
          let value: string | undefined;
          if (values.has(flag)) {
            value = !old && offset + 1 < cluster.length ? cluster.slice(offset + 1) : args[++index];
            if (value === undefined) fail(`missing argument for -${flag}`);
            if (!old) offset = cluster.length;
          }
          await schedule(flag, value);
        }
      } else {
        if (args === defaults) fail("non-option arguments in TAR_OPTIONS");
        actions.push(() => operand(argument));
      }
    }
  }
  for (const action of actions) await action();
  if (!mode) fail("exactly one tar operation is required (-c, -t, -x, -r, -u, -d, --delete, -A)");
  if (level !== undefined && !snapshot) fail("--level requires --listed-incremental");
  if (incremental && !["c", "t", "x", "d"].includes(mode)) fail("incremental mode requires creation, listing, extraction or comparison");
  if (incremental && (transforms.length || strip)) fail("incremental restore does not support member name rewriting");
  if (incremental || multiVolume) {
    if (!explicitFormat) format = "gnu";
    if (format !== "gnu") fail("incremental and multivolume archives require GNU format");
  }
  if (sparse && !["pax", "gnu"].includes(format)) fail("sparse creation requires PAX or GNU format");
  if (multiVolume) {
    if (sparse || backupMode !== "none") fail("multivolume creation does not support sparse or backup options");
    if (!["c", "t", "x", "d"].includes(mode)) fail("multivolume archive mutation is unsupported");
    if (archive === "-" || archives.includes("-") || new Set(archives).size !== archives.length) fail("multivolume archives require distinct named volume files");
    if (mode === "c" && volumeSize === undefined) fail("multivolume creation requires --tape-length");
    if (volumeSize !== undefined && volumeSize < recordSize) fail("tape length must be at least one record");
    archive = archives[0]!;
  } else if (archives.length > 1) fail("multiple archive files require --multi-volume");
  if (verify && (!["c", "r", "u", "A"].includes(mode) || archive === "-")) fail("verification requires writing a named archive");
  const creating = mode === "c" || mode === "r" || mode === "u";
  if (occurrence !== undefined && (creating || mode === "A" || !operands.length)) fail("--occurrence requires member operands when reading archives");
  if (mode !== "c" && archive === "-" && stdinUsed) fail("archive and file list cannot both use standard input");
  if (mode !== "t" && mode !== "x" && strip !== 0) fail("--strip-components is only supported when listing or extracting archives");
  if (mode === "c" && !operands.length && !filesFrom) fail("refusing to create an empty archive without -T");
  if (archive !== "-") checkPath(archive, limits);
  if (mode === "c" && autoCompress) {
    compression = archive.endsWith(".gz") || archive.endsWith(".tgz") ? "gzip"
      : archive.endsWith(".bz2") || archive.endsWith(".tbz2") || archive.endsWith(".tbz") ? "bzip2"
      : archive.endsWith(".xz") || archive.endsWith(".txz") ? "xz"
      : archive.endsWith(".Z") || archive.endsWith(".taz") ? "compress"
      : archive.endsWith(".lz") ? "lzip"
      : archive.endsWith(".lzma") || archive.endsWith(".tlz") ? "lzma"
      : archive.endsWith(".lzo") ? "lzop"
      : archive.endsWith(".zst") || archive.endsWith(".tzst") ? "zstd" : undefined;
  }
  if ((multiVolume || verify) && compression) fail("multivolume and verification do not support compressed archives");
  if (oneTopLevel === "") {
    const basename = archive.slice(archive.lastIndexOf("/") + 1);
    const suffix = [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar.Z", ".tar.lz", ".tar.lzma", ".tar.lzo", ".tar.lz4", ".tgz", ".taz", ".tbz2", ".tbz", ".txz", ".tzst", ".tlz", ".tar", ".gz", ".bz2", ".xz", ".zst", ".Z", ".lz", ".lzma", ".lzo", ".lz4"].find(suffix => basename.endsWith(suffix));
    if (!suffix || basename.length === suffix.length) fail("Cannot deduce top-level directory name; please set it explicitly with --one-top-level=DIR");
    oneTopLevel = basename.slice(0, -suffix.length);
  }
  if (oneTopLevel !== undefined) checkPath(oneTopLevel, limits);
  return { mode, archive, sparse, verify, oneFileSystem, incremental,
    ...(snapshot !== undefined ? { snapshot } : {}), ...(level !== undefined ? { level } : {}),
    ...(multiVolume ? { volumes: archives } : {}), ...(volumeSize !== undefined ? { volumeSize } : {}),
    ...(newer ? { newer } : {}), ...(backupMode !== "none" ? { backup: { mode: backupMode, suffix: backupSuffix } } : {}), ...(oneTopLevel !== undefined ? { oneTopLevel } : {}), ...(compression ? { compression } : {}), ...(compressionOptions ? { compressionOptions } : {}), verbose, toStdout, utc, recordSize, ignoreZeros, ignoreFailedRead, totals, quotingStyle, showTransformedNames, transforms, strip, format, cwd, operands, excludes, sort, dereference, excludeCaches, excludeVcsIgnores, recursion, ...(occurrence !== undefined ? { occurrence } : {}), metadata, overwrite };
}

function unquoteFileName(name: string): string {
  const input = encodeBytes(name);
  const output: number[] = [];
  const escapes: Record<string, number> = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, "\\": 92 };
  for (let index = 0; index < input.length; index++) {
    const byte = input[index]!;
    if (byte === 92 && index + 1 < input.length) {
      const next = input[index + 1]!;
      const escape = escapes[String.fromCharCode(next)];
      if (escape !== undefined) {
        output.push(escape);
        index++;
        continue;
      }
      const digits = input.subarray(index + 1, index + 4);
      if (digits.length === 3 && digits.every(digit => digit >= 48 && digit <= 55)) {
        output.push(((digits[0]! - 48) * 64 + (digits[1]! - 48) * 8 + digits[2]! - 48) & 255);
        index += 3;
        continue;
      }
    }
    output.push(byte);
  }
  return text(Uint8Array.from(output));
}

type Token = { kind: "star" } | { kind: "any" } | { kind: "literal"; value: string }
  | { kind: "class"; ranges: readonly [number, number][]; classes: readonly [number, number][]; negative: boolean };

// POSIX bracket classes in the command's default C locale.
const characterClasses: Record<string, [number, number][]> = {
  alnum: [[48, 57], [65, 90], [97, 122]], alpha: [[65, 90], [97, 122]],
  blank: [[9, 9], [32, 32]], cntrl: [[0, 31], [127, 127]], digit: [[48, 57]],
  graph: [[33, 126]], lower: [[97, 122]], print: [[32, 126]],
  punct: [[33, 47], [58, 64], [91, 96], [123, 126]], space: [[9, 13], [32, 32]],
  upper: [[65, 90]], xdigit: [[48, 57], [65, 70], [97, 102]],
};

function tokenize(pattern: string): Token[] {
  const characters = Array.from(pattern);
  const tokens: Token[] = [];
  for (let index = 0; index < characters.length; index++) {
    const character = characters[index]!;
    if (character === "*") { if (tokens.at(-1)?.kind !== "star") tokens.push({ kind: "star" }); }
    else if (character === "?") tokens.push({ kind: "any" });
    else if (character === "\\") {
      if (++index === characters.length) fail("trailing escape in exclude pattern");
      tokens.push({ kind: "literal", value: characters[index]! });
    } else if (character === "[") {
      const ranges: [number, number][] = [];
      const classes: [number, number][] = [];
      index++;
      const negative = characters[index] === "!" || characters[index] === "^";
      if (negative) index++;
      while (index < characters.length && (characters[index] !== "]" || ranges.length + classes.length === 0)) {
        if (characters[index] === "[" && characters[index + 1] === ":") {
          const start = index + 2;
          index = start;
          while (index < characters.length && !(characters[index] === ":" && characters[index + 1] === "]")) index++;
          const name = characters.slice(start, index).join("");
          const named = Object.hasOwn(characterClasses, name) ? characterClasses[name] : undefined;
          if (!named || index === characters.length) fail(`invalid POSIX character class: ${name}`);
          classes.push(...named);
          index += 2;
          continue;
        }
        const readCharacter = () => {
          if (characters[index] === "\\") index++;
          if (index === characters.length) fail("trailing escape in exclude bracket");
          return characters[index]!;
        };
        const first = readCharacter();
        let last = first;
        if (characters[index + 1] === "-" && characters[index + 2] && characters[index + 2] !== "]") {
          index += 2; last = readCharacter();
        }
        if (first.codePointAt(0)! > last.codePointAt(0)!) fail("invalid exclude bracket range");
        ranges.push([first.codePointAt(0)!, last.codePointAt(0)!]);
        index++;
      }
      if (characters[index] !== "]") fail("unclosed exclude bracket");
      tokens.push({ kind: "class", ranges, classes, negative });
    } else tokens.push({ kind: "literal", value: character });
  }
  return tokens;
}

export class Exclusions {
  private readonly patterns: Array<{ tokens: Token[]; flags: NamePattern }>;
  private work = 0;
  constructor(patterns: readonly (string | NamePattern)[], readonly maxWork: number | { remaining: number } = Infinity, anchored = false, pathname = false) {
    this.patterns = patterns.map(pattern => {
      const flags = typeof pattern === "string" ? { name: pattern, wildcards: true, anchored, pathname, ignoreCase: false, recursion: !pathname } : pattern;
      const name = flags.anchored ? flags.name : exclusionName(flags.name);
      return { flags, tokens: flags.wildcards ? tokenize(name) : Array.from(name, value => ({ kind: "literal", value })) };
    });
  }
  matches(name: string, count = this.patterns.length): boolean {
    for (let pattern = 0; pattern < count; pattern++) {
      const { tokens, flags } = this.patterns[pattern]!;
      const characters = Array.from(flags.anchored ? name : exclusionName(name));
      let states = new Uint8Array(characters.length + 1);
      states[0] = 1;
      if (!flags.anchored) for (let index = 0; index < characters.length; index++) if (characters[index] === "/") states[index + 1] = 1;
      for (const token of tokens) {
        this.work += characters.length + 1;
        if (typeof this.maxWork === "number") {
          if (this.work > this.maxWork) fail("exclude pattern work limit exceeded");
        } else {
          this.maxWork.remaining -= characters.length + 1;
          if (this.maxWork.remaining < 0) fail("exclude pattern work limit exceeded");
        }
        const next = new Uint8Array(states.length);
        for (let index = 0; index < states.length; index++) {
          if (token.kind === "star") next[index] = states[index]! || (index > 0 && (!flags.pathname || characters[index - 1] !== "/") ? next[index - 1]! : 0);
          else if (states[index] && index < characters.length) {
            const character = characters[index]!;
            const candidates = flags.ignoreCase ? [character, character.toLowerCase(), character.toUpperCase()] : [character];
            const matches = token.kind === "any" || (token.kind === "literal" ? (flags.ignoreCase ? token.value.toLowerCase() === character.toLowerCase() : token.value === character)
              : (token.classes.some(([first, last]) => character.codePointAt(0)! >= first && character.codePointAt(0)! <= last) || token.ranges.some(([first, last]) => candidates.some(candidate => candidate.codePointAt(0)! >= first && candidate.codePointAt(0)! <= last))) !== token.negative);
            if (matches && (!flags.pathname || character !== "/" || token.kind === "literal")) next[index + 1] = 1;
          }
        }
        states = next;
      }
      for (let index = 0; index < states.length; index++) if (states[index] && (index === characters.length || (flags.recursion && characters[index] === "/"))) return true;
    }
    return false;
  }
}

function exclusionName(name: string): string {
  while (name.startsWith("./")) name = name.slice(2);
  while (name.endsWith("/")) name = name.slice(0, -1);
  return name;
}

// Option strings use quote/backslash grouping, without shell expansion or execution.
function optionArguments(value: string, source: string): string[] {
  const args: string[] = [];
  let word = "", quote = "", active = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (character === "\0") fail(`NUL in ${source}`);
    if (character === "\\") {
      const next = value[++index];
      if (next === undefined) fail(`trailing backslash in ${source}`);
      word += next; active = true;
    } else if ((character === "'" || character === '"') && (!quote || quote === character)) {
      quote = quote ? "" : character; active = true;
    } else if (!quote && " \t\n\r\v\f".includes(character)) {
      if (active) args.push(word);
      word = ""; active = false;
    } else { word += character; active = true; }
  }
  if (quote) fail(`unterminated quote in ${source}`);
  if (active) args.push(word);
  return args;
}
