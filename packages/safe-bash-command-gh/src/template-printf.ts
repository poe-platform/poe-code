export function templatePrint(value: unknown): string {
  if (value === undefined || value === null) return "<nil>";
  if (Array.isArray(value)) return `[${value.map(templatePrint).join(" ")}]`;
  if (typeof value === "object") return `map[${Object.keys(value).sort().map(key => `${key}:${templatePrint((value as Record<string, unknown>)[key])}`).join(" ")}]`;
  return String(value);
}

export function templatePrintf(format: unknown, args: readonly unknown[]): string {
  if (typeof format !== "string") throw new Error("printf expects a string format");
  let result = "";
  let argument = 0;
  for (let i = 0; i < format.length; i++) {
    if (format[i] !== "%") { result += format[i]; continue; }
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
    if (verb === "%") { result += "%"; continue; }
    if (!verb) { result += "%!(NOVERB)"; break; }
    if (argument >= args.length) { result += `%!${verb}(MISSING)`; continue; }
    const value = args[argument++];
    let text: string;
    switch (verb) {
      case "v": text = templatePrint(value); break;
      case "s":
      case "q": {
        if (typeof value !== "string") throw new Error(`printf %${verb} expects a string`);
        text = precision === undefined ? value : [...value].slice(0, precision).join("");
        if (verb === "q") text = JSON.stringify(text);
        break;
      }
      case "t":
        if (typeof value !== "boolean") throw new Error("printf %t expects a boolean");
        text = String(value); break;
      case "d": case "b": case "o": case "x": case "X": {
        if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`printf %${verb} expects an integer`);
        const radix = { d: 10, b: 2, o: 8, x: 16, X: 16 }[verb];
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
    const padding = Math.max(0, Number(width) - [...text].length);
    if (flags.includes("-")) text += " ".repeat(padding);
    else if (flags.includes("0") && typeof value === "number") {
      const sign = "+- ".includes(text[0]!) ? text[0]! : "";
      text = sign + "0".repeat(padding) + text.slice(sign.length);
    } else text = " ".repeat(padding) + text;
    result += text;
  }
  if (argument < args.length) throw new Error("printf received extra arguments");
  return result;
}
