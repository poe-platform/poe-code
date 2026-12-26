import { BytePath } from "@poe-code/safe-fs/contracts";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { RustHash, type HashAlgorithm, type ChecksumAlgorithm as Algorithm } from "./hash.js";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { quoteBytes } from "safe-bash-byte-codec-engine/quote";
import { bytesToHex, encodeBytes, latin1Bytes, latin1Text } from "safe-bash-io-engine/byte-encoding";
import { FsError, getCommandArguments, readBytes, type ByteSource, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { codeOf, define, diagnostic, encoder, options, output, pathOf, UsageError, value } from "safe-bash-io-engine/internal";
import { ByteInputBudget } from "safe-bash-byte-input-engine/index";

export { RustHash, createHasher, createHmac, hmac } from "./hash.js";

const blockBytes = 64 * 1024;
const maxLength = (1n << 64n) - 1n;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const hashes = ["sha512", "sha384", "sha256", "sha224", "sha1", "md5", "sm3"];
const numericAlgorithms = new Set<Algorithm>(["crc", "crc32b", "bsd", "sysv"]);
interface IncrementalHash {
  update(bytes: Uint8Array): void;
  digest(): Uint8Array;
  destroy(): void;
}

export function createHash(algorithm: HashAlgorithm, bits = 512): IncrementalHash {
  return new RustHash(algorithm, bits);
}
type ReportMode = "normal" | "quiet" | "status" | "warn";

interface Settings {
  operands: string[];
  binary: boolean;
  check: boolean;
  zero: boolean;
  tag: boolean;
  strict: boolean;
  ignoreMissing: boolean;
  report: ReportMode;
  encoding?: "raw" | "base64";
  length?: number;
  label?: string;
}

interface InputState { stdinUsed: boolean; budget: ByteInputBudget }
interface ReadProgress { hasData: boolean }
interface Digest { hex: string; length: bigint }
interface ManifestFormat { reversed?: boolean }
interface Entry { digest: string; filename: string | BytePath; algorithm: Algorithm; bits?: number }

function parseCksum(args: readonly string[], onOperand?: (index: number) => void): { algorithm: Algorithm; settings: Settings } {
  let report: ReportMode = "normal";
  let lastTag: boolean | undefined;
  const parsed = options(args, "a:l:bczw", { length: "l", check: "c", warn: "w", quiet: false, status: false, strict: false, "ignore-missing": false, algorithm: "a", binary: "b", tag: false, zero: "z", untagged: false, raw: false, base64: false },
    false, onOperand, undefined, key => {
      if (key === "quiet" || key === "status") report = key;
      if (key === "w") report = "warn";
      if (key === "tag") lastTag = true;
      if (key === "untagged") lastTag = false;
    });
  let algorithm = value(parsed, "a") ?? "crc";
  if (!["crc", "bsd", "sysv", "crc32b", "blake2b", "sha2", "sha3", ...hashes].includes(algorithm)) throw new UsageError(`unsupported checksum algorithm '${algorithm}'`);
  const requestedLength = value(parsed, "l");
  const check = parsed.flags.has("c");
  const length = requestedLength === undefined ? 0 : Number(requestedLength);
  if (requestedLength !== undefined && (!requestedLength.length || ![...requestedLength].every(c => c >= "0" && c <= "9") || !Number.isSafeInteger(length))) throw new UsageError(`invalid length '${requestedLength}'`);
  const family = algorithm === "sha2" || algorithm === "sha3";
  if (family && !(check && requestedLength === undefined && algorithm === "sha3") && ![224, 256, 384, 512].includes(length)) throw new UsageError(`${algorithm} requires --length 224, 256, 384 or 512`);
  if (length && (family ? ![224, 256, 384, 512].includes(length) : algorithm === "blake2b" ? length > 512 || length % 8 !== 0 : true)) throw new UsageError(`invalid length '${requestedLength}' for ${algorithm}`);
  const bits = length || 512;
  if (algorithm === "sha2") algorithm = `sha${bits}`;
  const label = algorithm === "blake2b" ? `BLAKE2b${bits === 512 ? "" : `-${bits}`}` : algorithm === "sha3" ? `SHA3-${bits}` : algorithm.toUpperCase();
  if (parsed.flags.has("raw") && (numericAlgorithms.has(algorithm as Algorithm) || ["tag", "untagged", "base64", "z"].some(flag => parsed.flags.has(flag)))) {
    throw new UsageError("--raw requires a hash algorithm and cannot be combined with --tag, --untagged, --base64 or --zero");
  }
  if (check && numericAlgorithms.has(algorithm as Algorithm) && algorithm !== "crc") throw new UsageError(`verification is not supported for '${algorithm}'`);
  if (!check && (report !== "normal" || parsed.flags.has("strict") || parsed.flags.has("ignore-missing"))) throw new UsageError("verification options require --check");
  if (check && ["b", "z", "tag", "raw", "base64"].some(flag => parsed.flags.has(flag))) throw new UsageError("output options are not supported with --check");
  return { algorithm: algorithm as Algorithm, settings: {
    length: bits, label,
    operands: parsed.operands, binary: parsed.flags.has("b"), check,
    zero: parsed.flags.has("z"), tag: lastTag ?? true,
    strict: parsed.flags.has("strict"), ignoreMissing: parsed.flags.has("ignore-missing"), report,
    ...(parsed.flags.has("raw") ? { encoding: "raw" as const } : parsed.flags.has("base64") ? { encoding: "base64" as const } : {}),
  } };
}

function parse(args: readonly string[], algorithm: Algorithm, posixlyCorrect = false, onOperand?: (index: number) => void): Settings {
  const settings: Settings = { operands: [], binary: false, check: false, zero: false, tag: false, strict: false, ignoreMissing: false, report: "normal" };
  if (algorithm === "crc") {
    const parsed = options(args, "z", { zero: "z" }, false, onOperand);
    settings.operands = parsed.operands;
    settings.zero = parsed.flags.has("z");
    return settings;
  }
  const aliases: Readonly<Record<string, string>> = {
    binary: "b", text: "t", check: "c", zero: "z", warn: "w", tag: "tag",
    quiet: "quiet", status: "status", strict: "strict", "ignore-missing": "ignore-missing",
  };
  let ended = false;
  let explicitMode = false;
  const checkOnly = new Set<string>();
  for (const [index, argument] of args.entries()) {
    if (ended || argument === "-" || !argument.startsWith("-")) {
      settings.operands.push(argument);
      onOperand?.(index);
      if (posixlyCorrect) ended = true;
      continue;
    }
    if (argument === "--") { ended = true; continue; }
    let keys: string[];
    if (argument.startsWith("--")) {
      const name = argument.slice(2).split("=", 1)[0]!;
      const matches = Object.keys(aliases).filter(option => option.startsWith(name));
      if (!Object.hasOwn(aliases, name) && matches.length > 1) throw new UsageError(`option '${argument}' is ambiguous`);
      const option = Object.hasOwn(aliases, name) ? name : matches.length === 1 ? matches[0]! : undefined;
      if (option !== undefined && argument.includes("=")) throw new UsageError(`option '--${name}' doesn't allow an argument`);
      keys = [option === undefined ? "" : aliases[option]!];
    } else keys = [...argument.slice(1)];
    for (const key of keys) {
      switch (key) {
        case "b": settings.binary = true; explicitMode = true; break;
        case "t": settings.binary = false; explicitMode = true; break;
        case "c": settings.check = true; break;
        case "z": settings.zero = true; break;
        case "tag": settings.tag = true; settings.binary = true; break;
        case "w": settings.report = "warn"; checkOnly.add("warn"); break;
        case "quiet": case "status": settings.report = key; checkOnly.add(key); break;
        case "strict": settings.strict = true; checkOnly.add(key); break;
        case "ignore-missing": settings.ignoreMissing = true; checkOnly.add(key); break;
        default: throw new UsageError(argument.startsWith("--") ? `unrecognized option '${argument}'` : `invalid option -- '${key}'`);
      }
    }
  }
  if (settings.tag && !settings.binary) throw new UsageError("--tag does not support --text mode");
  if (settings.check && settings.zero) throw new UsageError("the --zero option is not supported when verifying checksums");
  if (settings.tag && settings.check) throw new UsageError("the --tag option is meaningless when verifying checksums");
  if (settings.check && explicitMode) throw new UsageError("the --binary and --text options are meaningless when verifying checksums");
  if (!settings.check) for (const option of ["ignore-missing", "status", "warn", "quiet", "strict"]) {
    if (checkOnly.has(option)) throw new UsageError(`the --${option} option is meaningful only when verifying checksums`);
  }
  return settings;
}

function validateFilename(filename: string): void {
  const bytes = encoder.encode(filename);
  if (!filename || filename.includes("\0") || utf8.decode(bytes) !== filename) throw new FsError("EINVAL", { message: "filename must be nonempty, NUL-free, valid Unicode" });
}

async function* source(context: CommandContext, filename: string | BytePath, state: InputState): AsyncGenerator<Uint8Array> {
  state.budget.assertOpen(context.signal);
  if (typeof filename === "string") validateFilename(filename);
  if (filename === "-") {
    if (state.stdinUsed) return;
    state.stdinUsed = true;
    yield* state.budget.read(context.stdin, context.signal);
    return;
  }
  let path: string | BytePath;
  if (typeof filename === "string") path = pathOf(context, filename);
  else {
    const bytes = filename.bytes();
    if (bytes[0] === 47) path = filename;
    else {
      const prefix = encoder.encode(pathOf(context, ".") + "/");
      const absolute = new Uint8Array(prefix.length + bytes.length);
      absolute.set(prefix);
      absolute.set(bytes, prefix.length);
      path = new BytePath(absolute);
    }
  }
  yield* state.budget.read(readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: blockBytes }), context.signal);
}

async function* blocks(input: ByteSource, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  let work = 0;
  let pulls = 0;
  for await (const chunk of readBytes(input, signal)) {
    pulls++;
    for (let offset = 0; offset < chunk.length; offset += blockBytes) {
      signal.throwIfAborted();
      const block = chunk.subarray(offset, offset + blockBytes);
      yield block;
      work += block.length;
      if (work >= blockBytes) {
        await yieldTurn();
        signal.throwIfAborted();
        work = 0;
        pulls = 0;
      }
    }
    if (pulls >= 256) {
      await yieldTurn();
      signal.throwIfAborted();
      pulls = 0;
    }
  }
  signal.throwIfAborted();
}

function finishDigest(hash: RustHash, algorithm: Algorithm): string {
  const bytes = hash.digest();
  if (!numericAlgorithms.has(algorithm)) return bytesToHex(bytes);
  const value = String(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0));
  return algorithm === "bsd" ? value.padStart(5, "0") : value;
}

export async function digest(input: ByteSource, algorithm: Algorithm, signal: AbortSignal, progress?: ReadProgress, bits = 512): Promise<Digest> {
  const hash = new RustHash(algorithm, bits);
  let length = 0n;
  try {
    for await (const block of blocks(input, signal)) {
      if (progress) progress.hasData = true;
      length += BigInt(block.length);
      if (length > maxLength) throw new FsError("EFBIG", { message: "checksum input exceeds 2^64-1 bytes" });
      hash.update(block);
    }
    return { hex: finishDigest(hash, algorithm), length };
  } finally { hash.destroy(); }
}

function escaped(filename: string): { prefix: string; name: string } {
  return /[\\\n\r]/u.test(filename)
    ? { prefix: "\\", name: filename.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r") }
    : { prefix: "", name: filename };
}

async function* manifestLines(input: ByteSource, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(4096);
  let size = 0;
  for await (const block of blocks(input, signal)) {
    let start = 0;
    for (let offset = 0; offset <= block.length; offset++) {
      if (offset !== block.length && block[offset] !== 10) continue;
      const added = offset - start;
      if (size + added > buffer.length) {
        let nextLength = buffer.length;
        while (nextLength < size + added) nextLength *= 2;
        const next = new Uint8Array(nextLength);
        next.set(buffer.subarray(0, size));
        buffer = next;
      }
      buffer.set(block.subarray(start, offset), size);
      size += added;
      if (offset < block.length) { yield buffer.subarray(0, size); size = 0; }
      start = offset + 1;
    }
  }
  if (size) yield buffer.subarray(0, size);
}

function parseEntry(bytes: Uint8Array, algorithm: Algorithm, allowBase64: boolean, format: ManifestFormat): Entry | "skip" | undefined {
  let line = latin1Text(bytes);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (line === "" || line.startsWith("#")) return "skip";
  while (line.startsWith(" ") || line.startsWith("\t")) line = line.slice(1);
  const escapedName = line.startsWith("\\");
  if (escapedName) line = line.slice(1);
  const hashBits = { sha512: 512, sha384: 384, sha256: 256, sha224: 224, sha1: 160, md5: 128, sm3: 256 };
  let bits: number | undefined;
  let encoded: string;
  let filename: string;
  const opening = line.indexOf("(");
  const closing = line.lastIndexOf(")");
  const rawLabel = opening < 0 ? "" : line.slice(0, opening);
  const label = rawLabel.endsWith(" ") ? rawLabel.slice(0, -1) : rawLabel;
  let taggedAlgorithm: HashAlgorithm | undefined;
  if (label === "BLAKE2b" || label.startsWith("BLAKE2b-")) {
    taggedAlgorithm = "blake2b";
    const size = label === "BLAKE2b" ? "512" : label.slice(8);
    if (!size.length || ![...size].every(c => c >= "0" && c <= "9")) return undefined;
    bits = Number(size);
    if (bits < 8 || bits > 512 || bits % 8 !== 0) return undefined;
  } else if (label.startsWith("SHA3-")) {
    taggedAlgorithm = "sha3";
    const size = label.slice(5);
    if (!["224", "256", "384", "512"].includes(size)) return undefined;
    bits = Number(size);
  } else {
    taggedAlgorithm = (Object.keys(hashBits) as (keyof typeof hashBits)[]).find(candidate => label === candidate.toUpperCase());
    if (taggedAlgorithm) bits = hashBits[taggedAlgorithm];
  }
  if (taggedAlgorithm) {
    if (algorithm !== "crc" && algorithm !== taggedAlgorithm) return undefined;
    algorithm = taggedAlgorithm;
    if (closing <= opening) return undefined;
    let suffix = line.slice(closing + 1);
    while (suffix.startsWith(" ") || suffix.startsWith("\t")) suffix = suffix.slice(1);
    if (!suffix.startsWith("=")) return undefined;
    encoded = suffix.slice(1);
    while (encoded.startsWith(" ") || encoded.startsWith("\t")) encoded = encoded.slice(1);
    filename = line.slice(opening + 1, closing);
  } else {
    if (algorithm === "crc" || numericAlgorithms.has(algorithm)) return undefined;
    const separator = [...line].findIndex(c => c === " " || c === "\t");
    if (separator < 0) return undefined;
    encoded = line.slice(0, separator);
    filename = line.slice(separator + 1);
    if (algorithm !== "blake2b" && algorithm !== "sha3") bits = hashBits[algorithm as keyof typeof hashBits];
  }
  // Require canonical encodings and the size declared by the tag. Never let
  // digest text select a different SHA3 or BLAKE2b variant than the label.
  if (!encoded.length || encoded.length > 128) return undefined;
  let hex: string;
  if (encoded.length % 2 === 0 && [...encoded].every(c => "0123456789abcdefABCDEF".includes(c)) && (bits === undefined || encoded.length * 4 === bits)) {
    hex = encoded.toLowerCase();
  } else {
    if (!allowBase64) return undefined;
    let decoded: string;
    try { decoded = atob(encoded); } catch { return undefined; }
    if (btoa(decoded) !== encoded) return undefined;
    hex = bytesToHex(Uint8Array.from(decoded, c => c.charCodeAt(0)));
  }
  const digestBits = hex.length * 4;
  if (bits !== undefined && digestBits !== bits) return undefined;
  if (algorithm === "blake2b" && (digestBits < 8 || digestBits > 512)) return undefined;
  if (algorithm === "sha3" && ![224, 256, 384, 512].includes(digestBits)) return undefined;
  if (!taggedAlgorithm) {
    // GNU selects one untagged format per invocation, after validating the digest.
    if (filename.length === 1 || (filename[0] !== " " && filename[0] !== "*")) {
      if (format.reversed === false) return undefined;
      format.reversed = true;
    } else if (format.reversed !== true) {
      format.reversed = false;
      filename = filename.slice(1);
    }
  }
  if (escapedName) {
    let decoded = "";
    for (let index = 0; index < filename.length; index++) {
      const character = filename[index]!;
      if (character !== "\\") { decoded += character; continue; }
      const escape = filename[++index];
      if (escape === "n") decoded += "\n";
      else if (escape === "r") decoded += "\r";
      else if (escape === "\\") decoded += "\\";
      else return undefined;
    }
    filename = decoded;
  }
  if (!filename || filename.includes("\0")) return undefined;
  const raw = latin1Bytes(filename);
  let path: string | BytePath;
  try { path = utf8.decode(raw); } catch { path = new BytePath(raw); }
  return { digest: hex, filename: path, algorithm, bits: digestBits };
}

function quoteFilename(filename: string | BytePath): string {
  if (typeof filename !== "string") return utf8.decode(quoteBytes(filename.bytes(), "filename"));
  // GNU quotef uses shell escaping and also quotes colons in diagnostic operands.
  return !filename || filename === "{" || filename === "}" || filename.startsWith("#") || filename.startsWith("~")
    || [...filename].some(character => character < " " || character >= "\x7f" || " !\"$&'()*:;<=>?[\\^`|".includes(character))
    ? quoteShellOperand(filename) : filename;
}

async function readDiagnostic(context: CommandContext, error: unknown, filename: string | BytePath): Promise<void> {
  const reason = codeOf(error) === "ENOENT" ? "No such file or directory" : codeOf(error) === "EISDIR" ? "Is a directory" : undefined;
  await diagnostic(context, reason === undefined ? error : new PublicDiagnostic(`${quoteFilename(filename)}: ${reason}`));
}

async function report(context: CommandContext, filename: string | BytePath, status: string): Promise<void> {
  const display = escaped(typeof filename === "string" ? filename : latin1Text(filename.bytes()));
  const text = `${display.prefix}${display.name}: ${status}\n`;
  await output(context, typeof filename === "string" ? text : latin1Bytes(text));
}

async function verify(context: CommandContext, manifest: string | BytePath, algorithm: Algorithm, settings: Settings, state: InputState, format: ManifestFormat): Promise<boolean> {
  let malformed = 0;
  let mismatched = 0;
  let failures = 0;
  let valid = false;
  let matched = false;
  let lineNumber = 0;
  const display = quoteFilename(manifest === "-" ? "standard input" : manifest);
  for await (const line of manifestLines(source(context, manifest, state), context.signal)) {
    if (++lineNumber > Number.MAX_SAFE_INTEGER) throw new FsError("EFBIG", { message: "too many manifest lines" });
    const entry = parseEntry(line, algorithm, context.command === "cksum", format);
    if (entry === "skip") continue;
    if (!entry || (manifest === "-" && entry.filename === "-")) {
      malformed++;
      if (settings.report === "warn") await diagnostic(context, new PublicDiagnostic(`${display}: ${lineNumber}: improperly formatted ${settings.label ?? algorithm.toUpperCase()} checksum line`));
      continue;
    }
    valid = true;
    let actual: Digest;
    const progress: ReadProgress = { hasData: false };
    try { actual = await digest(source(context, entry.filename, state), entry.algorithm, context.signal, progress, entry.bits ?? settings.length ?? 512); }
    catch (error) {
      state.budget.assertOpen(context.signal);
      if (settings.ignoreMissing && entry.filename !== "-" && !progress.hasData && codeOf(error) === "ENOENT") continue;
      failures++;
      await readDiagnostic(context, error, entry.filename);
      if (settings.report !== "status") await report(context, entry.filename, "FAILED open or read");
      continue;
    }
    const match = actual.hex === entry.digest;
    if (match) matched = true;
    else mismatched++;
    if (settings.report !== "status" && (!match || settings.report !== "quiet")) await report(context, entry.filename, match ? "OK" : "FAILED");
  }
  if (!valid) await diagnostic(context, new PublicDiagnostic(`${display}: no properly formatted checksum lines found`));
  else if (settings.report !== "status") {
    if (malformed) await diagnostic(context, new PublicDiagnostic(`WARNING: ${malformed} ${malformed === 1 ? "line is" : "lines are"} improperly formatted`));
    if (failures) await diagnostic(context, new PublicDiagnostic(`WARNING: ${failures} listed file${failures === 1 ? "" : "s"} could not be read`));
    if (mismatched) await diagnostic(context, new PublicDiagnostic(`WARNING: ${mismatched} computed checksum${mismatched === 1 ? "" : "s"} did NOT match`));
    if (settings.ignoreMissing && !matched) await diagnostic(context, new PublicDiagnostic(`${display}: no file was verified`));
  }
  return valid && matched && !failures && !mismatched && (!settings.strict || !malformed);
}

export function command(name: string, algorithm: Algorithm, maxInputBytes: number, maxArgumentBytes = Infinity): CommandDefinition {
  return define(name, async context => {
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    context.registerCleanup?.(() => fs.destroy());
    context = { ...context, fs };
    try {
    const arguments_ = getCommandArguments(context);
    if (maxArgumentBytes !== Infinity) {
      let argumentBytes = 0;
      for (let index = 0; index < arguments_.args.length; index++) {
        const bytes = shellValueByteLength(arguments_.values[index]!);
        if (bytes > maxArgumentBytes - argumentBytes) throw new FsError("EFBIG", { message: "checksum argument limit exceeded" });
        argumentBytes += bytes;
      }
    }
    const operandIndices: number[] = [];
    const onOperand = (index: number) => { operandIndices.push(index); };
    let selected;
    try { selected = name === "cksum" ? parseCksum(context.args, onOperand) : { algorithm, settings: parse(context.args, algorithm, context.env.POSIXLY_CORRECT !== undefined, onOperand) }; }
    catch (error) {
      if (error instanceof UsageError) throw new UsageError(`${error.message}\nTry '${name} --help' for more information.`);
      throw error;
    }
    const selectedAlgorithm = selected.algorithm;
    const settings = selected.settings;
    const state: InputState = { stdinUsed: false, budget: new ByteInputBudget(maxInputBytes, context.inputBudget) };
    const format: ManifestFormat = {};
    let failed = false;
    for (const [index, operand] of (settings.operands.length ? settings.operands : ["-"]).entries()) {
      await yieldTurn(context.signal);
      context.signal.throwIfAborted();
      let filename: string | BytePath = operand;
      const argumentIndex = operandIndices[index];
      if (argumentIndex !== undefined && typeof arguments_.values[argumentIndex] !== "string") {
        const bytes = arguments_.bytes(argumentIndex)!;
        try { filename = utf8.decode(bytes); } catch { filename = new BytePath(bytes); }
      }
      if (settings.check) {
        try { if (!await verify(context, filename, selectedAlgorithm, settings, state, format)) failed = true; }
        catch (error) { state.budget.assertOpen(context.signal); await readDiagnostic(context, error, filename); failed = true; }
        continue;
      }
      let result: Digest;
      try { result = await digest(source(context, filename, state), selectedAlgorithm, context.signal, undefined, settings.length); }
      catch (error) { state.budget.assertOpen(context.signal); await readDiagnostic(context, error, filename); failed = true; continue; }
      const delimiter = settings.zero ? "\0" : "\n";
      const filenameText = typeof filename === "string" ? filename : latin1Text(filename.bytes());
      let text: string;
      if (numericAlgorithms.has(selectedAlgorithm)) {
        const size = selectedAlgorithm === "bsd" ? (result.length + 1023n) / 1024n : selectedAlgorithm === "sysv" ? (result.length + 511n) / 512n : result.length;
        const count = selectedAlgorithm === "bsd" ? String(size).padStart(5, " ") : String(size);
        text = `${result.hex} ${count}${settings.operands.length ? ` ${filenameText}` : ""}${delimiter}`;
      }
      else {
        if (settings.encoding === "raw") {
          await output(context, encodeBytes(result.hex, "hex"));
          continue;
        }
        const encoded = settings.encoding === "base64"
          ? btoa(String.fromCharCode(...encodeBytes(result.hex, "hex"))) : result.hex;
        const display = settings.zero ? { prefix: "", name: filenameText } : escaped(filenameText);
        text = settings.tag
          ? `${display.prefix}${settings.label ?? selectedAlgorithm.toUpperCase()} (${display.name}) = ${encoded}${delimiter}`
          : `${display.prefix}${encoded} ${settings.binary ? "*" : " "}${display.name}${delimiter}`;
      }
      await output(context, typeof filename === "string" ? text : latin1Bytes(text));
    }
    return { exitCode: failed ? 1 : 0 };
    } finally { await fs.destroy(); }
  }, 1, 1);
}
function digestSync(bytes: Uint8Array, algorithm: Algorithm, bits = 512): Digest {
  const hash = new RustHash(algorithm, bits);
  try {
    hash.update(bytes);
    return { hex: finishDigest(hash, algorithm), length: BigInt(bytes.byteLength) };
  } finally { hash.destroy(); }
}

export function evalSyncChecksum(
  name: string,
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (p: string) => Uint8Array | undefined,
  fileOperandName?: string,
): string | undefined {
  if (inBytes && inBytes.byteLength > 16384) return undefined;
  const baseAlg: Algorithm | undefined =
    name === "cksum" ? "crc" :
    name === "md5sum" ? "md5" :
    name === "sha1sum" ? "sha1" :
    name === "sha224sum" ? "sha224" :
    name === "sha256sum" ? "sha256" :
    name === "sha384sum" ? "sha384" :
    name === "sha512sum" ? "sha512" : undefined;
  if (!baseAlg) return undefined;
  let selectedAlgorithm: Algorithm;
  let settings: Settings;
  try {
    const effectiveArgs = fileOperandName !== undefined ? [...opArgs, fileOperandName] : opArgs;
    const selected = name === "cksum" ? parseCksum(effectiveArgs) : { algorithm: baseAlg, settings: parse(effectiveArgs, baseAlg) };
    selectedAlgorithm = selected.algorithm;
    settings = selected.settings;
  } catch {
    return undefined;
  }
  // A file-backed call supplies file bytes, not the command's inherited stdin.
  if (fileOperandName !== undefined && settings.operands.includes("-")) return undefined;
  if (settings.encoding === "raw") return undefined;
  let stdinUsed = false;
  const getBytes = (filename: string): Uint8Array | undefined => {
    try { validateFilename(filename); } catch { return undefined; }
    if (filename === "-") {
      if (inBytes === undefined) return undefined;
      if (stdinUsed) return new Uint8Array(0);
      stdinUsed = true;
      return inBytes;
    }
    if (fileOperandName !== undefined && filename === fileOperandName && settings.operands.length === 1) {
      return inBytes;
    }
    if (!readFileSync) return undefined;
    return readFileSync(filename);
  };
  let out = "";
  const format: ManifestFormat = {};
  const files = settings.operands.length ? settings.operands : ["-"];
  for (const filename of files) {
    const fileBytes = getBytes(filename);
    if (!fileBytes || fileBytes.byteLength > 16384) return undefined;
    if (settings.check) {
      let text: string;
      try { text = utf8.decode(fileBytes); } catch { return undefined; }
      const rawLines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : (text.length ? text.split("\n") : []);
      let valid = 0;
      let matched = 0;
      for (const rawLine of rawLines) {
        const parsedEntry = parseEntry(encoder.encode(rawLine), selectedAlgorithm, name === "cksum", format);
        if (parsedEntry === "skip") continue;
        if (!parsedEntry || typeof parsedEntry.filename !== "string" || (filename === "-" && parsedEntry.filename === "-")) return undefined;
        valid++;
        const targetBytes = getBytes(parsedEntry.filename);
        if (!targetBytes) {
          if (settings.ignoreMissing) continue;
          return undefined;
        }
        if (targetBytes.byteLength > 16384) return undefined;
        const actual = digestSync(targetBytes, parsedEntry.algorithm, parsedEntry.bits);
        if (actual.hex !== parsedEntry.digest) return undefined;
        matched++;
        if (settings.report !== "status" && settings.report !== "quiet") {
          const disp = escaped(parsedEntry.filename);
          out += `${disp.prefix}${disp.name}: OK\n`;
        }
      }
      if (!valid || !matched) return undefined;
      continue;
    }
    const result = digestSync(fileBytes, selectedAlgorithm, settings.length);
    const delimiter = settings.zero ? "\0" : "\n";
    if (numericAlgorithms.has(selectedAlgorithm)) {
      const size = selectedAlgorithm === "bsd" ? (result.length + 1023n) / 1024n : selectedAlgorithm === "sysv" ? (result.length + 511n) / 512n : result.length;
      const count = selectedAlgorithm === "bsd" ? String(size).padStart(5, " ") : String(size);
      out += `${result.hex} ${count}${settings.operands.length ? ` ${filename}` : ""}${delimiter}`;
    } else {
      const encoded = settings.encoding === "base64"
        ? btoa(String.fromCharCode(...encodeBytes(result.hex, "hex")))
        : result.hex;
      const display = settings.zero ? { prefix: "", name: filename } : escaped(filename);
      out += settings.tag
        ? `${display.prefix}${settings.label ?? selectedAlgorithm.toUpperCase()} (${display.name}) = ${encoded}${delimiter}`
        : `${display.prefix}${encoded} ${settings.binary ? "*" : " "}${display.name}${delimiter}`;
    }
  }
  return out;
}
