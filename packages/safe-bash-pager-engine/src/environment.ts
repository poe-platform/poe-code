import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";

export function lessOptions(value: string): string[] {
  const args: string[] = [];
  for (let i = 0; i < value.length;) {
    if (" \t\r\n$".includes(value[i]!)) { i++; continue; }
    let option = "";
    if (value[i] !== "-" && value[i] !== "+") option = "-";
    while (i < value.length && !" \t\r\n$".includes(value[i]!)) {
      option += value[i++]!;
      const stringOption = option === "+/" || option === "++/" || option === "--pattern="
        || (!option.startsWith("--") && !option.startsWith("-+") && option.startsWith("-") && "pP".includes(option.at(-1)!));
      if (stringOption) {
        while (value[i] === " ") i++;
        const end = value.indexOf("$", i);
        option += value.slice(i, end < 0 ? undefined : end);
        i = end < 0 ? value.length : end + 1;
        break;
      }
      if (!option.startsWith("--") && "xz".includes(option.at(-1)!)) {
        while (i < value.length && " \t".includes(value[i]!)) i++;
        while (i < value.length && "0123456789,+-".includes(value[i]!)) option += value[i++]!;
        break;
      }
    }
    if (option === "--pattern") {
      while (i < value.length && " \t".includes(value[i]!)) i++;
      if (i < value.length) {
        const end = value.indexOf("$", i);
        option += "=" + value.slice(i, end < 0 ? undefined : end);
        i = end < 0 ? value.length : end + 1;
      }
    }
    args.push(option);
  }
  return args;
}

export function searchDecoder(env: Readonly<Record<string, string>>): TextDecoder | undefined {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG;
  const charset = (env.LESSCHARSET || (env.LESSCHARDEF ? "latin1" : undefined)
    || (locale ? locale.split(".")[1]?.split("@")[0] || "latin1" : "utf-8")).toLowerCase();
  // WHATWG's latin1 decoder is Windows-1252. Keep the actual byte values for
  // ISO-8859-1, ASCII and custom single-byte character classifications.
  if (["ascii", "latin1", "iso8859", "iso-8859-1", "iso8859-1"].includes(charset)) return undefined;
  const encoding = charset === "latin9" ? "iso-8859-15" : charset === "windows" ? "windows-1251" : charset;
  try {
    const decoder = new TextDecoder(encoding, { ignoreBOM: true });
    if (decoder.encoding.startsWith("utf-16")) throw new RangeError();
    return decoder;
  } catch {
    throw new PublicDiagnostic(`unsupported character set: ${charset}`);
  }
}
