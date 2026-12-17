import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
import { getCommandArguments, type CommandContext } from "safe-bash-contracts";

export const wordMax = (1n << 64n) - 1n;
export const countMax = wordMax;
const unsignedMaximum = wordMax;
export class Diagnostic extends Error {
  constructor(message: string, readonly bytes?: Uint8Array) { super(message); }
}
class ShufDiagnostic extends Diagnostic {
  constructor(detail: string, usage = false) {
    const bytes = Uint8Array.from(`shuf: ${detail}\n${usage ? "Try 'shuf --help' for more information.\n" : ""}`, character => character.charCodeAt(0));
    super(new TextDecoder().decode(bytes), bytes);
  }
}

export function unicodeLocale(context: CommandContext): boolean {
  const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
  return locale.endsWith("utf-8") || locale.endsWith("utf8");
}

function rawQuote(text: string, unicode: boolean): string {
  return Array.from(quoteBytes(Uint8Array.from(text, character => character.charCodeAt(0)), false, unicode), byte => String.fromCharCode(byte)).join("");
}

function decimal(text: string, count: boolean, unicode: boolean, argument = text): bigint {
  let offset = 0;
  while (text.charCodeAt(offset) === 32 || text.charCodeAt(offset) >= 9 && text.charCodeAt(offset) <= 13) offset++;
  if (text[offset] === "+") offset++;
  const start = offset;
  let value = 0n;
  while (text.charCodeAt(offset) >= 48 && text.charCodeAt(offset) <= 57) {
    value = value > unsignedMaximum ? unsignedMaximum + 1n : value * 10n + BigInt(text.charCodeAt(offset) - 48);
    offset++;
  }
  if (offset === start || offset !== text.length || !count && value > unsignedMaximum) {
    throw new ShufDiagnostic(`invalid ${count ? "line count" : "input range"}: ${rawQuote(argument, unicode)}${!count && offset === text.length && value > unsignedMaximum ? ": Value too large for defined data type" : ""}`);
  }
  return value;
}

interface Settings {
  echo: boolean;
  repeat: boolean;
  separator: number;
  count: bigint;
  hasCount: boolean;
  operands: number[];
  range?: { low: bigint; length: bigint };
  output?: string;
  random?: string;
  information?: string;
}

function parseSettings(context: CommandContext): Settings {
  const unicode = unicodeLocale(context);
  const carrier = getCommandArguments(context);
  const args = context.args.map((_argument, index) => Array.from(carrier.bytes(index)!, byte => String.fromCharCode(byte)).join(""));
  const settings: Settings = { echo: false, repeat: false, separator: 10, count: unsignedMaximum, hasCount: false, operands: [] };
  const long: Readonly<Record<string, string>> = { echo: "e", "input-range": "i", "head-count": "n", output: "o", "random-source": "random", repeat: "r", "zero-terminated": "z", help: "help", version: "version" };
  const apply = (key: string, value = ""): void => {
    if (key === "e") settings.echo = true;
    else if (key === "r") settings.repeat = true;
    else if (key === "z") settings.separator = 0;
    else if (key === "help" || key === "version") settings.information = key;
    else if (key === "n") { const number = decimal(value, true, unicode); settings.hasCount = true; if (number < settings.count) settings.count = number; }
    else if (key === "i") {
      if (settings.range) throw new ShufDiagnostic("multiple -i options specified");
      const dash = value.indexOf("-");
      const low = dash < 0 ? unsignedMaximum : decimal(value.slice(0, dash), false, unicode, value);
      const high = decimal(value.slice(dash + 1), false, unicode, value);
      const length = high - low + 1n;
      if (dash < 0 || length < 0n || length > unsignedMaximum) throw new ShufDiagnostic(`invalid input range: ${rawQuote(value, unicode)}`);
      settings.range = { low, length };
    } else {
      const property = key === "o" ? "output" : "random";
      if (settings[property] !== undefined && settings[property] !== value) throw new ShufDiagnostic(`multiple ${property === "output" ? "output files" : "random sources"} specified`);
      settings[property] = value;
    }
  };
  let stopped = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (stopped || argument === "-" || !argument.startsWith("-")) {
      settings.operands.push(index);
      if (context.env.POSIXLY_CORRECT !== undefined) stopped = true;
    } else if (argument === "--") stopped = true;
    else if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const matches = Object.keys(long).filter(candidate => candidate.startsWith(name));
      const selected = Object.hasOwn(long, name) ? name : matches.length === 1 ? matches[0] : undefined;
      if (!selected) throw new ShufDiagnostic(matches.length > 1 ? `option '${argument}' is ambiguous; possibilities: ${matches.map(candidate => `'--${candidate}'`).join(" ")}` : `unrecognized option '${argument}'`, true);
      const key = long[selected]!;
      const required = ["i", "n", "o", "random"].includes(key);
      if (!required && equals >= 0) throw new ShufDiagnostic(`option '--${selected}' doesn't allow an argument`, true);
      const value = required ? equals < 0 ? args[++index] : argument.slice(equals + 1) : "";
      if (value === undefined) throw new ShufDiagnostic(`option '--${selected}' requires an argument`, true);
      apply(key, value);
    } else {
      for (let position = 1; position < argument.length; position++) {
        const key = argument[position]!;
        if (!"einorz".includes(key)) throw new ShufDiagnostic(`invalid option -- '${key}'`, true);
        let value = "";
        if ("ino".includes(key)) {
          const supplied = argument.slice(position + 1) || args[++index];
          if (supplied === undefined) throw new ShufDiagnostic(`option requires an argument -- '${key}'`, true);
          value = supplied;
          position = argument.length;
        }
        apply(key, value);
      }
    }
    if (settings.information) return settings;
  }
  if (settings.echo && settings.range) throw new ShufDiagnostic("cannot combine -e and -i options", true);
  const maximum = settings.range ? 0 : settings.echo ? Infinity : 1;
  if (settings.operands.length > maximum) throw new ShufDiagnostic(`extra operand ${rawQuote(args[settings.operands[maximum]!]!, unicode)}`, true);
  return settings;
}

export function quote(value: string | Uint8Array, unicode = false): string {
  const bytes = typeof value === "string" ? Uint8Array.from(value, character => character.charCodeAt(0)) : value;
  return new TextDecoder("utf-8", {ignoreBOM: true}).decode(quoteBytes(bytes, false, unicode));
}
export function fileQuote(value: string, unicode = false): string {
  return new TextDecoder("utf-8", {ignoreBOM: true}).decode(quoteBytes(Uint8Array.from(value, character => character.charCodeAt(0)), "filename", unicode));
}
export function parse(context: CommandContext) {
  const settings = parseSettings(context);
  return {
    echo: settings.echo, repeat: settings.repeat, delimiter: settings.separator, count: settings.count,
    hasCount: settings.hasCount, operands: settings.operands,
    range: settings.range ? { low: settings.range.low, size: settings.range.length } : undefined,
    output: settings.output, random: settings.random, action: settings.information,
  };
}
