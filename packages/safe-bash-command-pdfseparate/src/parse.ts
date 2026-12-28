const version = "pdfseparate version 24.08.0\nCopyright 2005-2024 The Poppler Developers - http://poppler.freedesktop.org\nCopyright 1996-2011, 2022 Glyph & Cog, LLC\n";
const usage = `${version}Usage: pdfseparate [options] <PDF-sourcefile> <PDF-pattern-destfile>
  -f <int>       : first page to extract
  -l <int>       : last page to extract
  -v             : print copyright and version info
  -h             : print usage information
  -help          : print usage information
  --help         : print usage information
  -?             : print usage information
`;

export function parsePdfseparateSpec(pattern: string, multiplePages: boolean): {
  format(pageNumber: number): string;
} | { error: string } {
  let prefix = "", suffix = "", hasPageSpec = false, invalid = false, width = 0;
  for (let i = 0; i < pattern.length; i++) {
    const literal = pattern[i]!;
    if (literal === "%") {
      if (pattern[i + 1] === "%") i++;
      else {
        const padded = pattern[i + 1] === "0" && pattern[i + 2]! >= "2" && pattern[i + 2]! <= "9" && pattern[i + 3] === "d";
        if (pattern[i + 1] === "d" || padded) {
          if (hasPageSpec) invalid = true;
          hasPageSpec = true;
          width = padded ? Number(pattern[i + 2]) : 0;
          i += padded ? 3 : 1;
        } else invalid = true;
        continue;
      }
    }
    if (hasPageSpec) suffix += literal;
    else prefix += literal;
  }
  if (multiplePages && !hasPageSpec) return { error: `Syntax Error: '${pattern}' must contain '%d' (or any variant respecting printf format) if more than one page should be extracted, in order to print the page number\n` };
  if (invalid) return { error: `Syntax Error: '${pattern}' can only contain one '%d' pattern\n` };
  return {
    format(pageNumber: number): string {
      return prefix + (hasPageSpec ? String(pageNumber).padStart(width, "0") : "") + suffix;
    },
  };
}

export interface PdfseparatePlan { firstPage: number; lastPage: number; srcPath: string; pattern: string; }
export interface PdfseparateResult { exitCode: number; stdout: string; stderr: string; }
export function parsePdfseparateArgs(argv: readonly string[]): PdfseparatePlan | PdfseparateResult {
    let firstPage = 1;
    let lastPage = 0;
    const positionals: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === "-v" || arg === "--version") return { exitCode: 0, stdout: "", stderr: version };
        if (["-h", "-help", "--help", "-?"].includes(arg)) return { exitCode: 0, stdout: "", stderr: usage };
        if (arg === "--") { positionals.push(...argv.slice(i + 1)); break; }
        if (arg === "-f" || arg === "-l") {
          const token = argv[++i];
          const digits = token?.startsWith("-") || token?.startsWith("+") ? token.slice(1) : token;
          if (!digits || [...digits].some(c => c < "0" || c > "9") || !Number.isSafeInteger(Number(token))) return { exitCode: 99, stdout: "", stderr: usage };
          if (arg === "-f") firstPage = Number(token) || 1;
          else lastPage = Number(token);
          continue;
        }
        if (arg.startsWith("-")) return { exitCode: 99, stdout: "", stderr: usage };
        positionals.push(arg);
    }
    if (positionals.length !== 2) {
        return {
            exitCode: 99,
            stdout: "",
            stderr: usage
        };
    }
    const srcPath = positionals[0]!;
    const pattern = positionals[1]!;
    return { firstPage, lastPage, srcPath, pattern };
}
