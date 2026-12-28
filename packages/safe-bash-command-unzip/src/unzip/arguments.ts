import { UsageError } from "safe-bash-contracts/diagnostics";
import { zipEnvironmentArguments } from "safe-bash-zip-engine/zip/environment";
import { getCommandArguments,readBytes,type ByteSource,type CommandContext } from "safe-bash-contracts";
import { shellValueByteLength,shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { byteLength,decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { checkPath,fail,text,type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";

export const unzipUsage = "usage: unzip [-l|-v] [-C] [-u|-f] [-p|-c] [-t] [-z] [-q[q]] [-o] [-n]\n             [-j] [-a[a]|-b] [-L[L]] [-D[D]] [-B] [-T] [-U[U]] [-X] [-d DIR]\n             ARCHIVE [FILES...] [-x PATTERNS...]\n       unzip -Z [-12smlvhtTzC] ARCHIVE [FILES...] [-x PATTERNS...]";

export type ZipInfoFormat = "1" | "2" | "s" | "m" | "l" | "v" | "none";

export function parseArguments(context: Pick<CommandContext, "args" | "argumentValues" | "env">, limits: ArchiveLimits) {
  const zipinfoMode = context.args[0]?.startsWith("-Z");
  const expanded = zipEnvironmentArguments({
    ZIPOPT: (zipinfoMode ? context.env.ZIPINFO : context.env.UNZIP) ?? "",
    ZIP_OPTS: (zipinfoMode ? context.env.ZIPINFOOPT : context.env.UNZIPOPT) ?? "",
  }, context.args, limits);
  // Keep dispatch ahead of defaults and the original CLI token (including -Zl).
  const args = zipinfoMode && expanded !== context.args ? ["-Z", ...expanded] : expanded;
  const prefixLength = args.length - context.args.length;
  const rawArguments = context.argumentValues ? getCommandArguments(context) : undefined;
  const passwordArguments = new Set<number>();
  let bytes = 0;
  for (const argument of args) {
    bytes += byteLength(argument) + 1;
    if (bytes > limits.maxArgumentBytes) fail("argument byte limit exceeded");
    if (argument.includes("\0")) fail("NUL in argument");
  }
  if (context.argumentValues) {
    const argumentsValue = getCommandArguments(context);
    let rawBytes = 0;
    for (const value of argumentsValue.values) {
      const size = shellValueByteLength(value) + 1;
      if (size > limits.maxArgumentBytes - rawBytes) fail("argument byte limit exceeded");
      rawBytes += size;
    }
  }
  let list = false;
  let verbose = false;
  let caseInsensitive = false;
  let update = false;
  let freshen = false;
  let excluding = false;
  const exclusions: string[] = [];
  let zipinfo = false;
  let zipinfoFormat: ZipInfoFormat | undefined;
  let zipinfoHeader: boolean | undefined;
  let zipinfoTotals: boolean | undefined;
  let zipinfoComment = false;
  let zipinfoTime = false;
  let help = false;
  let archiveComment = false;
  let test = false;
  let quiet = 0;
  let password: Uint8Array | undefined;
  let pipe = false;
  let pipeHeaders = false;
  let overwrite = false;
  let neverOverwrite = false;
  let junkPaths = false;
  let textMode = 0;
  let lowercase = 0;
  let skipTimes = 0;
  let backup = false;
  let timestamp = false;
  let unicode = 0;
  let ownership = false;
  let destination: string | undefined;
  let archive: string | undefined;
  let ended = false;
  const patterns: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (!ended && argument === "--") { ended = true; continue; }
    if (!ended && argument.startsWith("-") && argument !== "-") {
      let negative = 0;
      for (let offset = 1; offset < argument.length; offset++) {
        const flag = argument[offset];
        if (flag === "-") { negative++; continue; }
        const enabled = negative === 0;
        if (flag === "P") {
          const attached = offset + 1 < argument.length;
          const value = argument.slice(offset + 1) || args[++index];
          if (value === undefined) throw new UsageError("password option requires a value");
          passwordArguments.add(index - prefixLength);
          const raw = index >= prefixLength ? rawArguments?.bytes(index - prefixLength) : undefined;
          password = raw ? new Uint8Array(raw.subarray(attached ? offset + 1 : 0)) : encodeBytes(value);
          break;
        } else if (flag === "Z" && (index === 0 || zipinfoMode && index === prefixLength) && offset === 1) zipinfo = true;
        else if (zipinfo && (flag === "1" || flag === "2" || flag === "s" || flag === "m" || flag === "l" || flag === "v")) zipinfoFormat = enabled ? flag : "s";
        else if (zipinfo && flag === "h") { zipinfoHeader = enabled; if (enabled) zipinfoFormat ??= "none"; }
        else if (zipinfo && flag === "t") { zipinfoTotals = enabled; if (enabled) zipinfoFormat ??= "none"; }
        else if (zipinfo && flag === "z") zipinfoComment = enabled;
        else if (zipinfo && flag === "T") zipinfoTime = enabled;
        else if (flag === "h") help = enabled;
        else if (flag === "z") archiveComment = enabled;
        else if (flag === "t") test = enabled;
        else if (flag === "q") quiet = Math.max(0, quiet + (negative ? -negative : 1));
        else if (flag === "l") list = enabled;
        else if (flag === "v") { list = enabled; verbose = enabled; }
        else if (flag === "C") caseInsensitive = enabled;
        else if (flag === "u") { update = enabled; freshen = false; }
        else if (flag === "f") { update = enabled; freshen = enabled; }
        else if (flag === "x") {
          excluding = true;
          if (argument.length > offset + 1) exclusions.push(argument.slice(offset + 1));
          break;
        }
        else if (flag === "p") pipe = enabled;
        else if (flag === "c") pipeHeaders = enabled;
        else if (flag === "o") overwrite = enabled;
        else if (flag === "n") neverOverwrite = enabled;
        else if (flag === "j") junkPaths = enabled;
        else if (flag === "a") textMode = Math.max(0, Math.min(2, textMode + (negative ? -negative : 1)));
        else if (flag === "b") textMode = 0;
        else if (flag === "L") lowercase = Math.max(0, lowercase + (negative ? -negative : 1));
        else if (flag === "D") skipTimes = Math.max(0, skipTimes + (negative ? -negative : 1));
        else if (flag === "B") backup = enabled;
        else if (flag === "T") timestamp = enabled;
        else if (flag === "U") unicode = Math.max(0, unicode + (negative ? -negative : 1));
        else if (flag === "X") ownership = enabled;
        else if (flag === "d") {
          if (destination !== undefined) throw new UsageError("-d may only be specified once");
          destination = argument.slice(offset + 1) || args[++index];
          if (!destination) throw new UsageError("must specify directory to which to extract with -d option");
          checkPath(destination, limits);
          break;
        } else throw new UsageError(`unsupported option: -${flag}`);
        negative = 0;
      }
    } else if (archive === undefined) archive = argument;
    else (excluding ? exclusions : patterns).push(argument);
  }
  if (rawArguments) for (const [index, value] of rawArguments.values.entries()) {
    if (!passwordArguments.has(index)) text(shellValueBytes(value));
  }
  pipeHeaders = pipeHeaders && !pipe;
  pipe = pipe || pipeHeaders;
  if (zipinfo && (list || test || pipe || archiveComment || overwrite || neverOverwrite || junkPaths || update || destination !== undefined || password !== undefined)) throw new UsageError("zipinfo mode cannot be combined with extraction or test options");
  if (help || archive === undefined && (verbose || zipinfo)) return { information: verbose ? "version" : zipinfo ? "zipinfo" : "help" } as const;
  if (archive === undefined) throw new UsageError(unzipUsage);
  checkPath(archive, limits);
  zipinfoFormat ??= "s";
  if (zipinfoFormat === "none" && (patterns.length || exclusions.length)) zipinfoFormat = "s";
  if (zipinfoFormat === "1") zipinfoHeader = zipinfoTotals = zipinfoComment = false;
  else if ((zipinfoFormat === "s" || zipinfoFormat === "m" || zipinfoFormat === "l") && !patterns.length && !exclusions.length) {
    zipinfoHeader ??= true;
    zipinfoTotals ??= true;
  } else if (zipinfoFormat === "v") { zipinfoHeader ??= true; zipinfoComment = true; }
  zipinfoHeader ??= false;
  zipinfoTotals ??= false;
  if (archiveComment && (list || test || pipe || overwrite || destination !== undefined)) throw new UsageError("archive comment mode cannot be combined with extraction, listing or test options");
  if (test && (list || pipe || destination !== undefined)) throw new UsageError("unzip test mode cannot be combined with listing, pipe or destination");
  if (timestamp && (list || test || pipe || zipinfo || archiveComment || destination !== undefined)) throw new UsageError("archive timestamp mode cannot be combined with other operations");
  return { textMode, lowercase, skipTimes, backup, timestamp, unicode, ownership, test, quiet, password, zipinfo, zipinfoFormat, zipinfoHeader, zipinfoTotals, zipinfoComment, zipinfoTime, archiveComment, list: list && !pipe, verbose, caseInsensitive, update, freshen, exclusions, pipe, pipeHeaders, overwrite, neverOverwrite, junkPaths, destination, archive, patterns };
}

export class Answers {
  private readonly iterator: AsyncIterator<Uint8Array>;
  private chunk = new Uint8Array();
  private offset = 0;
  private bytes = 0;
  private pulls = 0;
  constructor(source: ByteSource, private readonly limits: ArchiveLimits, private readonly signal: AbortSignal) {
    this.iterator = readBytes(source, signal)[Symbol.asyncIterator]();
  }
  async read(maximum = 9): Promise<string | undefined> {
    const answer: number[] = [];
    while (answer.length < maximum) {
      this.signal.throwIfAborted();
      if (this.offset === this.chunk.length) {
        if (++this.pulls > this.limits.maxPatternSteps) fail("overwrite input work limit exceeded");
        if (this.pulls % 64 === 0) await yieldTurn(this.signal);
        const next = await this.iterator.next();
        if (next.done) break;
        if (next.value.length > this.limits.maxFilesFromBytes - this.bytes) fail("overwrite input byte limit exceeded");
        this.bytes += next.value.length;
        this.chunk = Uint8Array.from(next.value);
        this.offset = 0;
        if (!this.chunk.length) continue;
      }
      const byte = this.chunk[this.offset++]!;
      answer.push(byte);
      if (byte === 10) break;
    }
    return answer.length ? decodeBytes(encodeBytes(answer), "utf8") : undefined;
  }
  async close(): Promise<void> { await this.iterator.return?.(); }
}
