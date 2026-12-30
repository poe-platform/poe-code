import { getCommandArguments, isFsError, writeBytes, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { escapeText, quoteShellOperand } from "safe-bash-contracts/escaping";
import { command, compare, encode, Inputs, OrderCheck, settings, type OrderMode, type RecordReader, type TableTextCommandsOptions } from "safe-bash-table-text-engine/table-text/internal";

interface LocaleRecord {
  text: string;
  parts: string[];
  release: (() => void) | undefined;
}

function recordComparison(context: CommandContext, records: Map<Uint8Array, LocaleRecord>): typeof compare {
  const { env } = context;
  const locales = ["LC_CTYPE", "LC_COLLATE", "LC_MESSAGES", "LC_MONETARY", "LC_NUMERIC", "LC_TIME",
    "LC_PAPER", "LC_NAME", "LC_ADDRESS", "LC_TELEPHONE", "LC_MEASUREMENT", "LC_IDENTIFICATION"]
    .map(category => env.LC_ALL || env[category] || env.LANG || "C");
  const byteLocales = ["C", "POSIX", "C.UTF-8", "C.utf8", "C.UTF8", "C.utf-8"];
  let collator: Intl.Collator;
  let latin1 = false;
  try {
    for (const locale of new Set(locales)) {
      if (byteLocales.includes(locale)) continue;
      const language = locale.split(".")[0]!.split("_").join("-");
      if (!Intl.Collator.supportedLocalesOf([language]).length || locale.includes("@")) return compare;
      const codeset = (locale.split(".")[1] ?? "utf8").toLowerCase().split("-").join("");
      if (codeset !== "utf8" && codeset !== "iso88591" && codeset !== "latin1") return compare;
      if (locale === locales[1]) latin1 = codeset !== "utf8";
    }
    const locale = locales[1]!;
    if (byteLocales.includes(locale)) return compare;
    collator = new Intl.Collator(locale.split(".")[0]!.split("_").join("-"), { usage: "sort", sensitivity: "variant", caseFirst: "lower" });
  } catch {
    // GNU leaves every category in the initial C locale if setlocale(LC_ALL, "") fails.
    return compare;
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function decode(bytes: Uint8Array): string {
    if (latin1) {
      // TextDecoder's Latin-1 labels use Windows-1252, which remaps C1 controls.
      let text = "";
      for (const byte of bytes) text += String.fromCharCode(byte);
      return text;
    }
    try { return decoder.decode(bytes); } catch { /* Collate malformed bytes individually. */ }
    let text = "";
    for (let index = 0; index < bytes.length;) {
      const byte = bytes[index]!;
      const length = byte < 0x80 ? 1 : byte >= 0xc2 && byte <= 0xdf ? 2
        : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xf0 && byte <= 0xf4 ? 4 : 0;
      if (length) {
        try {
          text += decoder.decode(bytes.subarray(index, index + length));
          index += length;
          continue;
        } catch { /* This byte is not part of a valid UTF-8 sequence. */ }
      }
      // A surrogate cannot occur in valid UTF-8. Keep one weight per malformed
      // byte, distinct from a literal replacement character and from EOF.
      text += "\udcff";
      index++;
    }
    return text;
  }
  function prepare(bytes: Uint8Array): LocaleRecord {
    const cached = records.get(bytes);
    if (cached) return cached;
    let portions = 1;
    for (const byte of bytes) if (byte === 0) portions++;
    // Bound UTF-16 text and portion copies (4 bytes/input byte), fallback
    // concatenation nodes (64/byte), and portion/array/map metadata.
    const release = context.memoryBudget?.reserve(bytes.length * 68 + portions * 64 + 128);
    try {
      context.signal.throwIfAborted();
      const text = decode(bytes);
      // GNU xmemcoll compares NUL-separated portions, including empty ones.
      const record = { text, parts: text.split("\0"), release };
      records.set(bytes, record);
      return record;
    } catch (error) {
      release?.();
      throw error;
    }
  }
  return (left, right) => {
    const first = prepare(left), second = prepare(right);
    const firstParts = first.parts, secondParts = second.parts;
    for (let index = 0; index < Math.min(firstParts.length, secondParts.length); index++) {
      const result = collator.compare(firstParts[index]!, secondParts[index]!);
      if (result !== 0) return result;
    }
    // Runtime collation can equate distinct Unicode records; keep their byte order.
    return firstParts.length - secondParts.length || (first.text === second.text ? 0 : compare(left, right));
  };
}

export function createCommCommand(options: TableTextCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return command("comm", limits, async (context, budget) => {
    const usageError = async (message: string) => {
      await writeBytes(context.stderr, encode(`comm: ${message}\nTry 'comm --help' for more information.\n`), context.signal);
      return { exitCode: 1 };
    };
    const files: string[] = [], suppressed = new Set<number>();
    let separator = 10, delimiter: Uint8Array = Uint8Array.of(9), literal = false, total = false, mode: OrderMode = "default";
    let delimiterSet = false;
    for (let index = 0; index < context.args.length; index++) {
      const token = context.args[index]!;
      if (literal || token === "-" || !token.startsWith("-")) {
        files.push(token);
        literal ||= context.env.POSIXLY_CORRECT !== undefined;
        continue;
      }
      if (token === "--") { literal = true; continue; }
      if (token.startsWith("--")) {
        const equal = token.indexOf("="), name = equal < 0 ? token : token.slice(0, equal);
        const option = ["--check-order", "--nocheck-order", "--total", "--zero-terminated", "--output-delimiter", "--help", "--version"]
          .find(option => name.length > 2 && option.startsWith(name));
        if (!option) return usageError(`unrecognized option '${token}'`);
        if (option === "--output-delimiter") {
          const args = getCommandArguments(context);
          const value = equal >= 0 ? args.bytes(index)!.subarray(equal + 1) : args.bytes(++index);
          if (value === undefined) return usageError(`option '${option}' requires an argument`);
          const candidate = value.length ? value : Uint8Array.of(0);
          if (delimiterSet && compare(candidate, delimiter) !== 0) throw new PublicDiagnostic("multiple output delimiters specified");
          delimiter = candidate; delimiterSet = true;
        } else {
          if (equal >= 0) return usageError(`option '${option}' doesn't allow an argument`);
          if (option === "--check-order") mode = "check";
          else if (option === "--nocheck-order") mode = "none";
          else if (option === "--total") total = true;
          else if (option === "--zero-terminated") separator = 0;
        }
      } else {
        for (const flag of token.slice(1)) {
          if (flag === "z") separator = 0;
          else if ("123".includes(flag)) suppressed.add(Number(flag) - 1);
          else return usageError(`invalid option -- '${flag}'`);
        }
      }
    }
    if (files.length < 2) {
      const after = files.length ? ` after '${escapeText(files[0]!, "display").split("'").join("\\'")}'` : "";
      return usageError(`missing operand${after}`);
    }
    if (files.length > 2) return usageError(`extra operand ${quoteShellOperand(files[2]!)}`);
    const records = new Map<Uint8Array, LocaleRecord>();
    const compareRecords = recordComparison(context, records);
    const input = context.stdinInput;
    const stdin = input ? (async function* () {
      while (true) {
        const chunk = input.readAvailable
          ? await input.readAvailable(Math.min(65536, limits.maxChunkBytes), context.signal, separator)
          : await input.read(1, context.signal);
        if (chunk.done) return;
        yield chunk.value;
      }
    })() : context.stdin;
    const inputs = new Inputs({ ...context, stdin }, budget, separator), order = new OrderCheck(mode, context, budget, compareRecords), terminator = Uint8Array.of(separator);
    try {
      const readers: RecordReader[] = [], rows: (Uint8Array | undefined)[] = [];
      for (const file of files) {
        try {
          const reader = await inputs.open(file);
          readers.push(reader);
          rows.push(await reader.next());
        } catch (error) {
          if (isFsError(error) && error.code === "EISDIR") throw new PublicDiagnostic(`${file}: Is a directory`);
          throw error;
        }
      }
      const totals = [0n, 0n, 0n];
      while (rows[0] !== undefined || rows[1] !== undefined) {
        const step = budget.step(); if (step) await step;
        const comparison = rows[0] === undefined ? 1 : rows[1] === undefined ? -1 : compareRecords(rows[0], rows[1]);
        const column = comparison < 0 ? 0 : comparison > 0 ? 1 : 2;
        totals[column] = totals[column]! + 1n;
        if (column !== 2) await order.markUnpaired();
        if (!suppressed.has(column)) {
          const parts: Uint8Array[] = [];
          for (let index = 0; index < column; index++) if (!suppressed.has(index)) parts.push(delimiter);
          parts.push(rows[column === 0 ? 0 : 1]!, terminator);
          await budget.output(parts);
        }
        for (let index = 0; index < 2; index++) {
          if ((index === 0 && comparison > 0) || (index === 1 && comparison < 0)) continue;
          const next = await readers[index]!.next();
          const oc = order.check(rows[index], next, index + 1); if (oc) await oc;
          const previous = rows[index];
          if (previous !== undefined) {
            records.get(previous)?.release?.();
            records.delete(previous);
            budget.releaseBytes(previous);
          }
          rows[index] = next;
        }
      }
      await readers[0]!.closeOperand(files[0]!);
      if (readers[1] !== readers[0]) await readers[1]!.closeOperand(files[1]!);
      if (total) await budget.output([encode(totals[0]!.toString()), delimiter, encode(totals[1]!.toString()), delimiter, encode(totals[2]!.toString()), delimiter, encode("total"), terminator]);
      await order.finish();
      return { exitCode: order.failed ? 1 : 0 };
    } finally {
      for (const record of records.values()) record.release?.();
      records.clear();
      await inputs.close();
    }
  });
}
