import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdfuniteCommand, runPdfuniteCli } from "./index.js";

// Poppler 24.08.0: utils/pdfunite.cc, utils/parseargs.cc and poppler-config.h.
const version = "pdfunite version 24.08.0\nCopyright 2005-2024 The Poppler Developers - http://poppler.freedesktop.org\nCopyright 1996-2011, 2022 Glyph & Cog, LLC\n";
const help = version + "Usage: pdfunite [options] <PDF-sourcefile-1>..<PDF-sourcefile-n> <PDF-destfile>\n" +
  "  -v             : print copyright and version info\n" +
  "  -h             : print usage information\n" +
  "  -help          : print usage information\n" +
  "  --help         : print usage information\n" +
  "  -?             : print usage information\n";

for (const [args, exitCode, stderr] of [
  [[], 99, help],
  [["in.pdf"], 99, help],
  [["--version"], 99, help],
  ...["-h", "-help", "--help", "-?"].map(flag => [[flag], 0, help] as const),
  [["-v"], 0, version],
  [["-h", "-v"], 0, version],
  [["-v", "-h"], 0, version],
  [["-unknown", "--help"], 0, help],
  [["-unknown", "-v"], 0, version],
  [["in.pdf", "out.pdf", "-v"], 0, version],
  [["--", "-v"], 99, help],
  [["-h", "--", "-v"], 0, help],
  [["--version", "out.pdf"], 255, "I/O Error: Couldn't open file '--version': No such file or directory.\nSyntax Error: Could not merge damaged documents ('--version')\n"],
  [["--", "-h", "out.pdf"], 255, "I/O Error: Couldn't open file '-h': No such file or directory.\nSyntax Error: Could not merge damaged documents ('-h')\n"],
] as const) {
  it(`matches recorded Poppler diagnostics for ${JSON.stringify(args)}`, async () => {
    const files = new Map([["out.pdf", new TextEncoder().encode("keep destination")]]);
    const before = new Map(files);
    assert.deepEqual(await runPdfuniteCli(args, files), { exitCode, stdout: "", stderr });
    assert.deepEqual(files, before);
  });
}

for (const [args, exitCode, stderr] of [
  [["-unknown", "--help"], 0, help],
  [["-h", "-v"], 0, version],
  [["--version"], 99, help],
] as const) {
  it(`keeps retained diagnostics free of filesystem side effects for ${JSON.stringify(args)}`, async () => {
    const fs = createMemoryFuseFileSystem(), original = new TextEncoder().encode("keep destination");
    await writeFuseFile(fs, "/out.pdf", original);
    const entries = await readFuseDirectory(fs, "/");
    const carrier = createCommandArguments(args), stdout: Uint8Array[] = [], errors: Uint8Array[] = [];
    const result = await createPdfuniteCommand().execute({
      command: "pdfunite", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, exitCode);
    assert.deepEqual(stdout, []);
    assert.equal(new TextDecoder().decode(Buffer.concat(errors)), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    assert.deepEqual(await readFuseDirectory(fs, "/"), entries);
  });
}
