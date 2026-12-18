import { Budget, IconvError } from "./internal.js";

export type Encoding = "ascii" | "latin1" | "utf8" | "utf16" | "utf16le" | "utf16be"
  | "windows1252" | "latin2" | "latin9" | "utf32" | "utf32le" | "utf32be" | "sjis" | "eucjp";
export interface Parsed {
  readonly from: Encoding;
  readonly to: Encoding;
  readonly discard: boolean;
  readonly transliterate: false | "C" | "default" | "de";
  readonly verbose: boolean;
  readonly output: string | undefined;
  readonly files: readonly string[];
}

const aliases: Record<string, Encoding> = {
  ASCII: "ascii", "US-ASCII": "ascii", "ANSI_X3.4-1968": "ascii",
  LATIN1: "latin1", "LATIN-1": "latin1", "ISO-8859-1": "latin1", "ISO8859-1": "latin1",
  CP819: "latin1", "ISO_8859-1": "latin1", L1: "latin1", CSISOLATIN1: "latin1",
  UTF8: "utf8", "UTF-8": "utf8", UTF16: "utf16", "UTF-16": "utf16",
  UTF16LE: "utf16le", "UTF-16LE": "utf16le", UTF16BE: "utf16be", "UTF-16BE": "utf16be",
  "WINDOWS-1252": "windows1252", CP1252: "windows1252",
  LATIN2: "latin2", "LATIN-2": "latin2", "ISO-8859-2": "latin2", "ISO8859-2": "latin2",
  LATIN9: "latin9", "LATIN-9": "latin9", "ISO-8859-15": "latin9", "ISO8859-15": "latin9",
  UTF32: "utf32", "UTF-32": "utf32", UTF32LE: "utf32le", "UTF-32LE": "utf32le", UTF32BE: "utf32be", "UTF-32BE": "utf32be",
  SHIFT_JIS: "sjis", "SHIFT-JIS": "sjis", SJIS: "sjis", MS_KANJI: "sjis",
  "EUC-JP": "eucjp", EUCJP: "eucjp", UJIS: "eucjp",
};

export function encoding(value: string): Encoding {
  const key = value.toUpperCase();
  if (key.includes("//")) throw new IconvError(`unsupported encoding suffix: ${value}`);
  const result = Object.hasOwn(aliases, key) ? aliases[key] : undefined;
  if (!result) throw new IconvError(`unsupported encoding: ${value}`);
  return result;
}

const usage = "Usage: iconv [-lcs?V] [-f NAME] [-t NAME] [-o FILE] [--from-code=NAME]\n" +
  "             [--to-code=NAME] [--list] [--output=FILE] [--silent] [--verbose]\n" +
  "             [--help] [--usage] [--version] [FILE...]\n";
const information: Record<string, string> = {
  l: Object.keys(aliases).sort().map(name => `${name}//\n`).join(""),
  "?": usage + "Convert text using the safe-bash bounded encoding engine.\n" +
    "  -f, --from-code=NAME  input encoding\n  -t, --to-code=NAME    output encoding\n" +
    "  -l, --list            list supported encodings and aliases\n" +
    "  -c                    omit invalid characters\n  -o, --output=FILE     virtual output file (- for stdout)\n" +
    "  -s, --silent          suppress warnings\n      --verbose         report input operands\n" +
    "  -?, --help            show help\n      --usage           show usage\n  -V, --version         show engine identity\n",
  V: "iconv (safe-bash bounded encoding engine)\n",
};

export function parse(budget: Budget): Parsed | { readonly information: string } {
  const args = budget.arguments();
  let from: string | undefined, to: string | undefined, output: string | undefined, discard = false, ended = false;
  let verbose = false;
  const files: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    budget.charge(argument.length + 1);
    if (ended || argument === "-" || !argument.startsWith("-")) { files.push(argument); continue; }
    if (argument === "--") { ended = true; continue; }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const prefix = equals < 0 ? argument : argument.slice(0, equals);
      const matches = ["--from-code", "--to-code", "--output", "--list", "--help", "--version", "--usage", "--silent", "--verbose"]
        .filter(option => option.startsWith(prefix));
      if (matches.length !== 1) throw new IconvError(`${matches.length ? "ambiguous" : "unsupported"} option: ${argument}`, 64);
      const option = matches[0]!;
      if (option !== "--from-code" && option !== "--to-code" && option !== "--output") {
        if (equals >= 0) throw new IconvError(`option '${option}' doesn't allow an argument`, 64);
        if (option === "--list") return { information: information.l! };
        if (option === "--help") return { information: information["?"]! };
        if (option === "--version") return { information: information.V! };
        if (option === "--usage") return { information: usage };
        if (option === "--verbose") verbose = true;
        continue;
      }
      const value = equals < 0 ? args[++index] : argument.slice(equals + 1);
      if (value === undefined) throw new IconvError(`option '${option}' requires an argument`, 64);
      if (option === "--from-code") from = value;
      else if (option === "--to-code") to = value;
      else output = value;
      continue;
    }
    for (let offset = 1; offset < argument.length; offset++) {
      const flag = argument[offset]!;
      if (Object.hasOwn(information, flag)) return { information: information[flag]! };
      if (flag === "c") { discard = true; continue; }
      if (flag === "s") continue;
      if (flag !== "f" && flag !== "t" && flag !== "o") throw new IconvError(`invalid option -- '${flag}'`, 64);
      const value = argument.slice(offset + 1) || args[++index];
      if (value === undefined) throw new IconvError(`option requires an argument -- '${flag}'`, 64);
      if (flag === "f") from = value;
      else if (flag === "t") to = value;
      else output = value;
      break;
    }
  }
  // GNU iconv ignores source suffixes; only target suffixes affect conversion.
  from = from?.split("//", 1)[0];
  let transliterate: Parsed["transliterate"] = false;
  if (to !== undefined) {
    const [name, ...suffixes] = to.split("//");
    for (const group of suffixes) {
      for (const suffix of group.toUpperCase().split(",")) {
        if (suffix === "TRANSLIT") transliterate = "C";
        else if (suffix === "IGNORE") discard = true;
        else if (suffix) throw new IconvError(`unsupported encoding suffix: ${to}`);
      }
    }
    to = name!;
  }
  if (!from || !to || transliterate) {
    const env = budget.context.env;
    budget.assertOpen();
    let locale = "";
    for (const name of ["LC_ALL", "LC_CTYPE", "LANG"]) {
      locale = env[name] || "";
      budget.assertOpen();
      budget.check(locale.length, budget.limits.maxArgumentBytes, "locale bytes");
      budget.charge(locale.length + 1);
      if (locale) break;
    }
    locale ||= "C";
    const [name] = locale.split("@", 1);
    const dot = name!.indexOf(".");
    const codeset = dot < 0 ? "" : name!.slice(dot + 1).toUpperCase();
    const plain = locale === "C" || locale === "POSIX";
    const supported = plain || Object.hasOwn(aliases, codeset);
    if (!supported) {
      if (transliterate) throw new IconvError(`unsupported transliteration locale: ${locale}; supported: C, POSIX, locales with supported codesets, or unset`);
      throw new IconvError(`unsupported default encoding locale: ${locale}; specify -f and -t`);
    }
    if (transliterate && !plain) {
      const language = name!.slice(0, dot).split("_", 1)[0];
      transliterate = language === "de" ? "de" : "default";
    }
    const fallback = plain ? "ASCII" : codeset;
    from ||= fallback; to ||= fallback;
  }
  return { from: encoding(from), to: encoding(to), discard, transliterate, files: files.length ? files : ["-"], output, verbose };
}
