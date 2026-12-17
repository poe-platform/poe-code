import type { CommandContext } from "safe-bash-contracts";

export function localeEncoding(env: CommandContext["env"]): string {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "C";
  if (locale === "C" || locale === "POSIX") return "ANSI_X3.4-1968";
  const codeset = locale.split("@")[0]!.split(".")[1]?.toUpperCase() ?? locale;
  if (codeset === "UTF8") return "UTF-8";
  if (["ASCII", "US-ASCII", "ANSI_X3.4-1968"].includes(codeset)) return "ANSI_X3.4-1968";
  if (["ISO8859-1", "ISO-8859-1", "LATIN1", "LATIN-1"].includes(codeset)) return "ISO-8859-1";
  return codeset;
}
