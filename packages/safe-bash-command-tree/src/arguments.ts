import { getCommandArguments, shellValueByteLength } from "safe-bash-contracts";
import { UnsupportedSortError, UsageError, type WalkBudget } from "./io.js";
import { compile, type Pattern } from "./pattern.js";
import { environmentCharset, explicitCharset, type Charset } from "./charset.js";

export interface Arguments {
  permissions: boolean;
  user: boolean;
  group: boolean;
  size: boolean;
  human: boolean;
  si: boolean;
  du: boolean;
  date: boolean;
  timefmt: Uint8Array | undefined;
  inodes: boolean;
  device: boolean;
  metafirst: boolean;
  all: boolean;
  ignoreCase: boolean;
  matchdirs: boolean;
  prune: boolean;
  gitignore: boolean;
  gitfiles: string[];
  info: boolean;
  infofiles: string[];
  directories: boolean;
  follow: boolean;
  oneFileSystem: boolean;
  full: boolean;
  indent: boolean;
  format: "text" | "json" | "xml" | "html";
  input: "filesystem" | "paths" | "tabs";
  fflinks: boolean;
  output?: string;
  rerun: boolean;
  href: string;
  title: string;
  intro?: string;
  outro?: string;
  nolinks: boolean;
  hyperlink: boolean;
  scheme: string;
  authority: string;
  color: boolean;
  graphics: "normal" | "ansi";
  names: "escaped" | "question" | "literal";
  quote: boolean;
  classify: boolean;
  report: boolean;
  reverse: boolean;
  dirsFirst: boolean;
  filesFirst: boolean;
  sort: "name" | "version" | "size" | "mtime" | "ctime" | "none";
  filelimit: number;
  charset: Charset;
  level: number | undefined;
  include: Pattern[];
  exclude: Pattern[];
  operands: Uint8Array[];
  help: boolean;
  version: boolean;
}

export function parse(args: readonly string[], budget: WalkBudget): Arguments {
  budget.check(args.length, budget.limits.maxArguments, "argument count");
  const values = getCommandArguments(budget.context);
  let bytes = 0;
  for (const [index, arg] of args.entries()) {
    budget.check(bytes + arg.length, budget.limits.maxArgumentBytes, "argument");
    budget.check(bytes += shellValueByteLength(values.values[index]!), budget.limits.maxArgumentBytes, "argument");
    if (arg.includes("\0")) throw new UsageError("arguments must not contain NUL");
    if (/[\ud800-\udfff]/u.test(arg)) throw new UsageError("arguments must be well-formed Unicode");
  }
  const result: Arguments = { permissions: false, user: false, group: false, size: false, human: false,
    si: false, du: false, date: false, timefmt: undefined, inodes: false, device: false, metafirst: false, all: false, ignoreCase: false, matchdirs: false, prune: false, gitignore: false,
    gitfiles: [], info: false, infofiles: [], directories: false, follow: false, oneFileSystem: false, full: false, indent: true,
    format: "text", input: "filesystem", fflinks: false, rerun: false, href: "", title: "Directory Tree",
    nolinks: false, hyperlink: false, scheme: "file://", authority: "", color: false, graphics: "normal",
    names: "escaped", quote: false, classify: false, report: true, reverse: false, dirsFirst: false, filesFirst: false, charset: "ASCII", level: undefined,
    sort: "name", filelimit: 0, include: [], exclude: [], operands: [], help: false, version: false };
  let ended = false;
  let explicit = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const value = (option: string, attached: string | undefined): string => {
      if (attached !== undefined) return attached;
      if (++index >= args.length) throw new UsageError(`${option} requires a value`);
      return args[index]!;
    };
    if (ended || !arg.startsWith("-") || arg === "-") { result.operands.push(values.bytes(index)!); continue; }
    if (arg === "--") { ended = true; continue; }
    if (arg === "--si") { result.si = result.human = result.size = true; continue; }
    if (arg === "--du") { result.du = result.size = true; continue; }
    if (arg === "--inodes") { result.inodes = true; continue; }
    if (arg === "--device") { result.device = true; continue; }
    if (arg === "--metafirst") { result.metafirst = true; continue; }
    if (arg === "--timefmt" || arg.startsWith("--timefmt=")) {
      value("--timefmt", arg.startsWith("--timefmt=") ? arg.slice(10) : undefined);
      result.timefmt = values.bytes(index)!.subarray(arg.startsWith("--timefmt=") ? 10 : 0);
      result.date = true; continue;
    }
    if (arg === "--ignore-case") { result.ignoreCase = true; continue; }
    if (arg === "--matchdirs") { result.matchdirs = true; continue; }
    if (arg === "--prune") { result.prune = true; continue; }
    if (arg === "--gitignore") { result.gitignore = true; continue; }
    if (arg === "--info") { result.info = true; continue; }
    if (arg === "--gitfile" || arg.startsWith("--gitfile=")) {
      result.gitfiles.push(value("--gitfile", arg.startsWith("--gitfile=") ? arg.slice(10) : undefined));
      result.gitignore = true; continue;
    }
    if (arg === "--infofile" || arg.startsWith("--infofile=")) {
      result.infofiles.push(value("--infofile", arg.startsWith("--infofile=") ? arg.slice(11) : undefined));
      result.info = true; continue;
    }
    if (arg === "--fromfile") { result.input = "paths"; continue; }
    if (arg === "--fromtabfile") { result.input = "tabs"; continue; }
    if (arg === "--fflinks") { result.fflinks = true; continue; }
    if (arg === "--nolinks") { result.nolinks = true; continue; }
    if (arg === "--hyperlink") { result.hyperlink = true; continue; }
    const longName = arg.split("=", 1)[0]!;
    if (["--hintro", "--houtro", "--scheme", "--authority"].includes(longName)) {
      const setting = value(longName, arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : undefined);
      if (longName === "--hintro") result.intro = setting;
      if (longName === "--houtro") result.outro = setting;
      if (longName === "--scheme") result.scheme = setting.includes(":") ? setting : `${setting}://`;
      if (longName === "--authority") result.authority = setting === "." ? "" : setting;
      continue;
    }
    if (arg === "--noreport") { result.report = false; continue; }
    if (arg === "--dirsfirst") { result.dirsFirst = true; result.filesFirst = false; continue; }
    if (arg === "--filesfirst") { result.filesFirst = true; result.dirsFirst = false; continue; }
    if (arg === "--help") { result.help = true; continue; }
    if (arg === "--version") { result.version = true; continue; }
    if (arg === "--sort" || arg.startsWith("--sort=")) {
      const mode = value("--sort", arg.startsWith("--sort=") ? arg.slice(7) : undefined);
      if (mode !== "name" && mode !== "version" && mode !== "size" && mode !== "mtime" && mode !== "ctime" && mode !== "none") throw new UnsupportedSortError(mode);
      result.sort = mode; continue;
    }
    if (arg === "--filelimit" || arg.startsWith("--filelimit=")) {
      const argument = value("--filelimit", arg.startsWith("--filelimit=") ? arg.slice(12) : undefined);
      const limit = Number(argument);
      if (!argument.length || [...argument].some(character => character < "0" || character > "9") || !Number.isSafeInteger(limit)) {
        throw new UsageError("--filelimit must be a nonnegative safe integer");
      }
      result.filelimit = limit; continue;
    }
    if (arg === "--charset" || arg.startsWith("--charset=")) {
      result.charset = explicitCharset(value("--charset", arg.startsWith("--charset=") ? arg.slice(10) : undefined));
      explicit = true; continue;
    }
    if (arg.startsWith("--")) throw new UsageError(`unsupported option: ${arg}`);
    for (let offset = 1; offset < arg.length; offset++) {
      const flag = arg[offset]!;
      switch (flag) {
        case "p": result.permissions = true; break;
        case "u": result.user = true; break;
        case "g": result.group = true; break;
        case "s": result.size = true; break;
        case "h": result.human = result.size = true; break;
        case "D": result.date = true; break;
        case "a": result.all = true; break;
        case "d": result.directories = true; break;
        case "l": result.follow = true; break;
        case "x": result.oneFileSystem = true; break;
        case "f": result.full = true; break;
        case "i": result.indent = false; break;
        case "J": result.format = "json"; break;
        case "X": result.format = "xml"; break;
        case "R": result.rerun = true; break;
        case "C": result.color = true; break;
        case "A": result.graphics = "ansi"; break;
        case "S": result.charset = "IBM437"; explicit = true; break;
        case "q": result.names = "question"; break;
        case "N": result.names = "literal"; break;
        case "Q": result.quote = true; break;
        case "F": result.classify = true; break;
        case "r": result.reverse = true; break;
        case "v": result.sort = "version"; break;
        case "t": result.sort = "mtime"; break;
        case "c": result.sort = "ctime"; break;
        case "U": result.sort = "none"; break;
        case "n": break;
        case "L": case "P": case "I": case "H": case "T": case "o": {
          const argument = value(`-${flag}`, offset + 1 < arg.length ? arg.slice(offset + 1) : undefined);
          if (flag === "L") {
            const level = Number(argument);
            const valid = offset + 1 < arg.length ? /^[0-9]+$/u : /^\+?[0-9]+$/u;
            if (!valid.test(argument) || !Number.isSafeInteger(level) || level < 1 || level > budget.limits.maxDepth) {
              throw new UsageError(`-L must be between 1 and ${budget.limits.maxDepth}`, 1);
            }
            result.level = level;
          } else if (flag === "H") { result.format = "html"; result.href = argument; }
          else if (flag === "T") result.title = argument;
          else if (flag === "o") {
            if (!argument) throw new UsageError("-o requires a nonempty filename");
            result.output = argument;
          } else (flag === "P" ? result.include : result.exclude).push(
            compile(values.bytes(index)!.subarray(offset + 1 < arg.length ? offset + 1 : 0), budget));
          offset = arg.length; break;
        }
        default: throw new UsageError(`unsupported option: -${flag}`);
      }
    }
  }
  if (result.directories) result.prune = false;
  if (!result.operands.length) result.operands.push(Uint8Array.of(46));
  for (const operand of result.operands) if (!operand.length) throw new UsageError("empty path operand");
  if (!explicit) result.charset = environmentCharset(budget);
  return result;
}

export const help = `Usage: tree [-adlfirnxJXvUpugshDRCASqNQF] [-H baseHREF] [-T title] [-o filename] [-L depth] [-P pattern] [-I pattern] [--dirsfirst|--filesfirst]
            [--si] [--du] [--timefmt=format] [--inodes] [--device] [--metafirst]
            [--ignore-case] [--matchdirs] [--prune] [--gitignore] [--gitfile=file]
            [--info] [--infofile=file] [--sort=name|version|size|mtime|ctime|none] [--filelimit=number]
            [--charset=ASCII|US-ASCII|UTF-8|UTF8|IBM437] [--noreport] [--] [path ...]
Virtual filesystem tree; no native processes or implicit host access.
Default: visible entries, no symlink traversal, locale-aware name order,
escaped filenames. Branch charset: --charset, TREE_CHARSET, virtual locale,
then ASCII; UTF-8 changes branches only. Sorting uses LC_ALL, LC_COLLATE,
then LANG (C byte order by default). -t/-c sort oldest first; --sort=size
sorts largest first. --filesfirst groups files first; -U disables grouping.
-x lists mount points without descending onto a different virtual device.
-l follows directory links; ancestor
cycles are skipped. -P includes files; -I excludes files and directories.
Patterns: *, **, ?, bracket ranges, | alternatives, backslash literals;
a trailing / selects directories. -P/-I match basenames; --matchdirs also
matches relative directory paths and includes their immediate contents.
--prune removes empty filtered branches. --gitignore/--gitfile read virtual
ignore files; --info/--infofile display scoped virtual file comments.
-J emits JSON; -X XML; -H HTML. -i removes branches/formatting whitespace.
--fromfile reads path lists; --fromtabfile reads tab-indented lists. A dot operand
reads stdin. --fflinks parses " -> " link targets. -o writes a virtual file.
-R with -L generates 00Tree.html pages at each depth boundary.
--hintro/--houtro read custom HTML; --nolinks omits HTML links.
--hyperlink emits OSC 8 links; --scheme/--authority customize their URLs.
-C forces colors; -A ANSI branches; -S CP437 branches. -q replaces unprintable
characters; -N preserves them; -Q quotes names; -F appends file type indicators.
-p/-u/-g show permissions and virtual owners; -s/-h/--si show sizes.
-D/--timefmt show modification times using virtual TZ/locale (default UTC/C).
--du totals the selected tree within depth/filter limits, including directories.
Unavailable metadata is ? in text and null in JSON; owners use numeric IDs
(root for ID 0), without host account lookups. --metafirst precedes branches.
Unsupported options are rejected before VFS I/O.
`;
