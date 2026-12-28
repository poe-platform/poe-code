import { bytesFrom, concatBytes, utf8ByteLength } from "safe-bash-byte-engine";
import { getCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { escapeText } from "safe-bash-contracts/escaping";
import { UsageError } from "safe-bash-io-engine/internal";
import { command, type Session, type StreamFormatLimits } from "safe-bash-text-stream-engine/stream-format/shared";
import { numericLocale } from "./locale.js";

interface Decimal { readonly infinity?: number; readonly coefficient: bigint; readonly scale: number; readonly precision: number; readonly negativeZero: boolean; readonly width: number }
interface Format { readonly prefix: Uint8Array; readonly suffix: Uint8Array; readonly flags: string; readonly width: number; readonly precision: number; readonly kind: string; readonly grouping: boolean }

function decimal(text: string, numeric: ReturnType<typeof numericLocale>, session?: Session): Decimal {
  const input = text.includes(".") ? text : text.replaceAll(numeric.decimal, ".");
  const special = text.trimStart().toLowerCase();
  const unsigned = special.startsWith("+") || special.startsWith("-") ? special.slice(1) : special;
  if (unsigned === "inf" || unsigned === "infinity") {
    return { infinity: special.startsWith("-") ? -Infinity : Infinity, coefficient: 0n, scale: 0, precision: 0, negativeZero: false, width: 0 };
  }
  if (unsigned === "nan" || unsigned.startsWith("nan(") && unsigned.endsWith(")") && [...unsigned.slice(4, -1)].every(character => character === "_" || character >= "a" && character <= "z" || character >= "0" && character <= "9")) {
    throw new UsageError(`invalid 'not-a-number' argument: '${escapeText(text, "display").replaceAll("'", "\\'")}'\nTry 'seq --help' for more information.`);
  }
  const hexadecimal = /^([+-]?)0x(?:([\da-f]+)(?:\.([\da-f]*))?|\.([\da-f]+))(?:p([+-]?\d+))?$/iu.exec(input.trimStart());
  if (hexadecimal) {
    const digits = (hexadecimal[2] ?? "0") + (hexadecimal[3] ?? hexadecimal[4] ?? "");
    const power = Number(hexadecimal[5] ?? 0) - 4 * (hexadecimal[3] ?? hexadecimal[4] ?? "").length;
    session?.check(digits.length * 2, session.limits.maxNumericDigits, "numeric digit");
    session?.check(Math.abs(power), session.limits.maxNumericDigits, "numeric exponent");
    let coefficient = BigInt("0x" + digits);
    if (hexadecimal[1] === "-") coefficient = -coefficient;
    const scale = Math.max(0, -power);
    coefficient = power >= 0 ? coefficient << BigInt(power) : coefficient * 5n ** BigInt(scale);
    session?.check(coefficient.toString().length, session.limits.maxNumericDigits + 1, "numeric digit");
    // GNU selects general format for hex fractions and lowercase p exponents.
    const precision = input.includes(".") || input.includes("p") ? Infinity : 0;
    return { coefficient, scale, precision, width: 0, negativeZero: coefficient === 0n && hexadecimal[1] === "-" };
  }
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/u.exec(input.trimStart());
  if (!match) throw new UsageError(`invalid floating point argument: '${escapeText(text, "display").replaceAll("'", "\\'")}'\nTry 'seq --help' for more information.`);
  const fraction = match[3] ?? match[4] ?? "";
  const digits = (match[2] ?? "0") + fraction;
  const exponent = Number(match[5] ?? 0);
  session?.check(digits.length, session.limits.maxNumericDigits, "numeric digit");
  session?.check(Math.abs(exponent), session.limits.maxNumericDigits, "numeric exponent");
  const scale = fraction.length - exponent;
  session?.check(Math.max(digits.length, digits.length - scale, scale), session.limits.maxNumericDigits, "numeric digit");
  const coefficient = BigInt((match[1] === "-" ? "-" : "") + digits);
  return { coefficient, scale, precision: Math.max(0, scale), negativeZero: coefficient === 0n && match[1] === "-", width: Math.max(1, (match[2] ?? "").length + Math.max(0, exponent)) + (match[1] === "-" ? 1 : 0) };
}

function rounded(coefficient: bigint, scale: number, precision: number): bigint {
  if (coefficient === 0n) return 0n;
  if (precision >= scale) return coefficient * 10n ** BigInt(precision - scale);
  if (scale - precision > (coefficient < 0n ? -coefficient : coefficient).toString().length) return 0n;
  const divisor = 10n ** BigInt(scale - precision);
  const quotient = coefficient / divisor;
  const remainder = coefficient % divisor;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  return quotient + (twice > divisor || twice === divisor && quotient % 2n !== 0n ? coefficient < 0n ? -1n : 1n : 0n);
}

function fixed(coefficient: bigint, scale: number, precision: number): string {
  const value = rounded(coefficient, scale, precision);
  const negative = coefficient < 0n;
  const digits = (value < 0n ? -value : value).toString().padStart(precision + 1, "0");
  return (negative ? "-" : "") + (precision ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}` : digits);
}

function exponentOf(coefficient: bigint, scale: number): number {
  return coefficient === 0n ? 0 : (coefficient < 0n ? -coefficient : coefficient).toString().length - scale - 1;
}

function formatted(coefficient: bigint | number, scale: number, format: Format, numeric: ReturnType<typeof numericLocale>, negativeZero = false): string {
  if (typeof coefficient === "number") {
    let text = Number.isNaN(coefficient) ? "nan" : "inf";
    text = (coefficient < 0 ? "-" : format.flags.includes("+") ? "+" : format.flags.includes(" ") ? " " : "") + text;
    if (format.kind === format.kind.toUpperCase()) text = text.toUpperCase();
    text = format.flags.includes("-") ? text.padEnd(format.width, " ") : text.padStart(format.width, " ");
    return text;
  }
  const kind = format.kind.toLowerCase();
  let precision = format.precision;
  let exponent = exponentOf(coefficient, scale);
  let text: string;
  if (kind === "a") {
    let numerator = coefficient < 0n ? -coefficient : coefficient;
    let denominator = 10n ** BigInt(scale);
    let binaryExponent = 0;
    if (numerator) {
      binaryExponent = numerator.toString(2).length - denominator.toString(2).length;
      if (binaryExponent >= 0) denominator <<= BigInt(binaryExponent);
      else numerator <<= BigInt(-binaryExponent);
      if (numerator < denominator) { numerator *= 2n; binaryExponent--; }
      // GNU seq uses x87 long-double %La on x86_64 Linux/glibc.
      numerator *= 8n;
      binaryExponent -= 3;
      // Subnormal fields retain the x87 minimum exponent instead of normalizing.
      if (binaryExponent < -16385) {
        denominator <<= BigInt(-16385 - binaryExponent);
        binaryExponent = -16385;
      }
    }
    // Four leading bits plus fifteen fractional hex digits retain all 64 bits.
    const digits = precision < 0 ? 15 : precision;
    const factor = 16n ** BigInt(digits);
    const product = numerator * factor;
    let value = product / denominator;
    const remainder = product % denominator;
    if (remainder * 2n > denominator || remainder * 2n === denominator && value % 2n !== 0n) value++;
    if (value >= 16n * factor) { value /= 16n; binaryExponent += 4; }
    const hex = value.toString(16).padStart(digits + 1, "0");
    let fraction = digits ? hex.slice(-digits) : "";
    if (precision < 0) fraction = fraction.replace(/0+$/u, "");
    text = "0x" + hex.slice(0, hex.length - digits) + (fraction || format.flags.includes("#") ? "." + fraction : "") + `p${binaryExponent < 0 ? "-" : "+"}${Math.abs(binaryExponent)}`;
  } else if (kind === "f") text = fixed(coefficient, scale, precision);
  else {
    if (kind === "g") precision = Math.max(1, precision);
    const significant = kind === "g" ? precision : precision + 1;
    const significantScale = significant - exponent - 1;
    const value = rounded(coefficient, scale, significantScale);
    exponent = exponentOf(value, significantScale);
    if (kind === "e" || exponent < -4 || exponent >= precision) {
      text = fixed(value, significantScale + exponent, significant - 1);
      if (kind === "g" && !format.flags.includes("#") && text.includes(".")) text = text.replace(/\.?0+$/u, "");
      if (format.flags.includes("#") && !text.includes(".")) text += ".";
      text += `e${exponent < 0 ? "-" : "+"}${Math.abs(exponent).toString().padStart(2, "0")}`;
    } else {
      text = fixed(value, significantScale, Math.max(0, precision - exponent - 1));
      if (!format.flags.includes("#") && text.includes(".")) text = text.replace(/\.?0+$/u, "");
    }
  }
  if (format.flags.includes("#") && !text.includes(".") && !text.includes("e") && kind !== "a") text += ".";
  text = text.replace(".", numeric.decimal);
  if (format.grouping && numeric.thousands && kind !== "a") {
    const signLength = text.startsWith("-") ? 1 : 0;
    let end = signLength;
    while (end < text.length && text[end]! >= "0" && text[end]! <= "9") end++;
    let offset = end;
    const groups: string[] = [];
    let size = numeric.groups[0]!;
    while (offset > signLength + size) {
      groups.push(text.slice(offset - size, offset));
      offset -= size;
      size = numeric.groups[1] ?? size;
    }
    groups.push(text.slice(0, offset));
    text = groups.reverse().join(numeric.thousands) + text.slice(end);
  }
  if ((coefficient < 0n || negativeZero) && !text.startsWith("-")) text = "-" + text;
  if (coefficient >= 0n && !negativeZero) text = (format.flags.includes("+") ? "+" : format.flags.includes(" ") ? " " : "") + text;
  if (format.kind === format.kind.toUpperCase()) text = text.toUpperCase();
  if (format.flags.includes("-")) text = text.padEnd(format.width, " ");
  else if (format.flags.includes("0")) {
    const sign = /^[+ -]/u.test(text) ? text[0]! : "";
    const prefixLength = sign.length + (kind === "a" ? 2 : 0);
    text = text.slice(0, prefixLength) + text.slice(prefixLength).padStart(Math.max(0, format.width - prefixLength), "0");
  } else text = text.padStart(format.width, " ");
  return text;
}

function binaryDecimal(coefficient: bigint, scale: number, denominator?: bigint): { coefficient: bigint; scale: number } {
  if (coefficient === 0n) return { coefficient, scale: 0 };
  let numerator = coefficient < 0n ? -coefficient : coefficient;
  if (scale === 0 && numerator < 0x1_0000_0000_0000_0000n) return { coefficient, scale };
  if (scale < 0) { numerator *= 10n ** BigInt(-scale); denominator = 1n; }
  else denominator ??= 10n ** BigInt(scale);
  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  if (exponent >= 0 ? numerator < denominator << BigInt(exponent) : numerator << BigInt(-exponent) < denominator) exponent--;
  // GNU seq on x86_64 uses long double: round to 64 significant binary bits,
  // ties to even, without passing operands or intermediate values through Number.
  // Subnormals have a fixed quantum of 2^-16445, down to ties-to-even zero.
  let power = Math.max(exponent - 63, -16445);
  if (power >= 0) denominator <<= BigInt(power);
  else numerator <<= BigInt(-power);
  let value = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n > denominator || remainder * 2n === denominator && value % 2n !== 0n) value++;
  if (value === 0n) return { coefficient: 0n, scale: 0 };
  while (power < 0 && value % 2n === 0n) { value /= 2n; power++; }
  if (coefficient < 0n) value = -value;
  return power >= 0 ? { coefficient: value << BigInt(power), scale: 0 }
    : { coefficient: value * 5n ** BigInt(-power), scale: -power };
}

async function floatingSequence(first: Decimal, increment: Decimal, last: Decimal, format: Format, separator: Uint8Array, numeric: ReturnType<typeof numericLocale>, session: Session): Promise<void> {
  const scale = Math.max(first.scale, increment.scale, last.scale);
  const denominator = 10n ** BigInt(scale);
  const align = (value: { coefficient: bigint; scale: number }): bigint => value.coefficient * 10n ** BigInt(scale - value.scale);
  const firstCoefficient = first.infinity ?? align(first), incrementCoefficient = increment.infinity ?? align(increment), finish = last.infinity ?? align(last);
  if (incrementCoefficient > 0n ? firstCoefficient > finish : firstCoefficient < finish) return;
  const canBatch = session.limits.maxOutputBytes === Infinity && session.limits.maxChunkBytes >= 16384 && session.limits.maxSteps === Infinity;
  let batch: Uint8Array[] = [];
  let batchSize = 0;
  let previous = "";
  for (let index = 0n;; index++) {
    { const s = session.step(); if (s) await s; }
    const offset = typeof incrementCoefficient === "number" ? incrementCoefficient : align(binaryDecimal(index * incrementCoefficient, scale, denominator));
    const current = index === 0n ? firstCoefficient
      : typeof firstCoefficient === "number" ? (typeof offset === "number" ? firstCoefficient + offset : firstCoefficient)
      : typeof offset === "number" ? offset
      : align(binaryDecimal(firstCoefficient + offset, scale, denominator));
    const outside = incrementCoefficient > 0n ? current > finish : current < finish;
    const text = formatted(current, scale, format, numeric, index === 0n && first.negativeZero);
    session.check(format.prefix.length + utf8ByteLength(text) + format.suffix.length, session.limits.maxRecordBytes, "record");
    if (outside) {
      if (typeof current === "number") break;
      if (text === previous) break;
      // GNU accepts leading field padding, but trailing padding rejects correction.
      if (text.endsWith(" ")) break;
      // This is our bounded formatted output, not another user operand.
      const value = decimal(numeric.thousands ? text.replaceAll(numeric.thousands, "") : text, numeric);
      const endpoint = binaryDecimal(value.coefficient, value.scale);
      if (endpoint.coefficient * 10n ** BigInt(last.scale) !== last.coefficient * 10n ** BigInt(endpoint.scale)) break;
    }
    const parts = [format.prefix, bytesFrom(text), format.suffix];
    if (index) parts.unshift(separator);
    if (canBatch) {
      batch.push(...parts);
      batchSize += parts.reduce((size, part) => size + part.length, 0);
      if (batchSize >= 16384) { await session.output(concatBytes(batch, batchSize)); batch = []; batchSize = 0; }
    } else {
      await session.output(concatBytes(parts));
    }
    previous = text;
    if (outside) break;
  }
  if (canBatch) {
    batch.push(bytesFrom("\n"));
    await session.output(concatBytes(batch, batchSize + 1));
  } else {
    await session.text("\n");
  }
}

async function parseFormat(bytes: Uint8Array, session: Session): Promise<Format> {
  session.check(bytes.length, session.limits.maxRecordBytes, "format");
  const text = new TextDecoder().decode(bytes);
  const literal = new Uint8Array(bytes.length);
  let size = 0, result: Format | undefined;
  for (let offset = 0; offset < bytes.length; offset++) {
    if ((offset & 127) === 0) { const s = session.step(); if (s) await s; }
    if (bytes[offset] !== 37) { literal[size++] = bytes[offset]!; continue; }
    if (bytes[offset + 1] === 37) { literal[size++] = 37; offset++; continue; }
    if (result) throw new UsageError(`format '${text}' has too many % directives`);
    let cursor = offset + 1;
    let flags = "";
    while (cursor < bytes.length && "-+ #0'".includes(String.fromCharCode(bytes[cursor]!))) {
      if ((cursor & 127) === 0) { const s = session.step(); if (s) await s; }
      flags += String.fromCharCode(bytes[cursor++]!);
    }
    let widthDigits = "";
    while (cursor < bytes.length && bytes[cursor]! >= 48 && bytes[cursor]! <= 57) {
      if ((cursor & 127) === 0) { const s = session.step(); if (s) await s; }
      widthDigits += String.fromCharCode(bytes[cursor++]!);
    }
    let precisionDigits: string | undefined;
    if (bytes[cursor] === 46) {
      cursor++;
      precisionDigits = "";
      while (cursor < bytes.length && bytes[cursor]! >= 48 && bytes[cursor]! <= 57) {
        if ((cursor & 127) === 0) { const s = session.step(); if (s) await s; }
        precisionDigits += String.fromCharCode(bytes[cursor++]!);
      }
    }
    if (bytes[cursor] === 76) cursor++;
    const kind = cursor < bytes.length ? String.fromCharCode(bytes[cursor]!) : undefined;
    if (!kind) throw new UsageError(`format '${text}' ends in %`);
    if (!"fFeEgGaA".includes(kind)) throw new UsageError(`format '${text}' has unknown %${kind} directive`);
    const width = Number(widthDigits || 0);
    const precision = precisionDigits === undefined ? (kind.toLowerCase() === "a" ? -1 : 6) : Number(precisionDigits || 0);
    session.check(width, session.limits.maxRecordBytes, "format width");
    session.check(Math.max(0, precision), session.limits.maxNumericDigits, "format precision");
    const grouping = flags.includes("'");
    result = { prefix: literal.slice(0, size), suffix: new Uint8Array(), flags, width, precision, kind, grouping };
    size = 0; offset = cursor;
  }
  if (!result) throw new UsageError(`format '${text}' has no % directive`);
  return { ...result, suffix: literal.slice(0, size) };
}

export function createSeqWithSettings(limits: StreamFormatLimits): CommandDefinition {
  return command("seq", limits, async session => {
    const env = session.context.env;
    const numeric = numericLocale(env.LC_ALL || env.LC_NUMERIC || env.LANG || "C");
    const operands: string[] = [];
    let separator: Uint8Array = bytesFrom("\n"), equalWidth = false, formatBytes: Uint8Array | undefined, ended = false;
    const arguments_ = getCommandArguments(session.context);
    const args = arguments_.args;
    for (let index = 0; index < args.length; index++) {
      const argument = args[index]!;
      if (ended || argument === "-" || !argument.startsWith("-") || /^-[\d.]/u.test(argument)) { ended = true; operands.push(argument); continue; }
      if (argument === "--") { ended = true; continue; }
      if (argument.startsWith("--")) {
        const equals = argument.indexOf("=");
        const key = argument.slice(2, equals < 0 ? undefined : equals);
        const option = key ? ["equal-width", "separator", "format"].find(name => name.startsWith(key)) : undefined;
        if (option === "equal-width") {
          if (equals >= 0) throw new UsageError(`option '--${key}' doesn't allow an argument\nTry 'seq --help' for more information.`);
          equalWidth = true;
        } else if (option === "separator" || option === "format") {
          const value = equals < 0 ? arguments_.bytes(++index) : arguments_.bytes(index)!.subarray(equals + 1);
          if (value === undefined) throw new UsageError(`option '--${key}' requires an argument\nTry 'seq --help' for more information.`);
          if (option === "separator") separator = value; else formatBytes = value;
        } else throw new UsageError(`unrecognized option '${argument}'\nTry 'seq --help' for more information.`);
      } else {
        for (let offset = 1; offset < argument.length; offset++) {
          const key = argument[offset]!;
          if (key === "w") equalWidth = true;
          else if (key === "s" || key === "f") {
            const value = argument.length > offset + 1 ? arguments_.bytes(index)!.subarray(offset + 1) : arguments_.bytes(++index);
            if (value === undefined) throw new UsageError(`option requires an argument -- '${key}'\nTry 'seq --help' for more information.`);
            if (key === "s") separator = value; else formatBytes = value;
            break;
          } else throw new UsageError(`invalid option -- '${key}'\nTry 'seq --help' for more information.`);
        }
      }
    }
    if (!operands.length) throw new UsageError("missing operand\nTry 'seq --help' for more information.");
    if (operands.length > 3) throw new UsageError(`extra operand '${operands[3]}'\nTry 'seq --help' for more information.`);
    if (equalWidth && formatBytes !== undefined) throw new UsageError("format string may not be specified when printing equal width strings");
    let first = decimal(operands.length === 1 ? "1" : operands[0]!, numeric, session);
    let increment = decimal(operands.length === 3 ? operands[1]! : "1", numeric, session);
    let last = decimal(operands.at(-1)!, numeric, session);
    const inputScale = Math.max(0, first.scale, increment.scale, last.scale);
    for (const value of [first, increment, last]) {
      session.check(value.coefficient.toString().length + inputScale - value.scale, limits.maxNumericDigits + 1, "numeric digit");
    }
    // Keep the arbitrary-size integer path; floating operands must be converted
    // before validation, including overflow caused by rounding the significand.
    if (formatBytes !== undefined || operands.some(text => !/^[+-]?\d+$/u.test(text.trimStart()))) {
      const convert = (value: Decimal, text: string): Decimal => {
        if (value.infinity !== undefined) return value;
        const converted = binaryDecimal(value.coefficient, value.scale);
        if (converted.scale === 0 && (converted.coefficient < 0n ? -converted.coefficient : converted.coefficient) >= 1n << 16384n) {
          throw new UsageError(`invalid floating point argument: '${escapeText(text, "display").replaceAll("'", "\\'")}'\nTry 'seq --help' for more information.`);
        }
        return { ...value, ...converted, negativeZero: value.negativeZero || value.coefficient < 0n && converted.coefficient === 0n };
      };
      first = convert(first, operands.length === 1 ? "1" : operands[0]!);
      increment = convert(increment, operands.length === 3 ? operands[1]! : "1");
      last = convert(last, operands.at(-1)!);
    }
    if (increment.infinity === undefined && increment.coefficient === 0n) throw new UsageError(`invalid Zero increment value: '${operands[1]}'\nTry 'seq --help' for more information.`);
    const scale = Math.max(0, first.scale, increment.scale, last.scale);
    const align = (value: Decimal): bigint => value.coefficient * 10n ** BigInt(scale - value.scale);
    let current = align(first);
    const step = align(increment), finish = align(last);
    const precision = Math.max(first.precision, increment.precision);
    const selectedFormat = formatBytes ?? (precision === Infinity || last.precision === Infinity || first.infinity !== undefined || increment.infinity !== undefined ? bytesFrom("%g") : undefined);
    const format = selectedFormat === undefined ? undefined : await parseFormat(selectedFormat, session);
    if (format) {
      await floatingSequence(first, increment, last, format, separator, numeric, session);
      return;
    }
    const firstText = (first.negativeZero ? "-" : "") + fixed(current, scale, precision);
    // LAST bounds the sequence; hexadecimal LAST and discarded fractional digits must not widen it.
    let width = 0;
    if (equalWidth) {
      const discarded = scale - precision;
      const finishDigits = (finish < 0n ? -finish : finish).toString().length;
      const widthFinish = discarded >= finishDigits ? 0n : finish / 10n ** BigInt(discarded);
      width = Math.max(firstText.length, last.width === 0 ? 0 : ((last.negativeZero ? "-" : "") + fixed(widthFinish, precision, precision)).length, first.width + (precision ? precision + 1 : 0), last.width + (precision ? precision + 1 : 0));
    }
    if (precision > 0) {
      // GNU's default decimal format uses the same long-double arithmetic as -f.
      await floatingSequence(first, increment, last, { prefix: new Uint8Array(), suffix: new Uint8Array(), flags: equalWidth ? "0" : "", width, precision, kind: "f", grouping: false }, separator, numeric, session);
      return;
    }
    const canBatch = limits.maxOutputBytes === Infinity && limits.maxChunkBytes >= 16384 && limits.maxSteps === Infinity;
    let batch: Uint8Array[] = [];
    let batchSize = 0;
    let written = false;
    while (step > 0n ? current <= (last.infinity ?? finish) : current >= (last.infinity ?? finish)) {
      { const s = session.step(); if (s) await s; }
      let text = (!written && first.negativeZero ? "-" : "") + fixed(current, scale, precision);
      if (equalWidth) text = text.startsWith("-") ? "-" + text.slice(1).padStart(width - 1, "0") : text.padStart(width, "0");
      session.check(utf8ByteLength(text), limits.maxRecordBytes, "record");
      const bytes = bytesFrom(text);
      if (canBatch) {
        if (written) { batch.push(separator); batchSize += separator.length; }
        batch.push(bytes); batchSize += bytes.length;
        if (batchSize >= 16384) { await session.output(concatBytes(batch, batchSize)); batch = []; batchSize = 0; }
      } else {
        await session.output(written ? concatBytes([separator, bytes]) : bytes);
      }
      written = true;
      current += step;
    }
    if (written) {
      if (canBatch) { batch.push(bytesFrom("\n")); await session.output(concatBytes(batch, batchSize + 1)); }
      else await session.text("\n");
    }
  });
}
