import { enableColors, parseCustom, type CustomFormat } from "./custom.js";
import { FsError } from "safe-bash-contracts";
import { HexdumpError, type HexdumpCommandsOptions } from "./internal.js";
import { Lifecycle, Reader, fsDetail } from "./io.js";

const usage = "usage: hexdump [-bcCdovx] [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]\n       hd      [-bcdovx]  [-e fmt] [-f fmt_file] [-n length]\n               [-s skip] [file ...]";

export type Format = "default" | "C" | "b" | "c" | "d" | "o" | "x" | "X";

const longOptions: Readonly<Record<string, string>> = {
  "--one-byte-octal": "b", "--one-byte-char": "c", "--canonical": "C",
  "--two-bytes-decimal": "d", "--two-bytes-octal": "o", "--two-bytes-hex": "x",
  "--one-byte-hex": "X", "--no-squeezing": "v",
  "--color": "L", "--help": "h", "--version": "V",
  "--length": "n", "--skip": "s", "--format": "e", "--format-file": "f",
};

export interface Parsed {
  readonly ordered: readonly (Format | CustomFormat)[];
  readonly custom: readonly CustomFormat[];
  readonly files: readonly string[];
  readonly formats: readonly Format[];
  readonly verbose: boolean;
  readonly skip: number;
  readonly count: number;
  readonly dialect: HexdumpCommandsOptions["dialect"];
}

function number(text: string, skip: boolean, dialect: HexdumpCommandsOptions["dialect"]): number {
  let offset = 0;
  while (offset < text.length && " \t\n\r\v\f".includes(text[offset]!)) offset++;
  const negative = text[offset] === "-";
  if (negative || text[offset] === "+") offset++;
  let base = 10;
  if ((skip || dialect !== "bsd") && text[offset] === "0") {
    base = 8;
    if ((text[offset + 1] === "x" || text[offset + 1] === "X") && "0123456789abcdef".includes((text[offset + 2] ?? "!").toLowerCase())) { base = 16; offset += 2; }
  }
  let value = 0;
  const start = offset;
  for (; offset < text.length; offset++) {
    const digit = "0123456789abcdef".indexOf(text[offset]!.toLowerCase());
    if (digit < 0 || digit >= base) break;
    value = value * base + digit;
    if (!Number.isSafeInteger(value)) throw new HexdumpError(`${text}: numeric value exceeds safe integer range`);
  }
  if (negative && value !== 0) throw new HexdumpError(`${text}: bad ${skip ? "skip" : "length"} value`);
  if (dialect === "util-linux") {
    const suffix = text.slice(offset);
    let multiplier = suffix === "b" ? 512 : 1;
    if (suffix !== "" && suffix !== "b") {
      const power = "KMGTPEZY".indexOf(suffix[0] === "k" ? "K" : suffix[0]!) + 1;
      const tail = suffix.slice(1);
      if (!power || (tail !== "" && tail !== "B" && tail !== "iB")) throw new HexdumpError(`${text}: bad ${skip ? "skip" : "length"} value`);
      multiplier = (tail === "B" ? 1000 : 1024) ** power;
    }
    if (offset === start || negative) throw new HexdumpError(`${text}: bad ${skip ? "skip" : "length"} value`);
    value *= multiplier;
  } else if (skip || dialect !== "bsd") value *= ({ b: 512, k: 1024, m: 1_048_576 } as Record<string, number>)[text[offset] ?? ""] ?? 1;
  if (!Number.isSafeInteger(value)) throw new HexdumpError(`${text}: numeric value exceeds safe integer range`);
  return value;
}

export async function parse(lifecycle: Lifecycle, name: string, dialect: HexdumpCommandsOptions["dialect"]): Promise<Parsed | string> {
  const { budget } = lifecycle;
  const args = budget.arguments();
  const files: string[] = [];
  const custom: CustomFormat[] = [];
  const formats: Format[] = name === "hd" && dialect !== "util-linux" ? ["C"] : [];
  const ordered: (Format | CustomFormat)[] = [...formats];
  let color = "never";
  let verbose = false, ended = false, skip = 0, count = Infinity;
  for (let index = 0; index < args.length; index++) {
    let argument = args[index]!;
    if (!ended && argument === "--") { ended = true; continue; }
    if (ended || argument === "-" || !argument.startsWith("-")) {
      files.push(argument);
      if (budget.context.env.POSIXLY_CORRECT !== undefined) ended = true;
      continue;
    }
    let longParameter: string | undefined;
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const option = equals < 0 ? argument : argument.slice(0, equals);
      let flag = Object.hasOwn(longOptions, option) ? longOptions[option] : undefined;
      if (!flag) {
        for (const [name, candidate] of Object.entries(longOptions)) {
          if (!name.startsWith(option)) continue;
          if (flag) throw new HexdumpError(`option '${option}' is ambiguous`);
          flag = candidate;
        }
      }
      if (!flag) throw new HexdumpError(`unrecognized option '${option}'`);
      if (equals >= 0) {
        if (!"nsefL".includes(flag)) throw new HexdumpError(`option '${option}' does not allow an argument`);
        longParameter = argument.slice(equals + 1);
        if (longParameter === "" && (flag === "n" || flag === "s")) throw new HexdumpError(`option '${option}' requires a number`);
      }
      argument = "-" + flag;
    }
    for (let offset = 1; offset < argument.length; offset++) {
      budget.charge();
      const flag = argument[offset]!;
      if (flag === "h") return `Usage: ${name} [options] [file ...]
Display input bytes in hexadecimal, decimal, octal, or ASCII.

  -b, --one-byte-octal       one-byte octal display
  -X, --one-byte-hex         one-byte hexadecimal display
  -c, --one-byte-char        one-byte character display
  -C, --canonical           hexadecimal and ASCII display
  -d, --two-bytes-decimal    two-byte decimal display
  -o, --two-bytes-octal      two-byte octal display
  -x, --two-bytes-hex        two-byte hexadecimal display
  -e, --format <format>     custom output format
  -f, --format-file <file>  read formats from a virtual file
  -L, --color[=<mode>]      interpret _L[color] format units
                           auto, always, or never (default: never)
  -n, --length <length>     read at most this many bytes
  -s, --skip <offset>       skip this many input bytes
  -v, --no-squeezing        show repeated rows
  -h, --help                display this help and exit
  -V, --version             display implementation information and exit
`;
      if (flag === "V") return `${name} (safe-bash virtual implementation)\n`;
      if (flag === "L") {
        color = longParameter ?? (argument.slice(offset + 1) || "auto");
        if (!["auto", "always", "never"].includes(color)) throw new HexdumpError(`unsupported color mode: ${color}`);
        break;
      }
      if (flag === "v") verbose = true;
      else if (flag === "C" || flag === "b" || flag === "c" || flag === "d" || flag === "o" || flag === "x" || flag === "X") {
        if (name === "hd" && dialect !== "util-linux" && flag === "C") throw new HexdumpError(usage, true);
        budget.check(custom.length + formats.length + 1, budget.limits.maxFormats, "format count");
        formats.push(flag);
        ordered.push(flag);
      } else if (flag === "n" || flag === "s") {
        const parameter = longParameter ?? (argument.slice(offset + 1) || args[++index]);
        if (parameter === undefined) throw new HexdumpError(`${name}: option requires an argument -- '${flag}'\n${usage}`, true);
        if (flag === "n") count = number(parameter, false, dialect);
        else skip = number(parameter, true, dialect);
        break;
      } else if (flag === "e") {
        const parameter = longParameter ?? (argument.slice(offset + 1) || args[++index]);
        if (parameter === undefined) throw new HexdumpError("-e requires a format");
        budget.check(custom.length + formats.length + 1, budget.limits.maxFormats, "format count");
        const format = parseCustom(parameter, budget);
        custom.push(format);
        ordered.push(format);
        break;
      } else if (flag === "f") {
        const parameter = longParameter ?? (argument.slice(offset + 1) || args[++index]);
        if (parameter === undefined) throw new HexdumpError("-f requires a format file");
        const reader = new Reader(parameter, lifecycle);
        let line = "", comment = false;
        try {
          await reader.open(0, Infinity);
          for (;;) {
            const next = reader.get();
            const byte = typeof next === "number" ? next : await next;
            if (byte < 0 || byte === 10) {
              if (line) {
                budget.check(custom.length + formats.length + 1, budget.limits.maxFormats, "format count");
                const format = parseCustom(line, budget);
                custom.push(format);
                ordered.push(format);
                budget.retain(-line.length * 2);
                line = "";
              }
              comment = false;
              if (byte < 0) break;
            } else if (!comment) {
              const character = String.fromCharCode(byte);
              if (!line && " \t\r\v\f".includes(character)) continue;
              if (!line && character === "#") { comment = true; continue; }
              budget.retain(2);
              line += character;
            }
          }
          await lifecycle.operation(() => reader.close());
        } catch (error) {
          budget.signal.throwIfAborted();
          if (error instanceof FsError) throw new HexdumpError(`${parameter}: ${fsDetail(error)}`);
          throw error;
        } finally { budget.retain(-line.length * 2); }
        break;
      }
      else throw new HexdumpError(`unsupported option -- '${flag}'`);
    }
  }
  if (ordered.length === 0) {
    const format = name === "hd" ? "C" : "default";
    formats.push(format);
    ordered.push(format);
  }
  if (custom.length && (color === "always" || (color === "auto" && budget.context.env.TERM !== "dumb" && budget.context.shellPredicates?.terminal(1)))) {
    budget.assertOpen();
    for (const format of custom) enableColors(format, budget);
  }
  return { ordered, custom, files, formats, verbose, skip, count, dialect };
}
