import { FormatOutput, formatJson } from "./format-output.js";

export function* templatePrint(value: unknown, output: FormatOutput): Generator<void> {
  yield;
  if (value === undefined || value === null) { output.append("<nil>"); return; }
  if (Array.isArray(value)) {
    output.append("[");
    for (let i = 0; i < value.length; i++) {
      if (i) output.append(" ");
      yield* templatePrint(value[i], output);
    }
    output.append("]");
  } else if (typeof value === "object") {
    output.append("map[");
    let count = 0;
    for (const key of Object.keys(value).sort()) {
      if (count++) output.append(" ");
      output.append(key);
      output.append(":");
      yield* templatePrint((value as Record<string, unknown>)[key], output);
    }
    output.append("]");
  } else output.append(String(value));
}

export function* templatePrintf(format: unknown, args: readonly unknown[], maxBytes = Infinity, signal?: AbortSignal): Generator<void, string> {
  if (typeof format !== "string") throw new Error("printf expects a string format");
  const result = new FormatOutput(maxBytes, signal);
  let argument = 0;
  for (let i = 0; i < format.length; i++) {
    yield;
    if (format[i] !== "%") { result.append(format[i]!); continue; }
    i++;
    let flags = "";
    while (format[i] && "+-# 0".includes(format[i]!)) flags += format[i++];
    let width = "";
    while (format[i]! >= "0" && format[i]! <= "9") width += format[i++];
    let precision: number | undefined;
    if (format[i] === ".") {
      i++;
      let digits = "";
      while (format[i]! >= "0" && format[i]! <= "9") digits += format[i++];
      precision = Number(digits);
    }
    // Go's fmt bounds widths and precisions at one million too.
    if (Number(width) > 1_000_000 || (precision ?? 0) > 1_000_000) throw new Error("printf width or precision exceeds limit");
    const verb = format[i];
    if (verb === "%") { result.append("%"); continue; }
    if (!verb) { result.append("%!(NOVERB)"); break; }
    if (argument >= args.length) { result.append(`%!${verb}(MISSING)`); continue; }
    result.check(Number(width));
    const value = args[argument++];
    let text: string;
    switch (verb) {
      case "v": {
        const printed = new FormatOutput(result.remaining, signal);
        yield* templatePrint(value, printed);
        text = printed.text;
        break;
      }
      case "s":
      case "q": {
        if (typeof value !== "string") throw new Error(`printf %${verb} expects a string`);
        text = value;
        if (precision !== undefined) {
          let end = 0, count = 0;
          for (const char of value) {
            yield;
            if (count++ === precision) break;
            end += char.length;
          }
          text = value.slice(0, end);
        }
        if (verb === "q") {
          const quoted = new FormatOutput(result.remaining, signal);
          yield* formatJson(text, quoted);
          text = quoted.text;
        }
        break;
      }
      case "t":
        if (typeof value !== "boolean") throw new Error("printf %t expects a boolean");
        text = String(value); break;
      case "d": case "b": case "o": case "x": case "X": {
        if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`printf %${verb} expects an integer`);
        const radix = { d: 10, b: 2, o: 8, x: 16, X: 16 }[verb];
        result.check(precision ?? 0);
        text = Math.abs(value).toString(radix).padStart(precision ?? 0, "0");
        if (verb === "X") text = text.toUpperCase();
        if (flags.includes("#")) text = (verb === "x" ? "0x" : verb === "X" ? "0X" : verb === "o" ? "0" : verb === "b" ? "0b" : "") + text;
        if (value < 0) text = "-" + text;
        break;
      }
      case "f": case "F": case "e": case "E": case "g": case "G": {
        if (typeof value !== "number") throw new Error(`printf %${verb} expects a number`);
        if ((precision ?? 6) > 100) throw new Error("printf floating point precision exceeds limit");
        text = verb === "f" || verb === "F" ? value.toFixed(precision ?? 6) :
          verb === "e" || verb === "E" ? value.toExponential(precision ?? 6) :
          precision === undefined ? String(value) : Number(value.toPrecision(Math.max(1, precision))).toString();
        const exponent = text.indexOf("e");
        if (exponent !== -1) text = text.slice(0, exponent + 2) + text.slice(exponent + 2).padStart(2, "0");
        if (verb === "E" || verb === "G") text = text.toUpperCase();
        break;
      }
      default: throw new Error(`unsupported printf verb: ${verb}`);
    }
    if (typeof value === "number" && value >= 0 && (flags.includes("+") || flags.includes(" "))) text = (flags.includes("+") ? "+" : " ") + text;
    let characters = 0;
    for (const ignored of text) { yield; characters++; }
    const padding = Math.max(0, Number(width) - characters);
    const admitted = new FormatOutput(result.remaining, signal);
    admitted.append(text);
    admitted.check(padding);
    if (flags.includes("-")) text += " ".repeat(padding);
    else if (flags.includes("0") && typeof value === "number") {
      const sign = "+- ".includes(text[0]!) ? text[0]! : "";
      text = sign + "0".repeat(padding) + text.slice(sign.length);
    } else text = " ".repeat(padding) + text;
    result.append(text);
  }
  if (argument < args.length) throw new Error("printf received extra arguments");
  return result.text;
}
