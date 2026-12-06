import { yieldTurn } from "safe-bash-contracts/yield";
import { decoder, UsageError } from "safe-bash-io-engine/internal";

interface PrintfDirective {
  readonly end: number;
  readonly flags: string;
  readonly width: number | "*";
  readonly precision: number | "*" | undefined;
  readonly specifier: string;
  readonly wide?: boolean;
  readonly timeFormat?: string;
  readonly warning?: string;
}

// Scan cooperatively, including repeated flags and leading zeroes.
export async function parsePrintfDirective(format: string | Uint8Array, start: number, signal: AbortSignal): Promise<PrintfDirective> {
  signal.throwIfAborted();
  let offset = start + 1;
  const character = (): string => {
    return typeof format === "string" ? format.charAt(offset) : offset < format.length ? String.fromCharCode(format[offset]!) : "";
  };
  let flags = "";
  let current = character();
  while (current && "-+ #0'".includes(current)) {
    if (!flags.includes(current)) flags += current;
    offset++;
    if ((offset - start) % 1024 === 0) await yieldTurn(signal);
    current = character();
  }
  const field = async (): Promise<number | "*"> => {
    if (character() === "*") { offset++; return "*"; }
    let result = 0;
    for (let digit = character(); digit >= "0" && digit <= "9"; digit = character()) {
      result = result * 10 + Number(digit);
      offset++;
      if ((offset - start) % 1024 === 0) await yieldTurn(signal);
    }
    return result;
  };
  const width = await field();
  let precision: number | "*" | undefined;
  if (character() === ".") { offset++; precision = await field(); }
  if (character() === "(") {
    const beginning = ++offset;
    let depth = 1;
    while (character()) {
      if (character() === "(") depth++;
      else if (character() === ")" && --depth === 0) break;
      offset++;
      if ((offset - start) % 1024 === 0) await yieldTurn(signal);
    }
    const timeFormat = typeof format === "string" ? format.slice(beginning, offset) : decoder.decode(format.subarray(beginning, offset));
    if (character() === ")") {
      offset++;
      if (character() === "T") return { end: offset + 1, flags, width, precision, specifier: "T", timeFormat };
    }
    return { end: start + 1, flags, width, precision, specifier: "%", warning: `warning: \`${character() || "\0"}': invalid time format specification` };
  }
  let wide = false;
  for (let modifier = character(); modifier && "hlLjzt".includes(modifier); modifier = character()) {
    wide ||= modifier === "l";
    offset++;
    if ((offset - start) % 1024 === 0) await yieldTurn(signal);
  }
  const specifier = character();
  if (!specifier) {
    const end = start + 64;
    const preview = typeof format === "string" ? format.slice(start, end) : decoder.decode(format.subarray(start, end));
    throw new UsageError(`\`${preview}${format.length > end ? "..." : ""}': missing format character`);
  }
  if (!"nsbqQcCSdiouxXfFeEgGaA".includes(specifier)) throw new UsageError(`\`${specifier}': invalid format character`);
  return { end: offset + 1, flags, width, precision, specifier, wide };
}
