const version = "pdfunite version 24.08.0\nCopyright 2005-2024 The Poppler Developers - http://poppler.freedesktop.org\nCopyright 1996-2011, 2022 Glyph & Cog, LLC\n";
const usage = "Usage: pdfunite [options] <PDF-sourcefile-1>..<PDF-sourcefile-n> <PDF-destfile>\n" +
  "  -v             : print copyright and version info\n" +
  "  -h             : print usage information\n" +
  "  -help          : print usage information\n" +
  "  --help         : print usage information\n" +
  "  -?             : print usage information\n";

export function* parsePdfuniteArguments(argv: readonly string[]): Generator<void, { paths: string[] } | { exitCode: number; stdout: string; stderr: string }, void> {
  const paths: string[] = [];
  let printVersion = false, printHelp = false, options = true;
  for (let i = 0; i < argv.length; i++) {
    if (i % 64 === 0) yield;
    const arg = argv[i]!;
    if (options && arg === "--") options = false;
    else if (options && arg === "-v") printVersion = true;
    else if (options && ["-h", "-help", "--help", "-?"].includes(arg)) printHelp = true;
    else paths.push(arg);
  }
  if (printVersion || printHelp || paths.length < 2) {
    return { exitCode: printVersion || printHelp ? 0 : 99, stdout: "", stderr: version + (printVersion ? "" : usage) };
  }
  return { paths };
}
