import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { scopeFuseFileSystem } from "@poe-code/safe-fs/core";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { editInPlace,prepareInPlace } from "./inplace.js";
import { FsError,getCommandArguments,writeBytes,writeText,type CommandContext,type CommandDefinition } from "safe-bash-contracts";
import { openFileOutput, type FileOutput } from "safe-bash-contracts/filesystem-output";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { decodeBytes,encodeBytes,latin1Text,writeEncodedBytes } from "safe-bash-io-engine/byte-encoding";
import { assertPathRequirements,requiredFileInput,sedRequirements } from "safe-bash-io-engine/commands/search/requirements";
import { Budget,ProgramError,byteString,bytes,command,input,lineRecordBatches,readProgram,virtualPath,type LineRecordBatch,type RecordLine,type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { BytePattern as Pattern,trySubstitutePairSync,trySubstitutePairToBufferSync,trySubstituteSync } from "safe-bash-regex-engine/text/regex";
import { decodeByteText,encodeByteText } from "safe-bash-regex-engine/text/byte-text";

type Address = { kind: "number"; number: number } | { kind: "step"; first: number; step: number } | { kind: "plus"; count: number } | { kind: "tilde"; count: number } | { kind: "last" } | { kind: "regex"; pattern: Pattern | undefined; display?: string };
interface Instruction {
  kind: string;
  display?: string;
  first?: Address;
  second?: Address;
  negate: boolean;
  jump?: number;
  text?: string;
  file?: string;
  pattern?: Pattern;
  replacement?: string;
  replacementGroupCount?: number;
  global?: boolean;
  occurrence?: number;
  print?: boolean;
  evaluate?: boolean;
  printBeforeEvaluation?: boolean;
  status?: number;
  listWidth?: number;
  translation?: Map<string, string>;
}

interface SedFile {
  readonly output: FileOutput;
  unterminated: boolean;
  pending: string[];
  length: number;
}

interface OutputState {
  inputFailed: boolean;
  stdoutUnterminated: boolean;
  readonly files: Map<string, SedFile>;
  readonly streams: Map<string, { sink: CommandContext["stdout"]; unterminated: boolean }>;
  readonly unbuffered: boolean;
  readonly debug?: CommandContext["stdout"];
  flushStdout?: () => Promise<void> | undefined;
}

async function flushFile(file: SedFile): Promise<void> {
  const pending = file.pending;
  file.pending = [];
  file.length = 0;
  await file.output.writeRecords(pending.map(bytes));
}

interface CachedSedProgram {
  readonly program: readonly Instruction[];
  readonly steps: number;
  readonly outputFiles: readonly string[];
  readonly readFiles: readonly string[];
}
const sedProgramCache = new Map<string, CachedSedProgram>();
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);

function normalizeEscapes(source: string, mode: "regex" | "replacement" | "text" = "regex", posix = false): string {
  let result = "";
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!;
    if (character !== "\\" || index + 1 === source.length) { result += character; continue; }
    const escaped = source[++index]!;
    if (posix && mode === "replacement" && "LUluE".includes(escaped)) { result += escaped; continue; }
    let decoded: string;
    if (escaped === "c" && index + 1 < source.length) {
      let code = source.charCodeAt(++index);
      if (code >= 97 && code <= 122) code -= 32;
      decoded = String.fromCharCode(code ^ 64);
    } else if (escaped === "x" || escaped === "o" || escaped === "d") {
      const radix = escaped === "x" ? 16 : escaped === "o" ? 8 : 10;
      const alphabet = "0123456789abcdef".slice(0, radix);
      let digits = "";
      while (digits.length < (radix === 16 ? 2 : 3) && index + 1 < source.length && alphabet.includes(source[index + 1]!.toLowerCase())) digits += source[++index];
      decoded = digits ? String.fromCharCode(parseInt(digits, radix) & 255) : escaped;
    } else if (mode === "text") {
      const control = "afnrtv".indexOf(escaped);
      decoded = control < 0 ? escaped : "\x07\f\n\r\t\v"[control]!;
    } else {
      result += `\\${escaped}`;
      continue;
    }
    // Numeric replacement escapes produce literals, never backreferences or & expansions.
    if (mode === "replacement" && (decoded === "\\" || decoded === "&")) result += "\\";
    result += decoded;
  }
  return result;
}

function debugText(value: string, budget: Budget, regex = false): string {
  let result = "";
  const escapes: Record<string, string> = { "\x07": "a", "\f": "f", "\r": "r", "\t": "t", "\v": "v", "\n": "n", "\\": "\\" };
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    budget.step();
    if (regex && character === "\\" && index + 1 < value.length) {
      const escaped = value[index + 1]!;
      // GNU displays control escapes once, but doubles each literal backslash.
      if ("afnrtv\\".includes(escaped)) {
        budget.step();
        index++;
        result = budget.check(result + (escaped === "\\" ? "\\\\\\\\" : `\\${escaped}`));
        continue;
      }
    }
    const code = character.charCodeAt(0);
    result = budget.check(result + (regex && character === "/" ? "\\/" : escapes[character] !== undefined ? `\\${escapes[character]}` : code >= 32 && code < 127 ? character : `\\o${code.toString(8).padStart(3, "0")}`));
  }
  return result;
}

function debugAddress(address: Address | undefined): string {
  if (!address) return "";
  if (address.kind === "number") return String(address.number);
  if (address.kind === "step") return `${address.first}~${address.step}`;
  if (address.kind === "plus") return `+${address.count}`;
  if (address.kind === "tilde") return `~${address.count}`;
  if (address.kind === "last") return "$";
  return address.display!;
}

function debugCommand(instruction: Instruction): string {
  const addresses = debugAddress(instruction.first) + (instruction.second ? `,${debugAddress(instruction.second)}` : "");
  return `${addresses}${instruction.negate ? "!" : ""}${addresses ? " " : ""}${instruction.display ?? instruction.kind}`;
}

async function parse(source: string, extended: boolean, separator: string, maxProgramInstructions: number, budget: Budget, unicode: boolean, posix: boolean, collate: string | undefined, debug: boolean): Promise<Instruction[]> {
  const result: Instruction[] = [];
  const groups: number[] = [];
  const labels = new Map<string, number>();
  let offset = 0;
  const horizontal = () => { while (source[offset] === " " || source[offset] === "\t" || source[offset] === "\r") offset++; };
  const delimited = (delimiter: string, regex = false): string => {
    let text = "";
    let bracket = false;
    let first = 0;
    let special = "";
    while (offset < source.length) {
      const character = source[offset++]!;
      if (character === delimiter && !bracket) return text;
      if (character === "\\") {
        if (bracket && source[offset] !== delimiter && source[offset] !== "\n") {
          text += "\\";
          first = 0;
          continue;
        }
        const next = source[offset++];
        if (next === undefined) break;
        text += (posix && regex && !bracket && ((!extended && "+?|".includes(next)) || "bB<>wWsS`'".includes(next))) || next === "\n"
          || (!bracket && next === delimiter && (regex ? (!extended && "()|+?{}".includes(next)) || "ntrfva".includes(next) : (next === "n" || next === "t" || (next >= "0" && next <= "9"))))
          ? next : `\\${next}`;
        if (bracket) first = 0;
      } else {
        if (character === "\n") throw new ProgramError("unterminated delimited expression");
        if (regex) {
          if (!bracket && character === "[") { bracket = true; first = 2; }
          else if (bracket) {
            if (special) {
              if (character === special && source[offset] === "]") {
                text += character + source[offset++]!;
                special = "";
                continue;
              }
            } else if (character === "[" && [":", ".", "="].includes(source[offset] ?? "")) {
              special = source[offset++]!;
              text += character + special;
              first = 0;
              continue;
            } else if (character === "]" && !first) bracket = false;
            first = first === 2 && character === "^" ? 1 : 0;
          }
        }
        text += character;
      }
    }
    throw new ProgramError(bracket ? "unterminated bracket expression" : "unterminated delimited expression");
  };
  const address = async (): Promise<Address | undefined> => {
    horizontal();
    const number = /^[0-9]+/u.exec(source.slice(offset));
    if (number) {
      offset += number[0].length;
      const value = Number(number[0]);
      if (!Number.isSafeInteger(value)) throw new ProgramError("sed line address exceeds safe integer range");
      if (source[offset] === "~" && !posix) {
        offset++;
        const stepMatch = /^[0-9]+/u.exec(source.slice(offset));
        if (!stepMatch) throw new ProgramError("invalid step address");
        offset += stepMatch[0].length;
        const step = Number(stepMatch[0]);
        if (!Number.isSafeInteger(step)) throw new ProgramError("sed line address exceeds safe integer range");
        return { kind: "step", first: value, step };
      }
      return { kind: "number", number: value };
    }
    if (source[offset] === "$") { offset++; return { kind: "last" }; }
    let delimiter: string | undefined;
    if (source[offset] === "/") delimiter = source[offset++];
    else if (source[offset] === "\\" && source[offset + 1] && source[offset + 1] !== "\n") { offset++; delimiter = source[offset++]; }
    if (delimiter !== undefined) {
      const pattern = normalizeEscapes(delimited(delimiter, true));
      let ignoreCase = false, multiline = false;
      while (!posix && (source[offset] === "I" || source[offset] === "M")) {
        if (source[offset++] === "I") ignoreCase = true;
        else multiline = true;
      }
      if (!pattern && (ignoreCase || multiline)) throw new ProgramError("flags on an empty regex are not supported");
      const compiled = pattern ? new Pattern(pattern, extended, ignoreCase, "sed", multiline ? (separator === "\0" ? "mz" : "m") : "", {}, false, collate) : undefined;
      if (compiled) await compiled.prepare(budget);
      return { kind: "regex", pattern: compiled, ...(debug ? { display: `/${debugText(pattern, budget, true)}/${ignoreCase ? "I" : ""}${multiline ? "M" : ""}` } : {}) };
    }
    return undefined;
  };
  const label = (): string => {
    horizontal();
    const start = offset;
    while (offset < source.length && ![" ", "\t", ";", "\n", "}"].includes(source[offset]!)) offset++;
    return source.slice(start, offset);
  };
  const textArgument = (terminator: string): string => {
    horizontal();
    if (posix && source[offset] !== "\\") throw new ProgramError("text command requires a backslash in POSIX mode");
    if (source[offset] === "\\") {
      offset++;
      if (offset === source.length) return "";
      if (source[offset] === "\n") offset++;
    }
    const start = offset;
    while (offset < source.length && source[offset] !== "\n") {
      const character = source[offset++]!;
      if (character === "\\" && offset < source.length) offset++;
    }
    return normalizeEscapes(source.slice(start, offset), "text") + terminator;
  };
  const fileArgument = (): string => {
    horizontal();
    const start = offset;
    while (offset < source.length && source[offset] !== "\n") offset++;
    const file = decodeBytes(encodeBytes(source.slice(start, offset), "latin1"), "utf8");
    if (!file || file.includes("\0")) throw new ProgramError("file command requires a nonempty filename without NUL");
    return file;
  };
  while (offset < source.length) {
    horizontal();
    if (source[offset] === ";" || source[offset] === "\n") { offset++; continue; }
    if (source[offset] === "#") { while (offset < source.length && source[offset] !== "\n") offset++; continue; }
    if (offset === source.length) break;
    if (result.length >= maxProgramInstructions) throw new ProgramError("program instruction limit exceeded");
    const first = await address();
    horizontal();
    let second: Address | undefined;
    if (source[offset] === ",") {
      offset++;
      horizontal();
      if (!posix && (source[offset] === "+" || source[offset] === "~")) {
        const relKind = source[offset]!;
        const relMatch = /^[0-9]+/u.exec(source.slice(offset + 1));
        if (relMatch) {
          offset += 1 + relMatch[0].length;
          const count = Number(relMatch[0]);
          if (!Number.isSafeInteger(count)) throw new ProgramError("sed line address exceeds safe integer range");
          second = { kind: relKind === "+" ? "plus" : "tilde", count };
        }
      }
      if (!second) second = await address();
      if (!first || !second) throw new ProgramError("invalid address range");
    }
    if (first?.kind === "number" && first.number === 0 && second?.kind !== "regex" || second?.kind === "number" && second.number === 0) throw new ProgramError("zero address requires a 0,/regex/ range");
    horizontal();
    const negate = source[offset] === "!";
    if (negate) { offset++; horizontal(); }
    const kind = source[offset++];
    if (kind === undefined) throw new ProgramError("missing sed command");
    if (posix) {
      if ("QTzFRWve".includes(kind)) throw new ProgramError(`unsupported sed command '${kind}' in POSIX mode`);
      if (first?.kind === "number" && first.number === 0) throw new ProgramError("zero address is not allowed in POSIX mode");
      if (second && "ail=r".includes(kind)) throw new ProgramError(`'${kind}' accepts at most one address in POSIX mode`);
    }
    const instruction: Instruction = { kind, negate, ...(first ? { first } : {}), ...(second ? { second } : {}) };
    if (kind === "{") { groups.push(result.length); result.push(instruction); continue; }
    if (kind === "}") {
      if (first || negate) throw new ProgramError("closing group cannot have an address");
      const start = groups.pop();
      if (start === undefined) throw new ProgramError("unmatched '}'");
      result[start]!.jump = result.length + 1;
    } else if (kind === "s") {
      const delimiter = source[offset++];
      if (!delimiter || delimiter === "\\" || delimiter === "\n") throw new ProgramError("invalid substitution delimiter");
      const pattern = normalizeEscapes(delimited(delimiter, true));
      instruction.replacement = normalizeEscapes(delimited(delimiter), "replacement", posix);
      instruction.replacementGroupCount = 0;
      for (let index = 0; index < instruction.replacement.length; index++) {
        if (instruction.replacement[index] !== "\\") continue;
        const escaped = instruction.replacement[++index];
        if (escaped !== undefined && escaped >= "1" && escaped <= "9") {
          instruction.replacementGroupCount = Math.max(instruction.replacementGroupCount, Number(escaped));
        }
      }
      let ignoreCase = false, multiline = false;
      while (offset < source.length && ![";", "\n", "}", " ", "\t", "#"].includes(source[offset]!)) {
        const flag = source[offset++]!;
        if (flag === "g" && !instruction.global) instruction.global = true;
        else if (flag === "p" && !instruction.print) {
          instruction.print = true;
          instruction.printBeforeEvaluation = !instruction.evaluate;
        }
        else if (!posix && flag === "e") instruction.evaluate = true;
        else if (!posix && (flag === "M" || flag === "m")) multiline = true;
        else if (!posix && (flag === "i" || flag === "I") && !ignoreCase) ignoreCase = true;
        else if (flag === "w" && instruction.file === undefined) { instruction.file = fileArgument(); break; }
        else if (/^[1-9]$/u.test(flag) && instruction.occurrence === undefined) {
          const rest = /^[0-9]*/u.exec(source.slice(offset))![0]; offset += rest.length;
          instruction.occurrence = Number(flag + rest);
          if (!Number.isSafeInteger(instruction.occurrence)) throw new ProgramError("invalid substitution occurrence");
        } else throw new ProgramError(`unsupported substitution flag '${flag}'`);
      }
      if (!pattern && (ignoreCase || multiline)) throw new ProgramError("flags on an empty regex are not supported");
      if (pattern) {
        instruction.pattern = new Pattern(pattern, extended, ignoreCase, "sed", multiline ? (separator === "\0" ? "mz" : "m") : "", {}, false, collate);
        if (instruction.replacementGroupCount > instruction.pattern.groupCount) throw new ProgramError("replacement references an undefined capture group");
        await instruction.pattern.prepare(budget);
      }
      if (debug) instruction.display = `s/${debugText(pattern, budget, true)}/${instruction.replacement}/${ignoreCase ? "i" : ""}${multiline ? "m" : ""}${instruction.global ? "g" : ""}${instruction.evaluate ? "e" : ""}${instruction.print ? "p" : ""}${instruction.occurrence ?? ""}${instruction.file === undefined ? "" : `w${instruction.file}`}`;
    } else if (kind === "r" || kind === "R" || kind === "w" || kind === "W") {
      instruction.file = fileArgument();
    } else if (kind === "v") {
      const version = label() || "4.0";
      const supported = "4.9";
      let comparison = 0;
      for (let index = 0; !comparison && (index < version.length || index < supported.length);) {
        const required = version[index] ?? "", current = supported[index] ?? "";
        if (required >= "0" && required <= "9" && current >= "0" && current <= "9") {
          // GNU orders zero-prefixed runs below the nonzero runs in 4.9.
          if (required === "0") { comparison = -1; break; }
          let requiredEnd = index + 1, currentEnd = index + 1;
          while (version.charCodeAt(requiredEnd) >= 48 && version.charCodeAt(requiredEnd) <= 57) requiredEnd++;
          while (supported.charCodeAt(currentEnd) >= 48 && supported.charCodeAt(currentEnd) <= 57) currentEnd++;
          comparison = requiredEnd - currentEnd;
          if (!comparison) {
            const requiredRun = version.slice(index, requiredEnd), currentRun = supported.slice(index, currentEnd);
            comparison = requiredRun === currentRun ? 0 : requiredRun < currentRun ? -1 : 1;
          }
          index = requiredEnd;
        } else {
          comparison = required === current ? 0 : required < current ? -1 : 1;
          index++;
        }
      }
      if (comparison > 0) throw new ProgramError("expected newer version of sed");
    } else if (kind === "e") {
      horizontal();
      let text = "";
      while (offset < source.length && source[offset] !== "\n") {
        const character = source[offset++]!;
        text += character;
        if (character === "\\" && offset < source.length) text += source[offset++];
      }
      instruction.text = normalizeEscapes(text, "text");
    } else if (kind === "a" || kind === "i" || kind === "c") instruction.text = textArgument(kind === "a" ? "\n" : separator);
    else if (kind === "b" || kind === "t" || kind === "T" || kind === ":") {
      instruction.text = label();
      if (first && kind === ":") throw new ProgramError("labels cannot have addresses");
      if (kind === ":") {
        if (!instruction.text || labels.has(instruction.text)) throw new ProgramError("empty or duplicate branch label");
        labels.set(instruction.text, result.length);
      }
    } else if (kind === "l") {
      horizontal();
      if (!posix && source.charCodeAt(offset) >= 48 && source.charCodeAt(offset) <= 57) {
        let width = 0;
        do {
          width = (width * 10 + source.charCodeAt(offset++) - 48) >>> 0;
        } while (source.charCodeAt(offset) >= 48 && source.charCodeAt(offset) <= 57);
        if (width !== 0xffffffff) instruction.listWidth = width;
      }
    } else if (kind === "q" || kind === "Q") {
      if (second) throw new ProgramError("quit accepts at most one address");
      horizontal();
      if (!posix && source.charCodeAt(offset) >= 48 && source.charCodeAt(offset) <= 57) {
        let status = 0;
        do {
          status = (status * 10 + source.charCodeAt(offset++) - 48) | 0;
        } while (source.charCodeAt(offset) >= 48 && source.charCodeAt(offset) <= 57);
        if (status !== -1) instruction.status = status;
      }
    } else if (kind === "y") {
      const delimiter = source[offset++];
      if (!delimiter || delimiter === "\\" || delimiter === "\n") throw new ProgramError("invalid translation delimiter");
      const decode = (text: string) => text.replace(/\\(.)/gsu, (_whole, escaped: string) => escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped);
      const fromBytes = decode(delimited(delimiter));
      const toBytes = decode(delimited(delimiter));
      const from = [...(unicode ? decodeByteText(fromBytes).text : fromBytes)];
      const to = [...(unicode ? decodeByteText(toBytes).text : toBytes)];
      if (from.length !== to.length) throw new ProgramError("translation sets have different lengths");
      instruction.translation = new Map(from.map((character, index) => [character, unicode ? encodeByteText(to[index]!) : to[index]!]));
    } else if (!"pdDPhHgGxnN=lzF".includes(kind)) throw new ProgramError(`unsupported sed command '${kind}'`);
    if (debug && !instruction.display) {
      if (instruction.file !== undefined) instruction.display = `${kind}${kind === "r" || kind === "R" ? " " : ""}${byteString(instruction.file)}`;
      else if (kind === "a" || kind === "i" || kind === "c") instruction.display = `${kind}\\${instruction.text ? instruction.text.slice(0, -1) + "\n" : ""}`;
      else if (kind === "e") instruction.display = `e ${instruction.text}${instruction.text ? "\n" : ""}`;
      else if (kind === ":") instruction.display = `:${instruction.text}`;
      else if (kind === "b" || kind === "t" || kind === "T") instruction.display = kind + (instruction.text ? ` ${instruction.text}` : "");
      else if (instruction.status !== undefined || instruction.listWidth !== undefined) instruction.display = `${kind} ${instruction.status ?? instruction.listWidth}`;
      else if (instruction.translation) instruction.display = `y/${[...instruction.translation.keys()].join("")}/${[...instruction.translation.values()].join("")}/`;
      if (instruction.display) budget.check(instruction.display);
    }
    result.push(instruction);
    if (":btT".includes(kind)) continue;
    horizontal();
    if (offset < source.length && ![";", "\n", "}", "#"].includes(source[offset]!)) throw new ProgramError(`unexpected text after '${kind}' command`);
  }
  if (groups.length) throw new ProgramError("unclosed sed group");
  for (const instruction of result) if (["b", "t", "T"].includes(instruction.kind)) {
    const target = instruction.text ? labels.get(instruction.text) : result.length;
    if (target === undefined) throw new PublicDiagnostic(`can't find label for jump to \`${instruction.text}'`);
    instruction.jump = target;
  }
  return result;
}

async function* nullRecords(context: CommandContext, files: readonly string[], budget: Budget): AsyncGenerator<RecordLine> {
  const names = files.length ? files : ["-"];
  for (let fileIndex = 0; fileIndex < names.length; fileIndex++) {
    const file = names[fileIndex]!;
    let pending = "";
    for await (const chunk of input(context, file)) {
      budget.step();
      let start = 0;
      while (start < chunk.byteLength) {
        const end = chunk.indexOf(0, start);
        const stop = end < 0 ? chunk.byteLength : end;
        if (pending.length + stop - start > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
        pending += decodeBytes(encodeBytes(chunk.subarray(start, stop)), "latin1");
        if (end < 0) break;
        yield { text: pending, terminated: true, file, fileIndex };
        pending = "";
        start = end + 1;
      }
    }
    if (pending) yield { text: pending, terminated: false, file, fileIndex };
  }
}


async function* inputRecords<T extends { fileIndex: number }>(
  context: CommandContext, files: readonly string[], budget: Budget, outputState: OutputState,
  records: (context: CommandContext, files: readonly string[], budget: Budget) => AsyncGenerator<T>,
): AsyncGenerator<T> {
  const names = files.length ? files : ["-"];
  for (const [fileIndex, file] of names.entries()) {
    try {
      for await (const record of records(context, [file], budget)) {
        record.fileIndex = fileIndex;
        yield record;
      }
    } catch (error) {
      if (file === "-" || !(error instanceof FsError) || error.code !== "ENOENT") throw error;
      outputState.inputFailed = true;
      await writeText(context.stderr, `sed: can't read ${file}: No such file or directory\n`);
    }
  }
}


async function execute(program: readonly Instruction[], context: CommandContext, files: readonly string[], quiet: boolean, budget: Budget, separator: string, outputState: OutputState, lineLength: number, posix: boolean, inPlaceFile?: string): Promise<{ status: number; quit: boolean }> {
  await outputState.flushStdout?.();
  const useBatches = separator !== "\0";
  const batchSource = useBatches ? inputRecords(context, files, budget, outputState, lineRecordBatches) : undefined;
  const singleSource = useBatches ? undefined : inputRecords(context, files, budget, outputState, nullRecords);
  let currentBatch: LineRecordBatch | undefined;
  let currentBatchLen = 0;
  let batchIndex = 0;
  const sharedBatchRecord: { text: string; terminated: boolean; file: string; fileIndex: number } = {
    text: "",
    terminated: true,
    file: "",
    fileIndex: 0,
  };
  const fillFromBatch = (
    batch: LineRecordBatch,
    idx: number,
    target: { text: string; terminated: boolean; file: string; fileIndex: number },
  ): RecordLine => {
    if (idx < batch.ends.length) {
      const start = idx === 0 ? 0 : batch.ends[idx - 1]! + 1;
      const end = batch.ends[idx]!;
      const slice = batch.text.slice(start, end);
      target.text = idx === 0 && batch.firstLinePrefix ? batch.firstLinePrefix + slice : slice;
      target.terminated = true;
    } else {
      target.text = batch.trailingText!;
      target.terminated = false;
    }
    target.file = batch.file;
    target.fileIndex = batch.fileIndex;
    return target;
  };
  let currentRecord: RecordLine | undefined;
  let followingRecord: RecordLine | null | undefined;
  if (batchSource) {
    const firstBatch = await batchSource.next();
    if (!firstBatch.done) {
      currentBatch = firstBatch.value;
      currentBatchLen = currentBatch.ends.length + (currentBatch.trailingText !== undefined ? 1 : 0);
      if (currentBatchLen > 0) {
        currentRecord = fillFromBatch(currentBatch, 0, sharedBatchRecord);
        batchIndex = 1;
      }
    }
  } else {
    const first = await singleSource!.next();
    if (!first.done) currentRecord = first.value;
  }
  const peekNextRecord = async (): Promise<RecordLine | undefined> => {
    if (followingRecord !== undefined) return followingRecord ?? undefined;
    if (batchSource) {
      if (currentBatch && batchIndex < currentBatchLen) {
        followingRecord = fillFromBatch(currentBatch, batchIndex, { text: "", terminated: true, file: "", fileIndex: 0 });
        return followingRecord;
      }
      const nextBatch = await batchSource.next();
      if (nextBatch.done) {
        followingRecord = null;
        return undefined;
      }
      currentBatch = nextBatch.value;
      currentBatchLen = currentBatch.ends.length + (currentBatch.trailingText !== undefined ? 1 : 0);
      if (currentBatchLen === 0) {
        followingRecord = null;
        return undefined;
      }
      batchIndex = 0;
      followingRecord = fillFromBatch(currentBatch, 0, { text: "", terminated: true, file: "", fileIndex: 0 });
      return followingRecord;
    }
    const next = await singleSource!.next();
    followingRecord = next.done ? null : next.value;
    return followingRecord ?? undefined;
  };
  const readNextRecord = async (): Promise<RecordLine | undefined> => {
    if (followingRecord !== undefined) {
      const next = followingRecord ?? undefined;
      followingRecord = undefined;
      if (batchSource && next !== undefined && currentBatch && batchIndex < currentBatchLen) {
        batchIndex++;
      }
      return next;
    }
    if (batchSource) {
      if (currentBatch && batchIndex < currentBatchLen) {
        return fillFromBatch(currentBatch, batchIndex++, sharedBatchRecord);
      }
      const nextBatch = await batchSource.next();
      if (nextBatch.done) return undefined;
      currentBatch = nextBatch.value;
      currentBatchLen = currentBatch.ends.length + (currentBatch.trailingText !== undefined ? 1 : 0);
      if (currentBatchLen === 0) return undefined;
      batchIndex = 1;
      return fillFromBatch(currentBatch, 0, sharedBatchRecord);
    }
    const next = await singleSource!.next();
    return next.done ? undefined : next.value;
  };
  const single = program.length === 1 ? program[0] : undefined;
  const candidate = single?.kind === "s" && !single.first && !single.second && !single.negate
    && !single.print && !single.evaluate && !single.file && (single.occurrence ?? 1) === 1
    && single.replacement!.length <= 256 && !single.replacement!.includes("&") && !single.replacement!.includes("\\")
    && !outputState.debug && !Object.entries(budget.options).some(([key, value]) =>
      key.startsWith("max") && value !== undefined && value !== Infinity)
    ? single.pattern?.getLiteralMatchInfo() : undefined;
  // An ASCII literal cannot start inside a UTF-8 character. Keep finite limits
  // on the regex engine so its decoding, step charges and diagnostics are exact.
  const literal = candidate && candidate.value.length > 0 && !candidate.anchoredStart && !candidate.anchoredEnd
    && [...candidate.value].every(character => character.charCodeAt(0) < 128) ? candidate.value : undefined;
  let number = 0;
  let hold = "";
  let holdTerminated = true;
  const STDOUT_CAP = 65536;
  const STDOUT_FLUSH = outputState.unbuffered ? 1 : 60000;
  const stdoutSync = typeof (context.stdout as { writeSync?: unknown }).writeSync === "function"
    ? (context.stdout as unknown as { writeSync(chunk: Uint8Array): boolean | void })
    : undefined;
  let stdoutBuf: Uint8Array | undefined;
  let stdoutCapacity = 0;
  let stdoutLen = 0;
  const sepCode = separator.charCodeAt(0) & 0xff;
  const appendStdout = (text: string): void => {
    const tLen = text.length;
    if (tLen === 0) return;
    let capacity = stdoutCapacity;
    if (capacity === 0) capacity = Math.max(STDOUT_CAP, tLen + 1);
    else if (stdoutLen + tLen > capacity) capacity = Math.max(capacity * 2, stdoutLen + tLen + 1);
    if (!stdoutBuf || capacity !== stdoutCapacity) {
      const grown = new Uint8Array(capacity);
      if (stdoutBuf) grown.set(stdoutBuf.subarray(0, stdoutLen), 0);
      stdoutBuf = grown;
      stdoutCapacity = capacity;
    }
    writeEncodedBytes(stdoutBuf, text, stdoutLen, tLen, "latin1");
    stdoutLen += tLen;
  };
  const appendStdoutSep = (): void => {
    if (!stdoutBuf) {
      stdoutCapacity ||= STDOUT_CAP;
      stdoutBuf = new Uint8Array(stdoutCapacity);
    } else if (stdoutLen + 1 > stdoutBuf.length) {
      stdoutCapacity *= 2;
      const grown = new Uint8Array(stdoutCapacity);
      grown.set(stdoutBuf.subarray(0, stdoutLen), 0);
      stdoutBuf = grown;
    }
    stdoutBuf[stdoutLen++] = sepCode;
  };
  const flushStdout = (): Promise<void> | undefined => {
    if (stdoutLen > 0 && stdoutBuf) {
      const flushedLen = stdoutLen;
      const chunk = new Uint8Array(stdoutBuf.buffer, stdoutBuf.byteOffset, flushedLen);
      stdoutLen = 0;
      context.signal.throwIfAborted();
      if (!stdoutSync && flushedLen > STDOUT_CAP && flushedLen === stdoutCapacity) {
        // Transfer a full buffer without copying. Preserve its logical capacity
        // because fused substitutions can charge steps before a capacity miss.
        stdoutBuf = undefined;
        return writeBytes(context.stdout, chunk, context.signal);
      }
      if (stdoutSync && stdoutSync.writeSync(chunk.slice()) !== false) {
        return undefined;
      }
      return writeBytes(context.stdout, encodeBytes(chunk), context.signal);
    }
    return undefined;
  };
  outputState.flushStdout = flushStdout;
  const joinSpace = (left: string, right: string): string => {
    if (left.length + separator.length + right.length > budget.maxBufferBytes) throw new ProgramError("text buffer limit exceeded");
    return left + separator + right;
  };
  const emit = (text: string, terminated = true): Promise<void> | undefined => {
    if (outputState.stdoutUnterminated) appendStdoutSep();
    appendStdout(text);
    outputState.stdoutUnterminated = !terminated;
    if (!useBatches || stdoutLen >= STDOUT_FLUSH) return flushStdout();
    return undefined;
  };
  const trace = async (text: string): Promise<void> => {
    await flushStdout();
    await writeBytes(outputState.debug!, bytes(budget.check(text)), context.signal);
  };
  let debugDepth = 0;
  let lastPattern: Pattern | undefined;
  const active = new Map<number, number>();
  for (let pc = 0; pc < program.length; pc++) {
    const first = program[pc]!.first;
    if (first?.kind === "number" && first.number === 0) active.set(pc, 0);
  }
  const getPattern = (pattern: Pattern | undefined) => {
    if (pattern) lastPattern = pattern;
    if (!lastPattern) throw new ProgramError("no previous regular expression");
    return lastPattern;
  };
  const appended: { text?: string; file?: string }[] = [];
  let appendedSize = 0;
  const append = (item: { text?: string; file?: string }): void => {
    appendedSize += (item.text ?? item.file ?? "").length + 32;
    if (appendedSize > budget.maxBufferBytes) throw new ProgramError("append queue buffer limit exceeded");
    appended.push(item);
  };
  let record!: RecordLine;
  let pattern = "";
  let substituted = false;
  let deleted = false;
  let quit = false;
  let status = 0;
  const print = (): Promise<void> | undefined => {
    if (outputState.stdoutUnterminated) appendStdoutSep();
    appendStdout(pattern);
    if (record.terminated) appendStdoutSep();
    outputState.stdoutUnterminated = !record.terminated;
    if (!useBatches || stdoutLen >= STDOUT_FLUSH) return flushStdout();
    return undefined;
  };
  const flushSlow = async (printPattern: boolean): Promise<void> => {
    if (appended.length > 0) {
      await assertPathRequirements(context, sedRequirements, ["script-read"], appended.flatMap(item => item.file === undefined ? [] : [item.file]));
    }
    if (printPattern && !quiet && !deleted) {
      const p = print();
      if (p) await p;
    }
    if (outputState.stdoutUnterminated && (appended.length || quit)) {
      appendStdoutSep();
      if (stdoutLen >= STDOUT_FLUSH) await flushStdout();
      outputState.stdoutUnterminated = false;
    }
    for (const item of appended) {
      if (item.text !== undefined) {
        appendStdout(item.text);
        if (stdoutLen >= STDOUT_FLUSH) await flushStdout();
        continue;
      }
      await flushStdout();
      const path = virtualPath(context, item.file!);
      try {
        for await (const chunk of requiredFileInput(context, sedRequirements, "script-read", path, budget.maxBufferBytes)) {
          budget.step();
          const pendingCheck = budget.checkpointSync();
          if (pendingCheck) await pendingCheck;
          if (chunk.byteLength > budget.maxBufferBytes) throw new ProgramError("read buffer limit exceeded");
          await writeBytes(context.stdout, chunk, context.signal);
        }
      } catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof FsError) || !["ENOENT", "EACCES", "EPERM", "EISDIR", "ENOTDIR"].includes(error.code)) throw error;
      }
    }
    appended.length = 0;
    appendedSize = 0;
  };
  const flush = (printPattern = true): Promise<void> | undefined => {
    if (appended.length === 0 && !quit) {
      if (printPattern && !quiet && !deleted) return print();
      return undefined;
    }
    return flushSlow(printPattern);
  };
  const writeFile = async (file: string, value = pattern, terminated = record.terminated): Promise<void> => {
    if (stdoutLen > 0) await flushStdout();
    const stream = outputState.streams.get(file);
    if (stream) {
      const text = (stream.unterminated ? separator : "") + value + (terminated ? separator : "");
      stream.unterminated = !terminated;
      if (text.length) await writeBytes(stream.sink, bytes(text), context.signal);
      return;
    }
    const path = virtualPath(context, file);
    const state = outputState.files.get(path)!;
    const prefix = state.unterminated ? separator : "";
    const suffix = terminated ? separator : "";
    state.unterminated = !terminated;
    const text = prefix + value + suffix;
    if (!text.length) return;
    if (outputState.unbuffered) {
      await state.output.sink.write(bytes(text));
      return;
    }
    // GNU sed writes the pattern and separators separately into a 4 KiB file buffer.
    let tail = state.length;
    for (const size of [prefix.length, value.length, suffix.length]) {
      if (size) tail = tail && tail + size <= 4096 ? tail + size : (tail + size) % 4096;
    }
    if (state.length + text.length > tail) {
      const visible = text.length - tail;
      if (visible) state.pending.push(text.slice(0, visible));
      await flushFile(state);
      if (tail) state.pending.push(text.slice(visible));
    } else state.pending.push(text);
    state.length = tail;
  };
  const readLines = new Map<string, AsyncGenerator<string>>();
  async function* readScriptLines(file: string): AsyncGenerator<string> {
    let pending = "";
    try {
      // R retains a live handle: w/W can extend it between records. Once a read
      // returns EOF, this generator stays exhausted until separate-file reset.
      const path = virtualPath(context, file);
      const handle = await openFuseFile(context.fs, path, { flag: "r", signal: context.signal });
      try {
        let position = 0;
        while (true) {
          budget.step();
          await budget.checkpointSync();
          const size = Math.min(4096, budget.maxBufferBytes - position + 1);
          const chunk = await context.fs.read(handle.ino, handle.fh, BigInt(position), size, { signal: context.signal });
          context.signal.throwIfAborted();
          if (!(chunk instanceof Uint8Array) || chunk.length > size) throw new FsError("EIO", { syscall: "read", path });
          if (!chunk.length) break;
          context.inputBudget?.check(position + chunk.length);
          if (chunk.length > budget.maxBufferBytes - position) throw new FsError("EFBIG", { syscall: "read", path, message: "input file byte limit exceeded" });
          position += chunk.length;
          const text = decodeBytes(chunk, "latin1");
          let start = 0, end: number;
          while ((end = text.indexOf(separator, start)) >= 0) {
            yield budget.check(pending + text.slice(start, end + 1));
            pending = "";
            start = end + 1;
          }
          pending = budget.check(pending + text.slice(start));
        }
        if (pending) yield pending;
      } finally { await handle.release(); }
    } catch (error) {
      context.signal.throwIfAborted();
      if (!(error instanceof FsError) || !["ENOENT", "EACCES", "EPERM", "EISDIR", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  const evaluate = async (source: string, capture: boolean): Promise<string> => {
    if (!context.invoke) throw new ProgramError("execution requires virtual command invocation");
    await flushStdout();
    let output = "";
    await context.invoke("sh", ["-c", decodeBytes(bytes(source), "utf8")], {
      signal: context.signal, stdin: context.stdin, stderr: context.stderr,
      cwd: context.cwd, env: context.env,
      stdout: capture ? { async write(chunk) {
        context.signal.throwIfAborted();
        budget.step(chunk.byteLength);
        if (chunk.byteLength > budget.maxBufferBytes - output.length) throw new ProgramError("text buffer limit exceeded");
        output += decodeBytes(chunk, "latin1");
        await budget.checkpointSync();
      } } : context.stdout,
    });
    return output.endsWith(separator) ? output.slice(0, -1) : output;
  };
  const matches = (address: Address): boolean | Promise<boolean> => {
    if (address.kind === "number") return number === address.number;
    if (address.kind === "step") return address.step === 0 ? number === address.first : number >= address.first && (number - address.first) % address.step === 0;
    if (address.kind === "plus" || address.kind === "tilde") return false;
    if (address.kind === "last") {
      if (batchSource && batchIndex < currentBatchLen) return false;
      return peekNextRecord().then(next => next === undefined);
    }
    return getPattern(address.pattern).tryTestSync(pattern, budget);
  };
  try {
    while (currentRecord !== undefined) {
      budget.step(); number++;
      record = currentRecord;
      pattern = record.text;
      if (outputState.debug) await trace(`INPUT:   '${byteString(inPlaceFile ?? (record.file === "-" ? "STDIN" : record.file))}' line ${number}\nPATTERN: ${debugText(pattern, budget)}\n`);
      substituted = false;
      deleted = false;
      quit = false;
      status = 0;
      for (let pc = 0; pc < program.length;) {
        budget.step();
        const instruction = program[pc]!;
        if (outputState.debug && instruction.kind !== "v") {
          if (instruction.kind === "}") debugDepth = Math.max(0, debugDepth - 1);
          await trace(`COMMAND: ${"  ".repeat(debugDepth)}${debugCommand(instruction)}\n`);
          if (instruction.kind === "{") debugDepth++;
        }
        if (number === 1 || (number & 31) === 0 || instruction.kind === "b" || instruction.kind === "t" || instruction.kind === "T" || instruction.kind === "D") {
          const pendingCheck = budget.checkpointSync();
          if (pendingCheck) await pendingCheck;
        }
        let selected = true;
        let ending = false;
        if (instruction.first) {
          if (instruction.second) {
            if (active.has(pc)) {
              const startLine = active.get(pc)!;
              if (instruction.second.kind === "number" && number > instruction.second.number) selected = false;
              const endMatch = instruction.second.kind === "number" ? number >= instruction.second.number
                : instruction.second.kind === "plus" ? number >= startLine + instruction.second.count
                : instruction.second.kind === "tilde" ? (instruction.second.count === 0 || (number > startLine && number % instruction.second.count === 0))
                : matches(instruction.second);
              ending = endMatch instanceof Promise ? await endMatch : endMatch;
              if (ending) active.delete(pc);
            } else {
              const firstMatch = matches(instruction.first);
              selected = firstMatch instanceof Promise ? await firstMatch : firstMatch;
              if (selected) {
                ending = instruction.second.kind === "number" && number >= instruction.second.number
                  || (instruction.second.kind === "plus" || instruction.second.kind === "tilde") && instruction.second.count === 0
                  || instruction.second.kind === "last" && (await peekNextRecord()) === undefined;
                if (!ending) active.set(pc, number);
              }
            }
          } else {
            const firstMatch = matches(instruction.first);
            selected = firstMatch instanceof Promise ? await firstMatch : firstMatch;
          }
        }
        if (instruction.negate) selected = !selected;
        if (!selected) { pc = instruction.kind === "{" ? instruction.jump! - (outputState.debug ? 1 : 0) : pc + 1; continue; }
        switch (instruction.kind) {
          case "p": { const p = print(); if (p) await p; break; }
          case "P": {
            const end = pattern.indexOf(separator);
            const p = emit(end < 0 ? pattern + (record.terminated ? separator : "") : pattern.slice(0, end + 1), end >= 0 || record.terminated);
            if (p) await p;
            break;
          }
          case "=": { const p = emit(`${number}${separator}`); if (p) await p; break; }
          case "l": {
            const escapes: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v", "\\": "\\\\" };
            const width = instruction.listWidth ?? lineLength;
            let line = "";
            for (const character of pattern) {
              budget.step();
              const pending = budget.checkpointSync();
              if (pending) await pending;
              const byte = character.charCodeAt(0);
              const token = escapes[character] ?? (byte < 32 || byte >= 127 ? `\\${byte.toString(8).padStart(3, "0")}` : character);
              if (width > 0 && line.length + token.length >= width) { await emit(line + "\\" + separator); line = ""; }
              line = budget.check(line + token);
            }
            await emit(budget.check(line + "$") + separator);
            break;
          }
          case "d": deleted = true; pc = program.length; continue;
          case "D": {
            const end = pattern.indexOf(separator);
            if (end < 0) { deleted = true; pc = program.length; }
            else { pattern = pattern.slice(end + 1); pc = 0; if (outputState.debug) await trace(`PATTERN: ${debugText(pattern, budget)}\n`); }
            continue;
          }
          case "q": quit = true; status = (instruction.status ?? 0) & 255; pc = program.length; continue;
          case "Q": return { status: (instruction.status ?? 0) & 255, quit: true };
          case "z": pattern = ""; break;
          case "F": { const p = emit(`${inPlaceFile ?? record.file}${separator}`); if (p) await p; break; }
          case "a": append({ text: instruction.text! }); break;
          case "r": append({ file: instruction.file! }); break;
          case "R": {
            const file = instruction.file!;
            const path = virtualPath(context, file);
            let reader = readLines.get(path);
            if (!reader) { reader = readScriptLines(file); readLines.set(path, reader); }
            const next = await reader.next();
            if (!next.done) append({ text: next.value });
            break;
          }
          case "w": await writeFile(instruction.file!); break;
          case "W": {
            const end = pattern.indexOf(separator);
            await writeFile(instruction.file!, end < 0 ? pattern : pattern.slice(0, end), end >= 0 || record.terminated);
            break;
          }
          case "e":
            if (instruction.text) await evaluate(instruction.text, false);
            else pattern = await evaluate(pattern, true);
            break;
          case "i": await emit(instruction.text!); break;
          case "c":
            if (!instruction.second || ending || instruction.negate || (await peekNextRecord()) === undefined) await emit(instruction.text!);
            deleted = true; pc = program.length; continue;
          case "h": hold = pattern; holdTerminated = record.terminated; break;
          case "H": hold = joinSpace(hold, pattern); holdTerminated = record.terminated; break;
          case "g":
            pattern = hold;
            record = { ...record, terminated: holdTerminated };
            break;
          case "G":
            pattern = joinSpace(pattern, hold);
            record = { ...record, terminated: holdTerminated };
            break;
          case "x": {
            [pattern, hold] = [hold, pattern];
            const terminated = record.terminated;
            record = { ...record, terminated: holdTerminated };
            holdTerminated = terminated;
            break;
          }
          case "s": {
            if (literal !== undefined && pattern.length <= 4096) {
              const start = pattern.indexOf(literal);
              if (start >= 0) pattern = instruction.global
                ? pattern.split(literal).join(instruction.replacement!)
                : pattern.slice(0, start) + instruction.replacement! + pattern.slice(start + literal.length);
              break;
            }
            const expression = getPattern(instruction.pattern);
            if (instruction.replacementGroupCount! > expression.groupCount) throw new ProgramError("replacement references an undefined capture group");
            if (!outputState.debug && !instruction.first && !instruction.second && !instruction.negate && !instruction.print && !instruction.evaluate && !instruction.file && pc + 1 < program.length) {
              const nextInst = program[pc + 1]!;
              if (nextInst.kind === "s" && !nextInst.first && !nextInst.second && !nextInst.negate && !nextInst.print && !nextInst.evaluate && !nextInst.file && nextInst.pattern) {
                const nextExpr = nextInst.pattern;
                if (nextInst.replacementGroupCount! <= nextExpr.groupCount) {
                  const canPairAnchored = expression.getFastPrefixInfo()?.anchoredStart === true;
                  if (
                    canPairAnchored &&
                    pc === 0 &&
                    program.length === 2 &&
                    !quiet &&
                    !deleted &&
                    appended.length === 0 &&
                    record.terminated &&
                    !outputState.stdoutUnterminated
                  ) {
                    if (!stdoutBuf) {
                      stdoutCapacity ||= STDOUT_CAP;
                      stdoutBuf = new Uint8Array(stdoutCapacity);
                    }
                    const newPosOrPromise = trySubstitutePairToBufferSync(
                      pattern,
                      expression,
                      instruction.replacement!,
                      instruction.global ?? false,
                      instruction.occurrence ?? 1,
                      nextExpr,
                      nextInst.replacement!,
                      nextInst.global ?? false,
                      nextInst.occurrence ?? 1,
                      budget,
                      stdoutBuf,
                      stdoutLen,
                      sepCode,
                    );
                    const newPos = typeof newPosOrPromise === "number" ? newPosOrPromise : await newPosOrPromise;
                    if (newPos >= 0) {
                      lastPattern = nextExpr;
                      stdoutLen = newPos;
                      budget.step();
                      if (!useBatches || stdoutLen >= STDOUT_FLUSH) {
                        const p = flushStdout();
                        if (p) await p;
                      }
                      if (batchSource && currentBatch && followingRecord === undefined) {
                        const batchText = currentBatch.text;
                        const batchEnds = currentBatch.ends;
                        const endsLen = batchEnds.length;
                        const g1 = instruction.global ?? false;
                        const o1 = instruction.occurrence ?? 1;
                        const r1 = instruction.replacement!;
                        const g2 = nextInst.global ?? false;
                        const o2 = nextInst.occurrence ?? 1;
                        const r2 = nextInst.replacement!;
                        while (batchIndex < endsLen) {
                          if (batchIndex === 0 && currentBatch.firstLinePrefix) break;
                          const lStart = batchIndex === 0 ? 0 : batchEnds[batchIndex - 1]! + 1;
                          const lEnd = batchEnds[batchIndex]!;
                          if (!stdoutBuf) {
                            stdoutCapacity ||= STDOUT_CAP;
                            stdoutBuf = new Uint8Array(stdoutCapacity);
                          }
                          const nextPosOrPromise = trySubstitutePairToBufferSync(
                            batchText,
                            expression,
                            r1,
                            g1,
                            o1,
                            nextExpr,
                            r2,
                            g2,
                            o2,
                            budget,
                            stdoutBuf,
                            stdoutLen,
                            sepCode,
                            lStart,
                            lEnd,
                          );
                          const nextPos = typeof nextPosOrPromise === "number" ? nextPosOrPromise : await nextPosOrPromise;
                          if (nextPos < 0) break;
                          batchIndex++;
                          number++;
                          budget.step(3);
                          if ((number & 31) === 0) {
                            const pendingCheck = budget.checkpointSync();
                            if (pendingCheck) await pendingCheck;
                          }
                          stdoutLen = nextPos;
                          if (stdoutLen >= STDOUT_FLUSH) {
                            const p = flushStdout();
                            if (p) await p;
                          }
                        }
                      }
                      deleted = true;
                      pc += 2;
                      continue;
                    }
                  }
                  if (
                    !canPairAnchored &&
                    pc === 0 &&
                    program.length === 2 &&
                    !quiet &&
                    !deleted &&
                    appended.length === 0 &&
                    record.terminated &&
                    !outputState.stdoutUnterminated &&
                    expression.canFindSync() &&
                    nextExpr.canFindSync()
                  ) {
                    const g1 = instruction.global ?? false;
                    const o1 = instruction.occurrence ?? 1;
                    const r1 = instruction.replacement!;
                    const g2 = nextInst.global ?? false;
                    const o2 = nextInst.occurrence ?? 1;
                    const r2 = nextInst.replacement!;
                    const c1OrP = trySubstituteSync(pattern, expression, r1, budget, g1, o1);
                    const c1 = c1OrP instanceof Promise ? await c1OrP : c1OrP;
                    const c2OrP = trySubstituteSync(c1.text, nextExpr, r2, budget, g2, o2);
                    const c2 = c2OrP instanceof Promise ? await c2OrP : c2OrP;
                    lastPattern = nextExpr;
                    appendStdout(c2.text);
                    appendStdoutSep();
                    if (!useBatches || stdoutLen >= STDOUT_FLUSH) {
                      const p = flushStdout();
                      if (p) await p;
                    }
                    if (batchSource && currentBatch && followingRecord === undefined) {
                      const batchText = currentBatch.text;
                      const batchEnds = currentBatch.ends;
                      const endsLen = batchEnds.length;
                      while (batchIndex < endsLen) {
                        if (batchIndex === 0 && currentBatch.firstLinePrefix) break;
                        const lStart = batchIndex === 0 ? 0 : batchEnds[batchIndex - 1]! + 1;
                        const lEnd = batchEnds[batchIndex]!;
                        const lineStr = batchText.slice(lStart, lEnd);
                        const s1OrP = trySubstituteSync(lineStr, expression, r1, budget, g1, o1);
                        const s1 = s1OrP instanceof Promise ? await s1OrP : s1OrP;
                        const s2OrP = trySubstituteSync(s1.text, nextExpr, r2, budget, g2, o2);
                        const s2 = s2OrP instanceof Promise ? await s2OrP : s2OrP;
                        batchIndex++;
                        number++;
                        budget.step(3);
                        if ((number & 31) === 0) {
                          const pendingCheck = budget.checkpointSync();
                          if (pendingCheck) await pendingCheck;
                        }
                        appendStdout(s2.text);
                        appendStdoutSep();
                        if (stdoutLen >= STDOUT_FLUSH) {
                          const p = flushStdout();
                          if (p) await p;
                        }
                      }
                    }
                    deleted = true;
                    pc += 2;
                    continue;
                  }
                  const pairedOrPromise = !canPairAnchored ? undefined : trySubstitutePairSync(
                    pattern,
                    expression,
                    instruction.replacement!,
                    instruction.global ?? false,
                    instruction.occurrence ?? 1,
                    nextExpr,
                    nextInst.replacement!,
                    nextInst.global ?? false,
                    nextInst.occurrence ?? 1,
                    budget,
                  );
                  const paired = pairedOrPromise instanceof Promise ? await pairedOrPromise : pairedOrPromise;
                  if (paired !== undefined) {
                    lastPattern = nextExpr;
                    pattern = paired.text;
                    if (paired.substituted) substituted = true;
                    budget.step();
                    pc += 2;
                    continue;
                  }
                }
              }
            }
            if (outputState.debug) {
              const match = await expression.tryFindSync(pattern, budget);
              if (match) {
                await trace("MATCHED REGEX REGISTERS\n");
                const offsets = match.captureOffsets ?? [match.start, match.end];
                for (let index = 0; index < offsets.length; index += 2) {
                  const start = offsets[index], end = offsets[index + 1];
                  if (start !== undefined && end !== undefined && start >= 0 && end >= 0) await trace(`  regex[${index / 2}] = ${start}-${end} '${pattern.slice(start, end)}'\n`);
                }
              }
            }
            const changedOrPromise = trySubstituteSync(pattern, expression, instruction.replacement!, budget, instruction.global ?? false, instruction.occurrence ?? 1);
            const changed = changedOrPromise instanceof Promise ? await changedOrPromise : changedOrPromise;
            pattern = changed.text;
            if (changed.count) {
              substituted = true;
              if (instruction.print && instruction.printBeforeEvaluation) await print();
              if (instruction.evaluate) pattern = await evaluate(pattern, true);
              if (instruction.print && !instruction.printBeforeEvaluation) await print();
              if (instruction.file) await writeFile(instruction.file);
            }
            break;
          }
          case "y": {
            // Interpreter strings contain one Latin-1 code unit per input byte.
            budget.step(pattern.length);
            const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
            const text = locale === "C" || locale === "POSIX" ? pattern : decodeByteText(pattern, budget).text;
            let translated = "";
            let offset = 0;
            for (const character of text) {
              if (offset++ % 256 === 0) await budget.checkpointSync();
              translated = budget.check(translated + (instruction.translation!.get(character)
                ?? (locale === "C" || locale === "POSIX" ? character : encodeByteText(character))));
            }
            pattern = translated;
            break;
          }
          case "b": pc = instruction.jump!; continue;
          case "t": case "T": {
            const branch = instruction.kind === "t" ? substituted : !substituted;
            substituted = false;
            if (branch) { pc = instruction.jump!; continue; }
            break;
          }
          case "n": case "N": {
            if (instruction.kind === "n") { const p = flush(); if (p) await p; }
            else if ((await peekNextRecord()) !== undefined) { const p = flush(false); if (p) await p; }
            const next = await readNextRecord();
            if (next === undefined) {
              if (outputState.debug) await trace("END-OF-CYCLE:\n");
              if (instruction.kind === "N" && !posix) { const p = flush(); if (p) await p; }
              return { status: 0, quit: false };
            }
            record = next; number++;
            pattern = instruction.kind === "N" ? joinSpace(pattern, record.text) : record.text;
            substituted = false;
            break;
          }
        }
        if (outputState.debug) {
          if ("sNnxyzG".includes(instruction.kind)) await trace(`PATTERN: ${debugText(pattern, budget)}\n`);
          if ("hHgx".includes(instruction.kind)) await trace(`HOLD:    ${debugText(hold, budget)}\n`);
        }
        pc++;
      }
      if (outputState.debug && !quit) await trace("END-OF-CYCLE:\n");
      const flushPending = flush();
      if (flushPending) await flushPending;
      if (quit) return { status, quit: true };
      currentRecord = followingRecord === undefined && batchSource && currentBatch && batchIndex < currentBatchLen
        ? fillFromBatch(currentBatch, batchIndex++, sharedBatchRecord)
        : await readNextRecord();
    }
    return { status: 0, quit: false };
  } finally {
    for (const reader of readLines.values()) await reader.return(undefined);
    if (batchSource) await batchSource.return(undefined);
    else if (singleSource) await singleSource.return(undefined);
  }
}

const SED_META_RE = /[\\^$.*+?()[\]{}|\n]/;
function tryExecuteSimpleSedStdinSync(rawProg: string, context: CommandContext, options: TextProgramOptions): number | undefined {
  if (rawProg.length < 4 || rawProg.length > 256 || rawProg.charCodeAt(0) !== 115) return undefined;
  const delim = rawProg[1]!;
  if (delim === "\\" || delim === "\n") return undefined;
  const parts = rawProg.split(delim);
  if (parts.length !== 4) return undefined;
  const pat = parts[1]!;
  const rep = parts[2]!;
  const flags = parts[3]!;
  if (pat.length === 0 || (flags !== "" && flags !== "g")) return undefined;
  if (SED_META_RE.test(pat) || rep.includes("&") || rep.includes("\\") || rep.includes("\n")) return undefined;
  for (let i = 0; i < rawProg.length; i++) {
    if (rawProg.charCodeAt(i) >= 128) return undefined;
  }
  const stdinSync = context.stdin as { tryReadAllSync?: () => Uint8Array };
  const stdoutSync = context.stdout as { writeSync?: (chunk: Uint8Array) => boolean };
  if (typeof stdinSync.tryReadAllSync !== "function" || typeof stdoutSync.writeSync !== "function") return undefined;
  const rawBytes = stdinSync.tryReadAllSync();
  if (!rawBytes || rawBytes.byteLength > 16384) return undefined;
  for (let i = 0; i < rawBytes.byteLength; i++) {
    const b = rawBytes[i]!;
    if (b >= 128 || b === 0) return undefined;
  }
  const budget = Budget.acquire(context, options);
  try {
    const pCheck = budget.checkpointSync();
    if (pCheck) {
      pCheck.catch(() => {});
      return undefined;
    }
    const text = decodeBytes(encodeBytes(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength), "latin1");
    if (text.length === 0) {
      budget.step(1);
      return 0;
    }
    const hasTrailingNewline = text.charCodeAt(text.length - 1) === 10;
    const body = hasTrailingNewline ? text.slice(0, -1) : text;
    const lines = body.split("\n");
    const isGlobal = flags === "g";
    budget.step(1 + lines.length);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.length > budget.maxBufferBytes) return undefined;
      const idx = line.indexOf(pat);
      if (idx !== -1) {
        const nextLine = isGlobal ? line.split(pat).join(rep) : line.slice(0, idx) + rep + line.slice(idx + pat.length);
        if (nextLine.length > budget.maxBufferBytes) return undefined;
        lines[i] = nextLine;
      }
    }
    const outText = lines.join("\n") + (hasTrailingNewline ? "\n" : "");
    budget.check(outText);
    const outBytes = encodeBytes(outText, "latin1");
    if (!stdoutSync.writeSync(outBytes)) return undefined;
    return 0;
  } catch {
    return undefined;
  } finally {
    Budget.release(budget);
  }
}

export function sedCommand(options: TextProgramOptions = {}): CommandDefinition {
  const maxProgramInstructions = options.maxProgramInstructions === undefined ? Infinity : options.maxProgramInstructions;
  const definition = command("sed", context => {
    if (
      maxProgramInstructions === Infinity &&
      (context.args.length === 1 || (context.args.length === 2 && context.args[0] === "-e"))
    ) {
      const rawProg = latin1Text(getCommandArguments(context).bytes(context.args.length - 1)!);
      const stdinRes = tryExecuteSimpleSedStdinSync(rawProg, context, options);
      if (stdinRes !== undefined) return stdinRes;
    }
    const fs = scopeFuseFileSystem(context.fs, () => {}, context.signal);
    const cleanups = new Set<() => Promise<void>>();
    const parentRegisterScopeCleanup = (context as CommandContext & {
      registerScopeCleanup?: (cleanup: () => void | Promise<void>) => () => void;
    }).registerScopeCleanup;
    const registerCleanup = (cleanup: () => void | Promise<void>): (() => void) => {
      let pending: Promise<void> | undefined;
      const close = (): Promise<void> => pending ??= Promise.resolve().then(cleanup);
      cleanups.add(close);
      const unregister = parentRegisterScopeCleanup?.call(context, close);
      if (!parentRegisterScopeCleanup) context.registerCleanup?.(close);
      return () => { cleanups.delete(close); unregister?.(); };
    };
    const work = Object.create(context, {
      fs: { value: fs },
      registerCleanup: { value: registerCleanup },
      // The fast shell's optional hook must keep ownership in this child scope.
      registerScopeCleanup: { value: registerCleanup },
    }) as CommandContext;
    const outputBudget = context.registerCleanup && filesystemOutputBudgets.get(context.registerCleanup);
    if (outputBudget) filesystemOutputBudgets.set(work.registerCleanup!, outputBudget);
    const programReleases: (() => void)[] = [];
    return executeSedGeneral(work, options, maxProgramInstructions, programReleases).finally(async () => {
      for (const release of programReleases) release();
      // Cancelled byte readers can return before their resource cleanup settles.
      // Drain the same callbacks as the invocation before destroying their scope.
      const results = await Promise.allSettled([...cleanups].map(cleanup => cleanup()));
      try {
        for (const result of results) if (result.status === "rejected") throw result.reason;
      } finally { await fs.destroy(); }
    });
  }, error => error instanceof ProgramError ? 1 : 4);
  return { ...definition, filesystemRequirements: sedRequirements };
}

async function executeSedGeneral(
  context: CommandContext,
  options: TextProgramOptions,
  maxProgramInstructions: number,
  programReleases: (() => void)[],
): Promise<number> {
    if ((maxProgramInstructions !== Infinity && !Number.isSafeInteger(maxProgramInstructions)) || maxProgramInstructions < 1) throw new ProgramError("maxProgramInstructions must be a positive safe integer");
    const budget = new Budget(context, options);
    const sources: string[] = [];
    const files: string[] = [];
    const arguments_ = getCommandArguments(context);
    let firstFileIndex = -1;
    let unbuffered = false;
    let debug = false;
    let sandbox = false;
    let quiet = false;
    let posix = false;
    let extended = false;
    let separate = false;
    let lineLength = 70;
    const setLineLength = (value: string | undefined): void => {
      if (value === undefined || !value.length || [...value].some(character => character < "0" || character > "9") || !Number.isSafeInteger(Number(value))) {
        throw new ProgramError("line length must be a nonnegative safe integer");
      }
      lineLength = Number(value);
    };
    let separator = "\n";
    let inPlace: string | undefined;
    let followSymlinks = false;
    let ended = false;
    for (let index = 0; index < context.args.length; index++) {
      const argument = context.args[index]!;
      if (ended || argument === "-" || !argument.startsWith("-")) {
        if (!files.length) firstFileIndex = index;
        files.push(argument);
        continue;
      }
      if (argument === "--") { ended = true; continue; }
      if (argument === "--help" || argument === "--version") {
        await writeText(context.stdout, argument === "--version" ? "sed (Safe Bash) — GNU sed 4.9 compatible syntax\n" : `Usage: sed [OPTION]... {script} [input-file]...
Apply a sed program to standard input or virtual files.
  -n, --quiet, --silent               suppress automatic printing
  -e, --expression=SCRIPT             add a program
  -f, --file=FILE                     read a program from a virtual file
  -E, -r, --regexp-extended           use extended regular expressions
  -i[SUFFIX], --in-place[=SUFFIX]     edit files, optionally keeping backups
  -s, --separate                      process each file separately
  -z, --null-data                     use NUL-delimited records
  -u, --unbuffered                    flush output immediately
  -l N, --line-length=N               set the l command's line width
  -b, --binary                        retain input bytes (already the default)
      --posix                         restrict GNU script extensions
      --follow-symlinks               follow final input symlinks for in-place edits
      --sandbox                       reject script execution, reads and writes
      --debug                         print the program and execution trace
      --help                          show this help
      --version                       identify this implementation
`);
        return 0;
      }
      if (argument === "--debug") { debug = true; continue; }
      if (argument === "--sandbox") { sandbox = true; continue; }
      if (argument === "--binary") continue;
      if (argument === "--null-data") { separator = "\0"; continue; }
      if (argument === "--quiet" || argument === "--silent") { quiet = true; continue; }
      if (argument === "--unbuffered") { unbuffered = true; continue; }
      if (argument === "--posix") { posix = true; continue; }
      if (argument === "--follow-symlinks") { followSymlinks = true; continue; }
      if (argument === "--regexp-extended") { extended = true; continue; }
      if (argument === "--in-place" || argument.startsWith("--in-place=")) {
        inPlace = argument === "--in-place" ? "" : argument.slice("--in-place=".length);
        continue;
      }
      if (argument === "--separate") { separate = true; continue; }
      if (argument === "--line-length" || argument.startsWith("--line-length=")) {
        setLineLength(argument === "--line-length" ? context.args[++index] : argument.slice("--line-length=".length));
        continue;
      }
      if (argument === "--expression" || argument.startsWith("--expression=")) {
        const source = argument === "--expression" ? arguments_.bytes(++index) : arguments_.bytes(index)!.subarray("--expression=".length);
        if (source === undefined) throw new ProgramError("--expression requires an argument");
        sources.push(latin1Text(source));
        continue;
      }
      if (argument === "--file" || argument.startsWith("--file=")) {
        const source = argument === "--file" ? context.args[++index] : argument.slice("--file=".length);
        if (source === undefined) throw new ProgramError("--file requires an argument");
        await assertPathRequirements(context, sedRequirements, ["script-file"], [source]);
        const program = await readProgram(context, source);
        programReleases.push(program.release);
        sources.push(program.text);
        continue;
      }
      if (argument.startsWith("--")) throw new ProgramError(`unsupported option '${argument}'`);
      for (let position = 1; position < argument.length; position++) {
        const flag = argument[position]!;
        if (flag === "n") quiet = true;
        else if (flag === "b") continue;
        else if (flag === "u") unbuffered = true;
        else if (flag === "z") separator = "\0";
        else if (flag === "E" || flag === "r") extended = true;
        else if (flag === "s") separate = true;
        else if (flag === "l") {
          setLineLength(argument.slice(position + 1) || context.args[++index]);
          position = argument.length;
        }
        else if (flag === "i") {
          inPlace = argument.slice(position + 1);
          if (!inPlace && context.args[index + 1] === "") index++;
          position = argument.length;
        } else if (flag === "e" || flag === "f") {
          const offset = position + 1 < argument.length ? position + 1 : 0;
          const source = argument.slice(position + 1) || context.args[++index];
          if (source === undefined) throw new ProgramError(`-${flag} requires an argument`);
          if (flag === "f") await assertPathRequirements(context, sedRequirements, ["script-file"], [source]);
          if (flag === "f") {
            const program = await readProgram(context, source);
            programReleases.push(program.release);
            sources.push(program.text);
          } else sources.push(latin1Text(arguments_.bytes(index)!.subarray(offset)));
          position = argument.length;
        } else throw new ProgramError(`unsupported option '-${flag}'`);
      }
    }
    if (!sources.length) {
      if (!files.length) throw new ProgramError("missing program");
      sources.push(latin1Text(arguments_.bytes(firstFileIndex)!));
      files.shift();
    }
    if (sources[0]?.startsWith("#n")) quiet = true;
    if (sources.length > 1) {
      const length = sources.reduce((sum, source) => sum + source.length, sources.length - 1);
      const release = context.memoryBudget?.reserve(2 * length);
      if (release) programReleases.push(release);
    }
    const sourceText = sources.length === 1 ? sources[0]! : sources.join("\n");
    const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
    const unicode = locale !== "C" && locale !== "POSIX";
    const collate = context.env.LC_ALL || context.env.LC_COLLATE || context.env.LANG;
    // File text belongs to this invocation, including slices retained by the AST.
    const canCache = programReleases.length === 0 && sourceText.length <= 8192;
    const cacheKey = canCache ? `${JSON.stringify(collate ?? "")}:${debug ? 1 : 0}:${posix ? 1 : 0}:${unicode ? 1 : 0}:${extended ? 1 : 0}:${separator}:${maxProgramInstructions}:${sourceText}` : "";
    let cached = canCache ? sedProgramCache.get(cacheKey) : undefined;
    if (cached) {
      if (cached.steps > 0) budget.step(cached.steps);
    } else {
      const stepsBefore = budget.stepsUsed;
      const parsedProgram = await parse(sourceText, extended, separator, maxProgramInstructions, budget, unicode, posix, collate, debug);
      const steps = budget.stepsUsed - stepsBefore;
      let outFiles: string[] | undefined;
      let rdFiles: string[] | undefined;
      for (let i = 0; i < parsedProgram.length; i++) {
        const inst = parsedProgram[i]!;
        if (inst.file !== undefined) {
          if (inst.kind === "r" || inst.kind === "R") (rdFiles ??= []).push(inst.file);
          else (outFiles ??= []).push(inst.file);
        }
      }
      cached = {
        program: parsedProgram,
        steps,
        outputFiles: outFiles ?? EMPTY_STRINGS,
        readFiles: rdFiles ?? EMPTY_STRINGS,
      };
      if (canCache) {
        if (sedProgramCache.size >= 64) sedProgramCache.delete(sedProgramCache.keys().next().value!);
        sedProgramCache.set(cacheKey, cached);
      }
    }
    const { program, readFiles } = cached;
    if (sandbox && program.some(instruction => instruction.file !== undefined || instruction.kind === "e" || instruction.evaluate)) {
      throw new ProgramError("e/r/w commands disabled in sandbox mode");
    }
    if (debug) {
      await writeText(context.stdout, "SED PROGRAM:\n");
      let depth = 1;
      for (const instruction of program) {
        if (instruction.kind === "v") continue;
        if (instruction.kind === "}") depth--;
        await writeBytes(context.stdout, bytes(budget.check(`${"  ".repeat(depth)}${debugCommand(instruction)}\n`)), context.signal);
        if (instruction.kind === "{") depth++;
      }
    }
    const outputState: OutputState = {
      inputFailed: false, stdoutUnterminated: false, files: new Map(), unbuffered,
      ...(debug ? { debug: context.stdout } : {}),
      streams: new Map([
        ["/dev/stdout", { sink: context.stdout, unterminated: false }],
        ["/dev/stderr", { sink: context.stderr, unterminated: false }],
      ]),
    };
    const outputFiles = cached.outputFiles.filter(file => !outputState.streams.has(file));
    if (outputFiles.length > 0) {
      await assertPathRequirements(context, sedRequirements, ["script-output"], outputFiles);
    }
    if (inPlace !== undefined || outputFiles.length > 0) {
      await assertPathRequirements(context, sedRequirements, ["file"], inPlace !== undefined ? files : files.filter(file => file !== "-"));
      if (readFiles.length > 0) {
        await assertPathRequirements(context, sedRequirements, ["script-read"], readFiles);
      }
    }
    const prepareOutputs = async (): Promise<void> => {
      for (const file of outputFiles) {
        const path = virtualPath(context, file);
        if (outputState.files.has(path)) continue;
        const output = await openFileOutput(context, path, { flag: "w" });
        outputState.files.set(path, { output, pending: [], length: 0, unterminated: false });
      }
    };
    try {
      if (inPlace !== undefined) {
        if (!files.length) {
          await writeText(context.stderr, "sed: no input files\n");
          return 4;
        }
        if (inPlace.includes("\0")) throw new ProgramError("backup suffix cannot contain NUL");
        await assertPathRequirements(context, sedRequirements, ["in-place"], files);
        if (outputFiles.length > 0) await prepareOutputs();
        for (const file of files) {
          // Earlier edits can replace this path or change a shared inode's revision.
          const [target] = await prepareInPlace(context, [file], inPlace, followSymlinks);
          if (!target) { outputState.inputFailed = true; continue; }
          if (target.backup?.type === "directory") {
            await writeText(context.stderr, `sed: cannot rename ${target.file}: Is a directory\n`);
            return 4;
          }
          const result = await editInPlace(context, target, inPlace, async stdin => {
            const chunks: Uint8Array[] = [];
            let length = 0;
            const child = Object.assign(Object.create(Object.getPrototypeOf(context)), context, { stdin, stdout: { async write(chunk: Uint8Array) {
              if (chunk.byteLength > budget.maxBufferBytes - length) throw new ProgramError("text buffer limit exceeded");
              // Output writers can reuse their scratch buffers after write resolves.
              chunks.push(new Uint8Array(chunk));
              length += chunk.byteLength;
            } } }) as CommandContext;
            outputState.stdoutUnterminated = false;
            const result = await execute(program, child, ["-"], quiet, budget, separator, outputState, lineLength, posix || context.env.POSIXLY_CORRECT !== undefined, target.file);
            await outputState.flushStdout?.();
            if (chunks.length === 1) return { result, data: chunks[0]! };
            const data = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
            return { result, data };
          });
          if (result.quit || result.status) return outputState.inputFailed ? 2 : result.status;
        }
        return outputState.inputFailed ? 2 : 0;
      }
      if (outputFiles.length > 0) await prepareOutputs();
      if (separate) {
        for (const file of files.length ? files : ["-"]) { const result = await execute(program, context, [file], quiet, budget, separator, outputState, lineLength, posix || context.env.POSIXLY_CORRECT !== undefined); if (result.quit || result.status) return outputState.inputFailed ? 2 : result.status; }
        return outputState.inputFailed ? 2 : 0;
      }
      const result = await execute(program, context, files, quiet, budget, separator, outputState, lineLength, posix || context.env.POSIXLY_CORRECT !== undefined);
      return outputState.inputFailed ? 2 : result.status;
    } finally {
      // GNU sed closes its script files before draining the final stdout buffer.
      // Keep each earlier separate-file execution and in-place result drained.
      try {
        for (const file of outputState.files.values()) {
          if (file.length) await flushFile(file);
          await file.output.finish();
        }
      } finally { await outputState.flushStdout?.(); }
    }
}
